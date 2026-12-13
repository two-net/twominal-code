//! The fonts that are installed (SRS §4.4). A web view can tell whether a font
//! is there if it knows the name, and not which there are.

use std::collections::BTreeMap;

use fontdb::Database;
use serde::Serialize;

#[derive(Debug, PartialEq, Serialize)]
pub struct FontFamily {
    name: String,
    /// Every character has the same width, as code needs it.
    monospaced: bool,
}

/// Every family once, by name. It reads a part of each font's file.
#[tauri::command]
pub async fn fonts_list() -> Result<Vec<FontFamily>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let mut fonts = Database::new();
        fonts.load_system_fonts();
        families(&fonts)
    })
    .await
    .map_err(|err| err.to_string())
}

fn families(fonts: &Database) -> Vec<FontFamily> {
    let mut found = BTreeMap::<&str, bool>::new();
    for face in fonts.faces() {
        // The first name is the English one, if there is one.
        let Some((name, _)) = face.families.first() else {
            continue;
        };
        // macOS keeps those with a dot for itself.
        if !name.starts_with('.') {
            *found.entry(name).or_default() |= face.monospaced;
        }
    }
    let mut families: Vec<_> = found
        .into_iter()
        .map(|(name, monospaced)| FontFamily {
            name: name.to_owned(),
            monospaced,
        })
        .collect();
    families.sort_by_cached_key(|family| family.name.to_lowercase());
    families
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn lists_each_family_once() {
        let mut fonts = Database::new();
        // These come with macOS. One has many faces in one file.
        for file in ["Menlo.ttc", "Helvetica.ttc"] {
            fonts
                .load_font_file(format!("/System/Library/Fonts/{file}"))
                .unwrap();
        }
        assert!(fonts.len() > 2);
        let family = |name: &str, monospaced| FontFamily {
            name: name.to_owned(),
            monospaced,
        };
        assert_eq!(
            families(&fonts),
            [family("Helvetica", false), family("Menlo", true)]
        );
    }

    #[test]
    #[ignore = "reads every font of this computer; it says how long that takes"]
    fn time_of_all_fonts() {
        let start = std::time::Instant::now();
        let mut fonts = Database::new();
        fonts.load_system_fonts();
        let all = families(&fonts);
        let monospaced = all.iter().filter(|family| family.monospaced).count();
        println!(
            "{} families, {monospaced} monospaced, {:?}",
            all.len(),
            start.elapsed()
        );
    }
}
