//! Turns the app's command line into the paths to open.
//!
//! The same parser serves the first launch (`std::env::args`) and launches
//! forwarded by the single-instance plugin, which hand over the second
//! process's argv and working directory. `twc` always passes `-- <absolute
//! paths>`, but the app also accepts `twominal-code <paths>` started by hand.

use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager, Runtime};

/// Starts the app in safe mode, under VS Code's name for it (SRS EXT-14).
pub const DISABLE_EXTENSIONS: &str = "--disable-extensions";

/// Whether this run has every extension disabled.
pub struct SafeMode(pub bool);

/// Whether the command line asks for safe mode.
pub fn safe_mode(argv: &[String]) -> bool {
    argv.iter()
        .skip(1)
        .take_while(|arg| *arg != "--")
        .any(|arg| arg == DISABLE_EXTENSIONS)
}

/// Ends this run and starts the app again with `options` in place of its
/// arguments. Must run on the main thread, with everything saved.
pub fn restart<R: Runtime>(app: &AppHandle<R>, options: &[&str]) -> ! {
    let mut env = app.env();
    env.args_os.truncate(1);
    env.args_os.extend(options.iter().map(Into::into));
    // Gives up the single-instance lock, or the new run would hand over to
    // this one and exit.
    app.cleanup_before_exit();
    // Tauri asks macOS to open the new run in the background, where it stays
    // behind the windows of other apps.
    #[cfg(target_os = "macos")]
    if let Some(bundle) = tauri::process::current_binary(&env)
        .ok()
        .as_deref()
        .and_then(app_bundle)
    {
        let opened = std::process::Command::new("/usr/bin/open")
            .arg("-n")
            .arg(bundle)
            .arg("--args")
            .args(options)
            .stdin(std::process::Stdio::null())
            .status();
        if opened.is_ok_and(|status| status.success()) {
            std::process::exit(0);
        }
    }
    tauri::process::restart(&env)
}

/// The `.app` a binary is the program of; none for a development build.
#[cfg(target_os = "macos")]
fn app_bundle(binary: &Path) -> Option<&Path> {
    let contents = binary.parent()?.parent()?;
    let bundle = contents.parent()?;
    (binary.parent()?.ends_with("Contents/MacOS") && bundle.extension()? == "app").then_some(bundle)
}

/// Links to the app begin with this (`plugins.deep-link` in tauri.conf.json).
const SCHEME: &str = "twominal-code:";

/// Whether the system started the app only to open a link (Windows and Linux).
pub fn is_link(argv: &[String]) -> bool {
    matches!(argv, [_, link] if link.starts_with(SCHEME))
}

/// Returns the paths named on the command line, made absolute against `cwd`.
///
/// `argv[0]` is the executable and is skipped. Options before `--` are ignored
/// (including the `-psn_…` argument that older macOS versions add); every
/// argument after `--` is a path.
pub fn parse(argv: &[String], cwd: &Path) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    if is_link(argv) {
        return paths;
    }
    let mut only_paths = false;
    for arg in argv.iter().skip(1) {
        if !only_paths {
            if arg == "--" {
                only_paths = true;
                continue;
            }
            if arg.starts_with('-') {
                continue;
            }
        }
        if !arg.is_empty() {
            paths.push(cwd.join(arg));
        }
    }
    paths
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(args: &[&str]) -> Vec<String> {
        std::iter::once("twominal-code")
            .chain(args.iter().copied())
            .map(String::from)
            .collect()
    }

    #[test]
    fn no_arguments_means_no_paths() {
        assert!(parse(&argv(&[]), Path::new("/work")).is_empty());
    }

    #[test]
    fn relative_paths_resolve_against_cwd() {
        assert_eq!(
            parse(&argv(&["src", "README.md"]), Path::new("/work/project")),
            vec![
                PathBuf::from("/work/project/src"),
                PathBuf::from("/work/project/README.md")
            ]
        );
    }

    #[test]
    fn absolute_paths_are_kept() {
        assert_eq!(
            parse(&argv(&["--", "/abs/folder"]), Path::new("/work")),
            vec![PathBuf::from("/abs/folder")]
        );
    }

    #[test]
    fn a_link_is_no_path() {
        let link = argv(&["twominal-code://a.b/c?d=e"]);
        assert!(is_link(&link));
        assert!(parse(&link, Path::new("/work")).is_empty());
        assert!(!is_link(&argv(&["--", "twominal-code:x"])));
    }

    #[test]
    fn options_before_double_dash_are_ignored() {
        assert_eq!(
            parse(&argv(&["-psn_0_12345", "--verbose", "a"]), Path::new("/w")),
            vec![PathBuf::from("/w/a")]
        );
    }

    #[test]
    fn arguments_after_double_dash_are_paths() {
        assert_eq!(
            parse(&argv(&["--", "-dash-file", "--"]), Path::new("/w")),
            vec![PathBuf::from("/w/-dash-file"), PathBuf::from("/w/--")]
        );
    }

    #[test]
    fn empty_arguments_are_skipped() {
        assert!(parse(&argv(&["--", ""]), Path::new("/w")).is_empty());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn finds_the_bundle_to_restart() {
        assert_eq!(
            app_bundle(Path::new(
                "/Applications/T C.app/Contents/MacOS/twominal-code"
            )),
            Some(Path::new("/Applications/T C.app"))
        );
        for development in ["/src/target/debug/twominal-code", "/twominal-code", "/"] {
            assert_eq!(app_bundle(Path::new(development)), None);
        }
    }

    #[test]
    fn safe_mode_is_an_option_and_not_a_path() {
        assert!(!safe_mode(&argv(&[])));
        assert!(safe_mode(&argv(&["--disable-extensions"])));
        assert!(safe_mode(&argv(&[
            "src",
            "--disable-extensions",
            "--",
            "a"
        ])));
        // After `--` it is a file of that name.
        assert!(!safe_mode(&argv(&["--", "--disable-extensions"])));
        assert!(parse(&argv(&["--disable-extensions"]), Path::new("/work")).is_empty());
    }
}
