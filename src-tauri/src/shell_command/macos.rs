//! macOS: `/usr/local/bin/twc` → `Twominal Code.app/Contents/MacOS/twc`.

use std::io::ErrorKind;
use std::process::Command;

use tauri::Runtime;

use super::unix::{link_path, link_status, replace_symlink, LinkStatus};
use crate::t;

use super::{launcher_path, Dialogs, Outcome};

/// On the default PATH of every macOS shell (`/etc/paths`).
const LINK_DIR: &str = "/usr/local/bin";

pub fn install<R: Runtime>(dialogs: &Dialogs<R>) -> Outcome {
    let launcher = launcher_path()?;
    let link = link_path(LINK_DIR);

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

    match replace_symlink(&launcher, &link) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::PermissionDenied => {
            let command = format!(
                "mkdir -p {} && ln -sfn {} {}",
                sh_quote(LINK_DIR),
                sh_quote(&launcher.to_string_lossy()),
                sh_quote(&link.to_string_lossy())
            );
            let prompt = t!(
                "Twominal Code wants to install the 'twc' command in {0}.",
                LINK_DIR
            );
            if !run_as_administrator(&command, &prompt)? {
                return Ok(None);
            }
        }
        Err(e) => return Err(t!("Could not create {0}: {1}", link.display(), e)),
    }

    Ok(Some(t!("The 'twc' command is installed at {0}.\n\nOpen a new terminal and run 'twc .' to open the current folder.", link.display())))
}

pub fn uninstall<R: Runtime>(_dialogs: &Dialogs<R>) -> Outcome {
    let launcher = launcher_path().ok();
    let link = link_path(LINK_DIR);

    match link_status(&link, launcher.as_deref()) {
        LinkStatus::Missing => {
            return Ok(Some(t!(
                "The 'twc' command is not installed in {0}.",
                LINK_DIR
            )));
        }
        LinkStatus::Foreign => {
            return Err(t!(
                "{0} does not belong to Twominal Code, so it was left in place.",
                link.display()
            ));
        }
        LinkStatus::Current | LinkStatus::Stale => {}
    }

    match std::fs::remove_file(&link) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::PermissionDenied => {
            let command = format!("rm -f {}", sh_quote(&link.to_string_lossy()));
            let prompt = t!(
                "Twominal Code wants to remove the 'twc' command from {0}.",
                LINK_DIR
            );
            if !run_as_administrator(&command, &prompt)? {
                return Ok(None);
            }
        }
        Err(e) => return Err(t!("Could not remove {0}: {1}", link.display(), e)),
    }

    Ok(Some(t!(
        "The 'twc' command was removed from {0}.",
        LINK_DIR
    )))
}

/// Runs a shell command with the macOS administrator password prompt.
/// Returns `Ok(false)` when the user cancels the prompt.
fn run_as_administrator(command: &str, prompt: &str) -> Result<bool, String> {
    let script = format!(
        "do shell script {} with prompt {} with administrator privileges",
        applescript_string(command),
        applescript_string(prompt)
    );
    let output = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(&script)
        .output()
        .map_err(|e| t!("Could not ask for administrator rights: {0}", e))?;
    if output.status.success() {
        return Ok(true);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    // -128 is AppleScript's "User canceled".
    if stderr.contains("(-128)") {
        Ok(false)
    } else {
        Err(t!("The command failed: {0}", stderr.trim()))
    }
}

/// Quotes a string for `/bin/sh`.
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// Quotes a string as an AppleScript string literal.
fn applescript_string(s: &str) -> String {
    format!("\"{}\"", s.replace('\\', r"\\").replace('"', "\\\""))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sh_quote_handles_spaces_and_quotes() {
        assert_eq!(
            sh_quote("/Applications/Twominal Code.app/Contents/MacOS/twc"),
            "'/Applications/Twominal Code.app/Contents/MacOS/twc'"
        );
        assert_eq!(sh_quote("it's"), r"'it'\''s'");
    }

    #[test]
    fn applescript_string_escapes_backslashes_and_quotes() {
        assert_eq!(applescript_string(r#"a "b" \c"#), r#""a \"b\" \\c""#);
    }

    #[test]
    fn quoting_composes() {
        let command = format!("rm -f {}", sh_quote("/usr/local/bin/it's \"twc\""));
        assert_eq!(
            applescript_string(&command),
            r#""rm -f '/usr/local/bin/it'\\''s \"twc\"'""#
        );
    }
}
