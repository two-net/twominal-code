//! The language of the interface (SRS ACC-5). A language is one file,
//! `src/locales/<language>.json`, with the English texts as keys; `build.rs`
//! puts all of them into the app. It is picked here once, before the first
//! window, and handed to the page with what else that has to know
//! (`splash.rs`, `src/base/l10n.ts`). The menu and the dialogs of this side
//! use it through `t!`.
//!
//! What the system, Git and other programs say stays as they say it.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use serde_json::Value;

use crate::platform::paths::AppPaths;
use crate::platform::session;

// `LOCALES: &[(&str, &str)]`: the languages, in order, and their files.
include!(concat!(env!("OUT_DIR"), "/locales.rs"));

const SETTING: &str = "twominal.language";
const ENGLISH: &str = "en";
/// Not a language: the page marks every text, which shows those that cannot
/// be translated.
const PSEUDO: &str = "pseudo";

pub struct Language {
    pub tag: String,
    /// Empty for English.
    pub texts: BTreeMap<String, Value>,
}

static LANGUAGE: OnceLock<Language> = OnceLock::new();

/// Picks the language: the user's, or the first of the system's that there is.
pub fn init(paths: &AppPaths) {
    let _ = LANGUAGE.set(load(
        session::user_setting(paths, SETTING),
        sys_locale::get_locales().collect(),
    ));
}

/// The one in use. English until it is picked.
pub fn language() -> &'static Language {
    static NONE: OnceLock<Language> = OnceLock::new();
    LANGUAGE
        .get()
        .unwrap_or_else(|| NONE.get_or_init(|| load(Some(ENGLISH.into()), Vec::new())))
}

/// Whether it is another one than English.
pub fn translated() -> bool {
    language().tag != ENGLISH
}

/// The languages besides English, by their tags.
pub fn languages() -> Vec<&'static str> {
    LOCALES.iter().map(|(tag, _)| *tag).collect()
}

fn load(setting: Option<Value>, system: Vec<String>) -> Language {
    let chosen = setting
        .as_ref()
        .and_then(Value::as_str)
        .filter(|value| *value != "system");
    if chosen == Some(PSEUDO) {
        return Language {
            tag: PSEUDO.into(),
            texts: BTreeMap::new(),
        };
    }
    let wanted = chosen.map_or(system, |one| vec![one.to_owned()]);
    let tag = pick(&wanted, &languages());
    let file = LOCALES.iter().find(|(known, _)| *known == tag);
    Language {
        tag: tag.to_owned(),
        texts: file
            .and_then(|(_, json)| serde_json::from_str(json).ok())
            .unwrap_or_default(),
    }
}

/// The first of `wanted` that there is, the best first. English is always there.
fn pick<'a>(wanted: &[String], available: &[&'a str]) -> &'a str {
    for one in wanted {
        let one = one.to_lowercase().replace('_', "-");
        let base = one.split('-').next().unwrap_or_default();
        if base == ENGLISH {
            return ENGLISH;
        }
        // Chinese is written in two ways, which the system names by the script.
        let one = match one.as_str() {
            _ if base != "zh" => one.clone(),
            zh if ["hant", "tw", "hk", "mo"]
                .iter()
                .any(|part| zh.contains(part)) =>
            {
                "zh-tw".into()
            }
            _ => "zh-cn".into(),
        };
        let exact = available.iter().find(|tag| **tag == one);
        let found = exact
            .or_else(|| available.iter().find(|tag| **tag == base))
            .or_else(|| {
                // Portuguese of Portugal is better than none in Brazil. The two ways of Chinese are not.
                let sibling = |tag: &&&str| base != "zh" && tag.split('-').next() == Some(base);
                available.iter().find(sibling)
            });
        if let Some(found) = found {
            return found;
        }
    }
    ENGLISH
}

/// A text in the user's language, with `{0}`, `{1}` for the values.
pub fn text(english: &str, values: &[&dyn std::fmt::Display]) -> String {
    let found = language().texts.get(english).and_then(Value::as_str);
    fill(
        found.filter(|text| !text.is_empty()).unwrap_or(english),
        values,
    )
}

fn fill(text: &str, values: &[&dyn std::fmt::Display]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('{') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let value = rest
            .find('}')
            .and_then(|end| Some((end, values.get(rest[1..end].parse::<usize>().ok()?)?)));
        match value {
            Some((end, value)) => {
                out.push_str(&value.to_string());
                rest = &rest[end + 1..];
            }
            None => {
                out.push('{');
                rest = &rest[1..];
            }
        }
    }
    out + rest
}

/// `t!("About {0}", name)`. `npm run l10n` looks for the text in the source,
/// so it has to be written out there.
#[macro_export]
macro_rules! t {
    ($text:literal $(, $value:expr)* $(,)?) => {
        $crate::l10n::text($text, &[$(&$value as &dyn std::fmt::Display),*])
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picked(wanted: &[&str], available: &[&'static str]) -> &'static str {
        let wanted: Vec<String> = wanted.iter().map(|one| one.to_string()).collect();
        pick(&wanted, available)
    }

    #[test]
    fn the_first_language_that_there_is() {
        assert_eq!(picked(&["de-AT", "en-US"], &["de", "fr"]), "de");
        assert_eq!(picked(&["it-IT", "fr_CA"], &["de", "fr"]), "fr");
        // English is there, so what comes after it is not wanted.
        assert_eq!(picked(&["en-GB", "de-DE"], &["de"]), "en");
        assert_eq!(picked(&["nl-NL"], &["de"]), "en");
        assert_eq!(picked(&[], &["de"]), "en");
    }

    #[test]
    fn a_language_of_another_region() {
        assert_eq!(picked(&["pt-BR"], &["pt", "pt-br"]), "pt-br");
        assert_eq!(picked(&["pt-PT"], &["pt-br"]), "pt-br");
        assert_eq!(picked(&["zh-Hant-HK"], &["zh-cn", "zh-tw"]), "zh-tw");
        assert_eq!(picked(&["zh-Hans-CN"], &["zh-cn", "zh-tw"]), "zh-cn");
        assert_eq!(picked(&["zh-Hant-TW"], &["zh-cn"]), "en");
    }

    #[test]
    fn the_setting_comes_before_the_system() {
        let tag = |setting: Value| load(Some(setting), vec!["xx".into()]).tag;
        assert_eq!(tag("pseudo".into()), "pseudo");
        assert_eq!(tag("en".into()), "en");
        assert_eq!(tag("no language".into()), "en");
        assert_eq!(tag("system".into()), "en");
        assert_eq!(tag(3.into()), "en");
    }

    #[test]
    fn values_go_where_the_text_wants_them() {
        assert_eq!(fill("{1}: {0}", &[&"a", &2]), "2: a");
        // A value is never read as a text.
        assert_eq!(fill("{0} {1}", &[&"{1}", &"b"]), "{1} b");
        assert_eq!(fill("{ {x} {7} {", &[&"a"]), "{ {x} {7} {");
        assert_eq!(t!("Quit {0}", "Twominal"), "Quit Twominal");
    }

    #[test]
    fn the_files_can_be_read() {
        for (tag, json) in LOCALES {
            let texts: BTreeMap<String, Value> = serde_json::from_str(json).expect(tag);
            assert!(!texts.is_empty(), "{tag}");
        }
    }
}
