//! Where Twominal Code keeps its files (SRS ARC-6). Everything is plain,
//! human-readable local files; the README documents the layout.
//!
//! - `user_dir`: the user's `settings.json`, `keybindings.json` and
//!   `snippets/`, in the app's config folder.
//! - `data_dir`: app and workspace state, hot-exit backups and untitled
//!   multi-root workspaces.
//! - `log_dir`: logs.
//!
//! And how a path is spelled. Windows takes `C:\x`, `c:\x`, `c:/x` and
//! `\\?\C:\x` for one file, but the window compares texts. Inside the app a
//! path is spelled as the editor and VS Code have it: `c:\x`. So whatever
//! brings a path into the app sends it through `spelled`, or `as_on_disk`.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPaths {
    pub user_dir: PathBuf,
    pub data_dir: PathBuf,
    pub log_dir: PathBuf,
    pub home_dir: Option<PathBuf>,
}

impl AppPaths {
    /// Resolves the folders and creates the ones the app writes to.
    pub fn resolve<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Self> {
        let path = app.path();
        let paths = Self {
            user_dir: spelled(path.app_config_dir()?.join("User")),
            data_dir: spelled(path.app_data_dir()?),
            log_dir: spelled(path.app_log_dir()?),
            home_dir: path.home_dir().ok().map(spelled),
        };
        for dir in [&paths.user_dir, &paths.data_dir, &paths.log_dir] {
            std::fs::create_dir_all(dir)?;
        }
        Ok(paths)
    }
}

/// The one way in which the app spells a path (see above).
#[cfg(windows)]
pub fn spelled(path: PathBuf) -> PathBuf {
    // What is no text cannot come from the window, nor be shown there.
    match path.to_str().map(spelled_on_windows) {
        Some(text) => text.into(),
        None => path,
    }
}

#[cfg(not(windows))]
pub fn spelled(path: PathBuf) -> PathBuf {
    path
}

#[cfg(any(windows, test))]
fn spelled_on_windows(path: &str) -> String {
    let path = match path.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => rest.to_owned(),
        Some(rest) => match rest.strip_prefix(r"UNC\") {
            Some(share) => format!(r"\\{share}"),
            // A device or a volume has no other name.
            None => return path.to_owned(),
        },
        None => path.replace('/', r"\"),
    };
    match path.as_bytes() {
        [drive, b':', ..] if drive.is_ascii_uppercase() => {
            format!("{}{}", drive.to_ascii_lowercase() as char, &path[1..])
        }
        _ => path,
    }
}

/// The real place of a file, spelled as the app does it.
pub fn canonical(path: &Path) -> std::io::Result<PathBuf> {
    std::fs::canonicalize(path).map(spelled)
}

/// macOS may write an "ü" as a "u" and its dots, whatever the file has.
/// Everything else here knows a file by the name that its folder lists.
#[cfg(target_os = "macos")]
pub fn as_on_disk(path: &Path) -> PathBuf {
    let mut real = PathBuf::new();
    for part in path {
        let name = (!part.is_ascii())
            .then(|| listed_name(&real, part))
            .flatten();
        real.push(name.as_deref().unwrap_or(part));
    }
    real
}

#[cfg(target_os = "macos")]
fn listed_name(folder: &Path, name: &std::ffi::OsStr) -> Option<std::ffi::OsString> {
    use std::os::unix::fs::{DirEntryExt, MetadataExt};
    let file = std::fs::symlink_metadata(folder.join(name)).ok()?.ino();
    let entries = std::fs::read_dir(folder).ok()?.flatten();
    let same: Vec<_> = entries
        .filter(|entry| entry.ino() == file)
        .map(|entry| entry.file_name())
        .collect();
    // Two names can be for one file.
    let exact = same.iter().find(|other| *other == name);
    exact.or(same.first()).cloned()
}

/// The system names files as they are called.
#[cfg(not(target_os = "macos"))]
pub fn as_on_disk(path: &Path) -> PathBuf {
    spelled(path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_path_on_windows_is_spelled_in_one_way() {
        for (given, spelled) in [
            (r"C:\Users\me", r"c:\Users\me"),
            (r"c:/Users/me", r"c:\Users\me"),
            (r"\\?\C:\Users\me", r"c:\Users\me"),
            (r"\\?\UNC\server\share\a", r"\\server\share\a"),
            (r"\\Server\Share\a", r"\\Server\Share\a"),
            (r"\\?\Volume{1}\a", r"\\?\Volume{1}\a"),
            ("C:", "c:"),
            ("a/B", r"a\B"),
            ("", ""),
        ] {
            assert_eq!(spelled_on_windows(given), spelled);
        }
    }

    #[test]
    fn a_real_path_is_spelled_as_the_app_does_it() {
        let dir = tempfile::tempdir().unwrap();
        let real = canonical(dir.path()).unwrap();
        assert_eq!(spelled(real.clone()), real);
        assert!(!real.to_string_lossy().starts_with(r"\\?\"));
        // Elsewhere a path stays what it is.
        #[cfg(unix)]
        assert_eq!(spelled(r"/A\b/C:".into()), Path::new(r"/A\b/C:"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_file_has_the_name_that_its_folder_lists() {
        let dir = tempfile::tempdir().unwrap();
        let (composed, parts) = ("\u{fc}", "u\u{308}");
        std::fs::create_dir(dir.path().join(composed)).unwrap();
        let file = dir.path().join(composed).join("a.txt");
        std::fs::write(&file, "").unwrap();
        assert_eq!(as_on_disk(&dir.path().join(parts).join("a.txt")), file);
        assert_eq!(as_on_disk(&file), file);
        let gone = dir.path().join(format!("{parts}{parts}"));
        assert_eq!(as_on_disk(&gone), gone);
    }
}
