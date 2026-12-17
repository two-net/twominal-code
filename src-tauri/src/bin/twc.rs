//! `twc`: the Twominal Code command-line launcher (SRS ID-3).
//!
//! `twc [paths...]` opens files and folders in Twominal Code. It finds the app
//! binary next to itself, starts it detached with the absolute paths, and
//! returns at once. If the app is already running, the new app process hands
//! the paths to it (single-instance plugin) and exits.
//!
//! On macOS the app is opened by the system, as the Dock would. A program the
//! terminal's shell starts stays part of that terminal, so the battery menu
//! and Activity Monitor would bill the app, and all it runs, to the terminal.
//!
//! This binary uses only the standard library, and on Windows the names of the
//! system's functions, so it stays small and never links the webview stack.

use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};

/// File name of the app binary, without extension. Must match
/// `mainBinaryName` in `tauri.conf.json`.
const APP_BINARY: &str = "twominal-code";
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, PartialEq, Eq)]
enum Invocation {
    Help,
    Version,
    Open(Vec<OsString>),
}

#[derive(Debug, PartialEq, Eq)]
struct UsageError(String);

fn parse_args<I: IntoIterator<Item = OsString>>(args: I) -> Result<Invocation, UsageError> {
    let mut paths = Vec::new();
    let mut only_paths = false;
    for arg in args {
        if only_paths {
            paths.push(arg);
            continue;
        }
        match arg.to_str() {
            Some("--") => only_paths = true,
            Some("-h" | "--help") => return Ok(Invocation::Help),
            Some("-v" | "--version") => return Ok(Invocation::Version),
            Some(flag) if flag.starts_with('-') => {
                return Err(UsageError(format!("unknown option '{flag}'")));
            }
            _ => paths.push(arg),
        }
    }
    Ok(Invocation::Open(paths))
}

fn usage() -> String {
    format!(
        "Twominal Code {VERSION}

Usage: twc [options] [paths...]

Opens files, folders and .code-workspace files in Twominal Code. Starts the
app if it is not running.

Options:
  -h, --help     Print this help
  -v, --version  Print the version
  --             Treat every following argument as a path"
    )
}

/// The app binary that sits next to this launcher. The launcher is usually
/// reached through a symlink on PATH, so resolve that first.
fn app_binary() -> io::Result<PathBuf> {
    let launcher = std::fs::canonicalize(std::env::current_exe()?)?;
    let dir = launcher
        .parent()
        .ok_or_else(|| io::Error::other("launcher has no parent directory"))?;
    Ok(dir.join(format!("{APP_BINARY}{}", std::env::consts::EXE_SUFFIX)))
}

/// The `.app` a binary is the program of; none for a development build.
#[cfg(target_os = "macos")]
fn app_bundle(binary: &Path) -> Option<&Path> {
    let bundle = binary.parent()?.parent()?.parent()?;
    (binary.parent()?.ends_with("Contents/MacOS") && bundle.extension()? == "app").then_some(bundle)
}

/// Asks the system to open `bundle` as a new run, which hands `paths` to the
/// running app if there is one. Whether it could.
#[cfg(target_os = "macos")]
fn open_bundle(bundle: &Path, paths: &[PathBuf]) -> bool {
    Command::new("/usr/bin/open")
        .arg("-n")
        .arg(bundle)
        .arg("--args")
        .arg("--")
        .args(paths)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

fn launch(app: &Path, paths: &[PathBuf]) -> io::Result<()> {
    // Started from here instead, as a development build is, or if the system
    // could not open it, such as over SSH with no one logged in.
    #[cfg(target_os = "macos")]
    if app_bundle(app).is_some_and(|bundle| open_bundle(bundle, paths)) {
        return Ok(());
    }

    let mut command = Command::new(app);
    command
        .arg("--")
        .args(paths)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    // Detach, so the app outlives this terminal and Ctrl-C here does not reach it.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
        keep_own_streams();
    }

    command.spawn().map(drop)
}

