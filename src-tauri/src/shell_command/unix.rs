//! Symlink helpers shared by macOS and Linux.

use std::io;
use std::path::{Path, PathBuf};

use super::LAUNCHER;

/// File name of the app binary; `mainBinaryName` in `tauri.conf.json`.
const APP_BINARY: &str = "twominal-code";

#[derive(Debug, PartialEq, Eq)]
pub enum LinkStatus {
    /// Nothing at the link path.
    Missing,
    /// A link to this app's launcher.
    Current,
    /// A link to another Twominal Code launcher, such as a moved or
    /// deleted copy of the app.
    Stale,
    /// Something that does not belong to Twominal Code.
    Foreign,
}

pub fn link_status(link: &Path, launcher: Option<&Path>) -> LinkStatus {
    if link.symlink_metadata().is_err() {
        return LinkStatus::Missing;
    }
    if let (Ok(resolved), Some(launcher)) = (std::fs::canonicalize(link), launcher) {
        if resolved == launcher {
            return LinkStatus::Current;
        }
    }
    match std::fs::read_link(link) {
        Ok(target) => {
            let target = link
                .parent()
                .map_or(target.clone(), |dir| dir.join(&target));
            if is_twominal_launcher(&target) {
                LinkStatus::Stale
            } else {
                LinkStatus::Foreign
            }
        }
        Err(_) => LinkStatus::Foreign,
    }
}

/// A `twc` that sits next to the app binary, or inside a macOS app
/// bundle (which may have been deleted since).
fn is_twominal_launcher(target: &Path) -> bool {
    target.file_name().is_some_and(|name| name == LAUNCHER)
        && (target.with_file_name(APP_BINARY).is_file()
            || target
                .parent()
                .is_some_and(|dir| dir.ends_with("Contents/MacOS")))
}

/// Creates or replaces the symlink `link` → `launcher`.
pub fn replace_symlink(launcher: &Path, link: &Path) -> io::Result<()> {
    if let Some(dir) = link.parent() {
        std::fs::create_dir_all(dir)?;
    }
    if link.symlink_metadata().is_ok() {
        std::fs::remove_file(link)?;
    }
    std::os::unix::fs::symlink(launcher, link)
}

pub fn link_path(dir: impl Into<PathBuf>) -> PathBuf {
    dir.into().join(LAUNCHER)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "twominal-shell-command-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::canonicalize(dir).unwrap()
    }

    #[test]
    fn classifies_links() {
        let root = scratch("status");
        let app_dir = root.join("app");
        std::fs::create_dir_all(&app_dir).unwrap();
        let launcher = app_dir.join(LAUNCHER);
        std::fs::write(&launcher, "").unwrap();
        std::fs::write(app_dir.join(APP_BINARY), "").unwrap();
        let bin = root.join("bin");
        let link = link_path(&bin);

        assert_eq!(link_status(&link, Some(&launcher)), LinkStatus::Missing);

        replace_symlink(&launcher, &link).unwrap();
        assert_eq!(link_status(&link, Some(&launcher)), LinkStatus::Current);

        // Another copy of the app.
        let other = root.join("other");
        std::fs::create_dir_all(&other).unwrap();
        assert_eq!(
            link_status(&link, Some(&other.join(LAUNCHER))),
            LinkStatus::Stale
        );

        // A deleted app bundle.
        let gone = root.join("Gone.app/Contents/MacOS").join(LAUNCHER);
        replace_symlink(&gone, &link).unwrap();
        assert_eq!(link_status(&link, Some(&launcher)), LinkStatus::Stale);

        // Somebody else's twc.
        std::fs::remove_file(&link).unwrap();
        std::fs::write(&link, "#!/bin/sh\n").unwrap();
        assert_eq!(link_status(&link, Some(&launcher)), LinkStatus::Foreign);

        // replace_symlink replaces a regular file too.
        replace_symlink(&launcher, &link).unwrap();
        assert_eq!(link_status(&link, Some(&launcher)), LinkStatus::Current);

        std::fs::remove_dir_all(root).unwrap();
    }
}
