//! VS Code's exclude patterns (`files.exclude`, `search.exclude`,
//! `files.watcherExclude`): globs on paths relative to a folder, written
//! with `/`, where `*` stops at a separator. A pattern may have a `when`
//! clause that excludes a file only if a sibling exists, such as
//! `"**/*.js": { "when": "$(basename).ts" }`.

use globset::{Glob, GlobBuilder, GlobMatcher, GlobSet, GlobSetBuilder};
use serde::Deserialize;
use std::path::Path;

/// macOS and Windows file systems ignore case by default, so VS Code
/// matches globs without case there.
const CASE_INSENSITIVE: bool = cfg!(any(target_os = "macos", target_os = "windows"));

fn glob(pattern: &str) -> Result<Glob, globset::Error> {
    GlobBuilder::new(pattern)
        .literal_separator(true)
        .case_insensitive(CASE_INSENSITIVE)
        .build()
}

/// A set of patterns. One that is not a valid glob is left out.
pub fn glob_set(patterns: &[String]) -> GlobSet {
    let mut builder = GlobSetBuilder::new();
    for pattern in patterns {
        match glob(pattern) {
            Ok(glob) => {
                builder.add(glob);
            }
            Err(err) => log::warn!("ignoring glob {pattern:?}: {err}"),
        }
    }
    builder.build().unwrap_or_else(|_| GlobSet::empty())
}

/// One exclude pattern, as the frontend sends it.
#[derive(Debug, Clone, Deserialize)]
pub struct ExcludeSpec {
    pub pattern: String,
    /// A sibling name with `$(basename)` for the file's name without its
    /// extension; the pattern applies only if that sibling exists.
    #[serde(default)]
    pub when: Option<String>,
}

#[derive(Default)]
pub struct Excludes {
    plain: GlobSet,
    conditional: Vec<(GlobMatcher, String)>,
}

impl Excludes {
    pub fn new(specs: &[ExcludeSpec]) -> Self {
        let plain: Vec<String> = specs
            .iter()
            .filter(|s| s.when.is_none())
            .map(|s| s.pattern.clone())
            .collect();
        let conditional = specs
            .iter()
            .filter_map(|s| {
                let when = s.when.clone()?;
                glob(&s.pattern).ok().map(|g| (g.compile_matcher(), when))
            })
            .collect();
        Self {
            plain: glob_set(&plain),
            conditional,
        }
    }

    /// Whether `path` (absolute), at `relative` (with `/`) in its folder,
    /// is excluded.
    pub fn is_excluded(&self, relative: &str, path: &Path) -> bool {
        if self.plain.is_match(relative) {
            return true;
        }
        self.conditional.iter().any(|(matcher, when)| {
            if !matcher.is_match(relative) {
                return false;
            }
            let stem = path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            let sibling = when.replace("$(basename)", &stem);
            path.parent().is_some_and(|p| p.join(sibling).exists())
        })
    }
}

/// `path` relative to `root`, with `/`; `None` if it is outside.
pub fn relative(path: &Path, root: &Path) -> Option<String> {
    path.strip_prefix(root).ok().map(slashed)
}

/// With `/` between the parts. On Unix a `\` is part of a name.
fn slashed(path: &Path) -> String {
    let text = path.to_string_lossy();
    if cfg!(windows) {
        text.replace('\\', "/")
    } else {
        text.into_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(pattern: &str, when: Option<&str>) -> ExcludeSpec {
        ExcludeSpec {
            pattern: pattern.into(),
            when: when.map(Into::into),
        }
    }

    #[test]
    fn star_stops_at_separators() {
        let set = glob_set(&["*.log".into(), "**/node_modules".into()]);
        assert!(set.is_match("a.log"));
        assert!(!set.is_match("dir/a.log"));
        assert!(set.is_match("node_modules"));
        assert!(set.is_match("pkg/node_modules"));
    }

    #[test]
    fn when_clauses_need_the_sibling() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.ts"), "").unwrap();
        std::fs::write(dir.path().join("a.js"), "").unwrap();
        std::fs::write(dir.path().join("b.js"), "").unwrap();
        let excludes = Excludes::new(&[spec("**/*.js", Some("$(basename).ts"))]);
        assert!(excludes.is_excluded("a.js", &dir.path().join("a.js")));
        assert!(!excludes.is_excluded("b.js", &dir.path().join("b.js")));
    }
}