/// A program on Windows gets every stream that its parent was given, also if
/// it is told to have others. Whoever reads what `twc` writes, such as
/// `twc . | more`, would then wait until the app ends.
#[cfg(windows)]
fn keep_own_streams() {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT};
    for stream in [
        io::stdin().as_raw_handle(),
        io::stdout().as_raw_handle(),
        io::stderr().as_raw_handle(),
    ] {
        // SAFETY: they stay open as long as this runs. If there is none, this fails and nothing is lost.
        unsafe {
            SetHandleInformation(stream, HANDLE_FLAG_INHERIT, 0);
        }
    }
}

fn main() -> ExitCode {
    let invocation = match parse_args(std::env::args_os().skip(1)) {
        Ok(invocation) => invocation,
        Err(UsageError(message)) => {
            eprintln!("twc: {message}\n\n{}", usage());
            return ExitCode::from(2);
        }
    };

    let raw_paths = match invocation {
        Invocation::Help => {
            println!("{}", usage());
            return ExitCode::SUCCESS;
        }
        Invocation::Version => {
            println!("twc {VERSION}");
            return ExitCode::SUCCESS;
        }
        Invocation::Open(paths) => paths,
    };

    // Absolute but not canonical: a path that does not exist yet is allowed.
    let mut paths = Vec::with_capacity(raw_paths.len());
    for raw in &raw_paths {
        match std::path::absolute(raw) {
            Ok(path) => paths.push(path),
            Err(err) => {
                eprintln!("twc: cannot resolve '{}': {err}", Path::new(raw).display());
                return ExitCode::FAILURE;
            }
        }
    }

    let app = match app_binary() {
        Ok(app) if app.is_file() => app,
        Ok(app) => {
            eprintln!(
                "twc: Twominal Code was not found at {}. Reinstall Twominal Code.",
                app.display()
            );
            return ExitCode::FAILURE;
        }
        Err(err) => {
            eprintln!("twc: cannot locate Twominal Code: {err}");
            return ExitCode::FAILURE;
        }
    };

    match launch(&app, &paths) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("twc: cannot start {}: {err}", app.display());
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(args: &[&str]) -> Result<Invocation, UsageError> {
        parse_args(args.iter().map(OsString::from))
    }

    fn open(paths: &[&str]) -> Result<Invocation, UsageError> {
        Ok(Invocation::Open(paths.iter().map(OsString::from).collect()))
    }

    #[test]
    fn no_arguments_opens_nothing() {
        assert_eq!(parse(&[]), open(&[]));
    }

    // ID-3
    #[test]
    fn paths_are_kept_in_order() {
        assert_eq!(parse(&[".", "src/main.rs"]), open(&[".", "src/main.rs"]));
    }

    #[test]
    fn help_and_version_flags() {
        assert_eq!(parse(&["-h"]), Ok(Invocation::Help));
        assert_eq!(parse(&["--help"]), Ok(Invocation::Help));
        assert_eq!(parse(&["-v"]), Ok(Invocation::Version));
        assert_eq!(parse(&["foo", "--version"]), Ok(Invocation::Version));
    }

    #[test]
    fn unknown_option_is_an_error() {
        assert_eq!(
            parse(&["--wait", "foo"]),
            Err(UsageError("unknown option '--wait'".into()))
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_installed_app_is_opened_as_its_bundle() {
        assert_eq!(
            app_bundle(Path::new(
                "/Applications/Twominal Code.app/Contents/MacOS/twominal-code"
            )),
            Some(Path::new("/Applications/Twominal Code.app"))
        );
        assert_eq!(
            app_bundle(Path::new("/repo/src-tauri/target/debug/twominal-code")),
            None
        );
        assert_eq!(
            app_bundle(Path::new("/x/Contents/MacOS/twominal-code")),
            None
        );
    }

    #[test]
    fn double_dash_ends_options() {
        assert_eq!(
            parse(&["--", "-weird", "--help"]),
            open(&["-weird", "--help"])
        );
    }
}
