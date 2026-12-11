//! Linux: the .deb and .rpm packages install `/usr/bin/twc` themselves.
//! Other installs get the symlink `~/.local/bin/twc`, which needs no root.

use std::path::{Path, PathBuf};

use tauri::Runtime;

use super::unix::{link_path, link_status, replace_symlink, LinkStatus};
use super::{launcher_path, Dialogs, Outcome};

pub fn install<R: Runtime>(dialogs: &Dialogs<R>) -> Outcome {
    if std::env::var_os("APPIMAGE").is_some() {
        return Err(
            "The 'twc' command can't be installed from an AppImage, because the \
                    AppImage is mounted at a different place on every start. Install the \
                    .deb or .rpm package to get 'twc'."
                .into(),
        );
    }
    let launcher = launcher_path()?;
    if is_package_install(&launcher) {
        return Ok(Some(format!(
            "The 'twc' command was installed with the package, at {}.",
            launcher.display()
        )));
    }

    let dir = user_bin_dir()?;
    let link = link_path(&dir);
    match link_status(&link, Some(&launcher)) {
        LinkStatus::Current => {
            return Ok(Some(format!(
                "The 'twc' command is already installed at {}.",
                link.display()
            )));
        }
        LinkStatus::Foreign => {
            let question = format!(
                "{} already exists and does not belong to Twominal Code. Replace it?",
                link.display()
            );
            if !dialogs.confirm(&question, "Replace") {
                return Ok(None);
            }
        }
        LinkStatus::Missing | LinkStatus::Stale => {}
    }

    replace_symlink(&launcher, &link)
        .map_err(|e| format!("Could not create {}: {e}", link.display()))?;

    let mut message = format!(
        "The 'twc' command is installed at {}.\n\nOpen a new terminal and run 'twc .' to open the current folder.",
        link.display()
    );
    if !on_path(&dir) {
        message.push_str(&format!(
            "\n\n{} is not on your PATH. Add it in your shell profile, for example:\nexport PATH=\"$HOME/.local/bin:$PATH\"",
            dir.display()
        ));
    }
    Ok(Some(message))
}

pub fn uninstall<R: Runtime>(_dialogs: &Dialogs<R>) -> Outcome {
    let launcher = launcher_path().ok();
    if launcher.as_deref().is_some_and(is_package_install) {
        return Err(
            "The 'twc' command was installed with the Twominal Code package. \
                    Uninstall the package to remove it."
                .into(),
        );
    }

    let dir = user_bin_dir()?;
    let link = link_path(&dir);
    match link_status(&link, launcher.as_deref()) {
        LinkStatus::Missing => Ok(Some(format!(
            "The 'twc' command is not installed in {}.",
            dir.display()
        ))),
        LinkStatus::Foreign => Err(format!(
            "{} does not belong to Twominal Code, so it was left in place.",
            link.display()
        )),
        LinkStatus::Current | LinkStatus::Stale => {
            std::fs::remove_file(&link)
                .map_err(|e| format!("Could not remove {}: {e}", link.display()))?;
            Ok(Some(format!(
                "The 'twc' command was removed from {}.",
                dir.display()
            )))
        }
    }
}

/// Installed by the .deb or .rpm package, which puts binaries in `/usr/bin`.
fn is_package_install(launcher: &Path) -> bool {
    launcher.starts_with("/usr")
}

fn user_bin_dir() -> Result<PathBuf, String> {
    std::env::var_os("HOME")
        .map(|home| PathBuf::from(home).join(".local/bin"))
        .ok_or_else(|| "HOME is not set, so ~/.local/bin cannot be found.".into())
}

fn on_path(dir: &Path) -> bool {
    std::env::var_os("PATH")
        .is_some_and(|path| std::env::split_paths(&path).any(|entry| entry == dir))
}
