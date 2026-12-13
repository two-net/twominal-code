//! Where Twominal Code keeps its files (SRS ARC-6). Everything is plain,
//! human-readable local files; the README documents the layout.
//!
//! - `user_dir`: the user's `settings.json`, `keybindings.json` and
//!   `snippets/`, in the app's config folder.
//! - `data_dir`: app and workspace state, hot-exit backups and untitled
//!   multi-root workspaces.
//! - `log_dir`: logs.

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
            user_dir: path.app_config_dir()?.join("User"),
            data_dir: path.app_data_dir()?,
            log_dir: path.app_log_dir()?,
            home_dir: path.home_dir().ok(),
        };
        for dir in [&paths.user_dir, &paths.data_dir, &paths.log_dir] {
            std::fs::create_dir_all(dir)?;
        }
        Ok(paths)
    }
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
    path.to_path_buf()
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::as_on_disk;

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
