//! Puts the `twc` launcher on the user's PATH (SRS ID-3), like VS Code's
//! "Install 'code' command in PATH".
//!
//! - macOS: symlink `/usr/local/bin/twc`, asking for an administrator
//!   password when that folder is not writable.
//! - Linux: the .deb and .rpm packages already install `/usr/bin/twc`;
//!   otherwise symlink `~/.local/bin/twc`.
//! - Windows: add the install folder to the user's `Path`.
//!
//! The work runs on its own thread: the menu handler runs on the main thread,
//! and both the dialogs and the macOS password prompt wait for the user.

use std::path::PathBuf;

use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

use crate::t;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
// Used by the Windows code; compiled everywhere so its tests run on every OS.
#[cfg_attr(not(windows), allow(dead_code))]
mod path_list;
#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
use linux as platform;
#[cfg(target_os = "macos")]
use macos as platform;
#[cfg(windows)]
use windows as platform;

/// The launcher's file name, without extension.
const LAUNCHER: &str = "twc";

/// `Ok(Some(message))` is reported to the user, `Ok(None)` means the user
/// cancelled, `Err(message)` is reported as an error.
type Outcome = Result<Option<String>, String>;

pub fn install<R: Runtime>(app: AppHandle<R>) {
    run(app, platform::install);
}

pub fn uninstall<R: Runtime>(app: AppHandle<R>) {
    run(app, platform::uninstall);
}

/// The same from the workbench, whose command palette has them too.
#[tauri::command]
pub fn shell_command_install<R: Runtime>(app: AppHandle<R>) {
    install(app);
}

#[tauri::command]
pub fn shell_command_uninstall<R: Runtime>(app: AppHandle<R>) {
    uninstall(app);
}

fn run<R: Runtime>(app: AppHandle<R>, action: fn(&Dialogs<R>) -> Outcome) {
    std::thread::spawn(move || {
        let dialogs = Dialogs { app: &app };
        match action(&dialogs) {
            Ok(Some(message)) => dialogs.show(&message, MessageDialogKind::Info),
            Ok(None) => {}
            Err(message) => dialogs.show(&message, MessageDialogKind::Error),
        }
    });
}

/// Native message dialogs. Blocking, so only for use off the main thread.
struct Dialogs<'a, R: Runtime> {
    app: &'a AppHandle<R>,
}

impl<R: Runtime> Dialogs<'_, R> {
    fn show(&self, message: &str, kind: MessageDialogKind) {
        self.app
            .dialog()
            .message(message)
            .title(&self.app.package_info().name)
            .kind(kind)
            .blocking_show();
    }

    // Unused on Windows, where adding a PATH entry never replaces anything.
    #[cfg_attr(windows, allow(dead_code))]
    fn confirm(&self, message: &str, ok_label: &str) -> bool {
        self.app
            .dialog()
            .message(message)
            .title(&self.app.package_info().name)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                ok_label.into(),
                t!("Cancel"),
            ))
            .blocking_show()
    }
}

/// The `twc` binary bundled next to the running app.
fn launcher_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| t!("Cannot find the running app: {0}", e))?;
    // Resolve symlinks on Unix. On Windows canonicalize would return a
    // `\\?\` path, which does not belong in PATH.
    #[cfg(unix)]
    let exe =
        std::fs::canonicalize(&exe).map_err(|e| t!("Cannot resolve {0}: {1}", exe.display(), e))?;
    let launcher = exe.with_file_name(format!("{LAUNCHER}{}", std::env::consts::EXE_SUFFIX));
    if launcher.is_file() {
        Ok(launcher)
    } else {
        Err(t!(
            "The '{0}' launcher is missing from {1}. Reinstall Twominal Code.",
            LAUNCHER,
            exe.parent().unwrap_or(&exe).display()
        ))
    }
}
