//! Linux: the .deb and .rpm packages install `/usr/bin/twc` themselves.
//! Other installs get the symlink `~/.local/bin/twc`, which needs no root.

use std::path::{Path, PathBuf};

use tauri::Runtime;

use crate::t;

use super::unix::{link_path, link_status, replace_symlink, LinkStatus};
use super::{launcher_path, Dialogs, Outcome};

pub fn install<R: Runtime>(dialogs: &Dialogs<R>) -> Outcome {
    if std::env::var_os("APPIMAGE").is_some() {
        return Err(
            t!("The 'twc' command can't be installed from an AppImage, because the AppImage is mounted at a different place on every start. Install the .deb or .rpm package to get 'twc'."),
        );
    }
    let launcher = launcher_path()?;
    if is_package_install(&launcher) {
        return Ok(Some(t!(
            "The 'twc' command was installed with the package, at {0}.",
            launcher.display()
        )));
    }

    let dir = user_bin_dir()?;
    let link = link_path(&dir);
    match link_status(&link, Some(&launcher)) {
        LinkStatus::Current => {
            return Ok(Some(t!(
                "The 'twc' command is already installed at {0}.",
                link.display()
            )));
        }
        LinkStatus::Foreign => {
            let question = t!(
                "{0} already exists and does not belong to Twominal Code. Replace it?",
                link.display()
            );
            if !dialogs.confirm(&question, &t!("Replace")) {
                return Ok(None);
            }
        }
        LinkStatus::Missing | LinkStatus::Stale => {}
    }

    replace_symlink(&launcher, &link)
        .map_err(|e| t!("Could not create {0}: {1}", link.display(), e))?;

    let mut message = t!("The 'twc' command is installed at {0}.\n\nOpen a new terminal and run 'twc .' to open the current folder.", link.display());
    if !on_path(&dir) {
        message.push_str("\n\n");
        message.push_str(&t!("{0} is not on your PATH. Add it in your shell profile, for example:\nexport PATH=\"$HOME/.local/bin:$PATH\"", dir.display()));
    }
    Ok(Some(message))
}

pub fn uninstall<R: Runtime>(_dialogs: &Dialogs<R>) -> Outcome {
    let launcher = launcher_path().ok();
    if launcher.as_deref().is_some_and(is_package_install) {
        return Err(
            t!("The 'twc' command was installed with the Twominal Code package. Uninstall the package to remove it."),
        );
    }

    let dir = user_bin_dir()?;
    let link = link_path(&dir);
    match link_status(&link, launcher.as_deref()) {
        LinkStatus::Missing => Ok(Some(t!(
            "The 'twc' command is not installed in {0}.",
            dir.display()
        ))),
        LinkStatus::Foreign => Err(t!(
            "{0} does not belong to Twominal Code, so it was left in place.",
            link.display()
        )),
        LinkStatus::Current | LinkStatus::Stale => {
            std::fs::remove_file(&link)
                .map_err(|e| t!("Could not remove {0}: {1}", link.display(), e))?;
            Ok(Some(t!(
                "The 'twc' command was removed from {0}.",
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
        .ok_or_else(|| t!("HOME is not set, so ~/.local/bin cannot be found."))
}

fn on_path(dir: &Path) -> bool {
    std::env::var_os("PATH")
        .is_some_and(|path| std::env::split_paths(&path).any(|entry| entry == dir))
}
