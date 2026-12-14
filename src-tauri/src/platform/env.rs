//! The environment of the user's login shell, for terminals (and later git,
//! tasks and debug adapters). An app started from the Finder or the Dock
//! gets a sparse environment: a PATH without Homebrew, none of the variables
//! the user's shell files set. As VS Code does, the user's shell runs once as
//! an interactive login shell and its environment is kept.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
#[cfg(unix)]
use std::time::Duration;

/// As VS Code's `application.shellEnvironmentResolutionTimeout`.
#[cfg(unix)]
const TIMEOUT: Duration = Duration::from_secs(10);
/// Printed before the environment, so whatever the shell's files print is skipped.
#[cfg(unix)]
const MARKER: &str = "__TWOMINAL_ENV_START__";
/// Set while resolving, so shell files can skip slow work (VS Code sets
/// VSCODE_RESOLVING_ENVIRONMENT the same way).
#[cfg(unix)]
const RESOLVING: &str = "TWOMINAL_RESOLVING_ENVIRONMENT";

static LOGIN_ENV: OnceLock<HashMap<String, String>> = OnceLock::new();

/// Starts resolving in the background, so the first terminal need not wait.
pub fn start() {
    std::thread::spawn(|| {
        let _ = login_env();
    });
}

/// The login shell's environment; the app's own if it cannot be had.
pub fn login_env() -> &'static HashMap<String, String> {
    LOGIN_ENV.get_or_init(|| {
        let started = std::time::Instant::now();
        match resolve() {
            Ok(env) => {
                log::info!(
                    "login shell environment resolved in {} ms",
                    started.elapsed().as_millis()
                );
                env
            }
            Err(err) => {
                log::warn!("cannot resolve the login shell environment ({err}); using the app's");
                own()
            }
        }
    })
}

/// A variable of the login environment. Windows does not mind how a name is
/// written, and has `Path` where others have `PATH`.
pub fn login_var(name: &str) -> Option<String> {
    let env = login_env();
    if cfg!(windows) {
        let same = env.iter().find(|(key, _)| key.eq_ignore_ascii_case(name));
        return same.map(|(_, value)| value.clone());
    }
    env.get(name).cloned()
}

/// The user's home folder, as programs learn of it.
pub fn home() -> Option<PathBuf> {
    let name = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    login_var(name).filter(|v| !v.is_empty()).map(Into::into)
}

/// The environment that this app was started with.
fn own() -> HashMap<String, String> {
    let env = std::env::vars_os()
        .filter_map(|(key, value)| Some((key.into_string().ok()?, value.into_string().ok()?)))
        .collect();
    if cfg!(target_os = "linux") {
        without_image(env)
    } else {
        env
    }
}

/// An AppImage starts with variables that make this app use the libraries in
/// it. Programs of the user have to use their own.
fn without_image(mut env: HashMap<String, String>) -> HashMap<String, String> {
    let Some(image) = env.remove("APPDIR").filter(|dir| dir.len() > 1) else {
        return env;
    };
    for name in ["APPIMAGE", "ARGV0", "OWD", "APPIMAGE_UUID"] {
        env.remove(name);
    }
    // Set for the app as a whole, without naming a folder.
    for name in ["GDK_BACKEND", "GTK_THEME", "GTK_IM_MODULE_FILE"] {
        env.remove(name);
    }
    env.into_iter()
        .filter_map(|(name, value)| {
            if !value.contains(&image) {
                return Some((name, value));
            }
            let rest: Vec<&str> = value
                .split(':')
                .filter(|part| !part.starts_with(&image) && !part.is_empty())
                .collect();
            (!rest.is_empty()).then(|| (name, rest.join(":")))
        })
        .collect()
}

/// The login environment, for `${env:NAME}` in tasks and launch configurations.
#[tauri::command]
pub async fn env_login() -> HashMap<String, String> {
    tauri::async_runtime::spawn_blocking(|| login_env().clone())
        .await
        .unwrap_or_default()
}

/// The user's shell: `$SHELL`, else the account's, or the platform's usual one.
pub fn user_shell() -> String {
    #[cfg(windows)]
    {
        // As VS Code: the newer PowerShell, if there is one.
        which("pwsh")
            .or_else(|| which("powershell"))
            .map(|path| path.to_string_lossy().into_owned())
            .unwrap_or_else(|| "powershell.exe".to_owned())
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty())
            .or_else(account_shell)
            .unwrap_or_else(|| {
                if cfg!(target_os = "macos") {
                    "/bin/zsh".to_owned()
                } else {
                    "/bin/bash".to_owned()
                }
            })
    }
}

/// The shell that the system has for this user. What starts the app may not say
/// it: `$SHELL` is missing in some sessions of Linux and under launchers.
#[cfg(unix)]
fn account_shell() -> Option<String> {
    let mut buffer = vec![0; 16 * 1024];
    let mut entry = std::mem::MaybeUninit::<libc::passwd>::uninit();
    let mut found = std::ptr::null_mut();
    // SAFETY: the entry and the buffer are as large as they say, and live
    // until the shell's name is copied out of them.
    let shell = unsafe {
        let status = libc::getpwuid_r(
            libc::getuid(),
            entry.as_mut_ptr(),
            buffer.as_mut_ptr(),
            buffer.len(),
            &mut found,
        );
        if status != 0 || found.is_null() || (*found).pw_shell.is_null() {
            return None;
        }
        std::ffi::CStr::from_ptr((*found).pw_shell)
    };
    let shell = shell.to_str().ok()?;
    // Accounts that nobody logs in to have such as `/usr/bin/false`.
    let usable =
        Path::new(shell).is_file() && !shell.ends_with("/false") && !shell.ends_with("/nologin");
    usable.then(|| shell.to_owned())
}

/// Finds `program` on the login shell's PATH (or checks it, if it is a path).
pub fn which(program: &str) -> Option<PathBuf> {
    let path = Path::new(program);
    let names = if cfg!(windows) {
        names_on_windows(program)
    } else {
        vec![program.to_owned()]
    };
    let in_folder = |folder: &Path| {
        names
            .iter()
            .map(|name| folder.join(name))
            .find(|candidate| is_executable(candidate))
    };
    if path.components().count() > 1 {
        return in_folder(Path::new(""));
    }
    let search = login_var("PATH").or_else(|| std::env::var("PATH").ok())?;
    std::env::split_paths(&search).find_map(|dir| in_folder(&dir))
}

/// The files that a program may be, in the order of Windows. One without an
/// extension cannot run there: Node.js has an `npm` for Unix shells next to
/// `npm.cmd`.
fn names_on_windows(program: &str) -> Vec<String> {
    const RUNNABLE: [&str; 4] = [".com", ".exe", ".bat", ".cmd"];
    let lower = program.to_ascii_lowercase();
    let as_it_is = RUNNABLE.iter().any(|end| lower.ends_with(end));
    let itself = as_it_is.then(|| program.to_owned());
    let longer = RUNNABLE.iter().map(|end| format!("{program}{end}"));
    itself.into_iter().chain(longer).collect()
}

fn is_executable(path: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        path.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        // What the Store installs is a link of a kind that can be run but not followed.
        path.is_file() || path.symlink_metadata().is_ok_and(|m| m.is_file())
    }
}

#[cfg(unix)]
fn resolve() -> Result<HashMap<String, String>, String> {
    use std::io::Read;
    use std::process::{Command, Stdio};

    let shell = user_shell();
    let script = format!("printf '%s' '{MARKER}'; /usr/bin/env -0");
    let mut child = Command::new(&shell)
        .args(["-i", "-l", "-c", &script])
        .env_clear()
        .envs(own())
        .env(RESOLVING, "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("cannot run {shell}: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("no output")?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut output = Vec::new();
        let _ = stdout.read_to_end(&mut output);
        let _ = tx.send(output);
    });
    match rx.recv_timeout(TIMEOUT) {
        Ok(output) => {
            let _ = child.wait();
            parse(&output)
        }
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(format!("{shell} took longer than {} s", TIMEOUT.as_secs()))
        }
    }
}

#[cfg(not(unix))]
fn resolve() -> Result<HashMap<String, String>, String> {
    Ok(own())
}

/// Reads `env -0` output after the marker.
#[cfg(unix)]
fn parse(output: &[u8]) -> Result<HashMap<String, String>, String> {
    let marker = MARKER.as_bytes();
    let start = output
        .windows(marker.len())
        .position(|w| w == marker)
        .ok_or("the shell printed no environment")?
        + marker.len();
    let mut env = HashMap::new();
    for entry in output[start..].split(|&b| b == 0) {
        let Ok(entry) = std::str::from_utf8(entry) else {
            continue;
        };
        if let Some((key, value)) = entry.split_once('=') {
            // Per-process values, and the marker variable, are not the user's.
            if key.is_empty() || matches!(key, "_" | "SHLVL" | "PWD" | "OLDPWD" | RESOLVING) {
                continue;
            }
            env.insert(key.to_owned(), value.to_owned());
        }
    }
    if env.is_empty() {
        return Err("the shell printed an empty environment".into());
    }
    Ok(env)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_app_image_keeps_its_variables_to_itself() {
        let env = |entries: &[(&str, &str)]| -> HashMap<String, String> {
            let own = |(a, b): &(&str, &str)| ((*a).to_owned(), (*b).to_owned());
            entries.iter().map(own).collect()
        };
        let given = env(&[
            ("APPDIR", "/tmp/.mount_x"),
            ("APPIMAGE", "/home/me/T.AppImage"),
            ("GDK_BACKEND", "x11"),
            ("GTK_PATH", "/tmp/.mount_x/usr/lib/gtk-3.0"),
            ("XDG_DATA_DIRS", "/tmp/.mount_x/usr/share:/usr/share::"),
            ("PATH", "/tmp/.mount_x/usr/bin:/usr/bin:/bin"),
            ("HOME", "/home/me"),
        ]);
        let left = env(&[
            ("XDG_DATA_DIRS", "/usr/share"),
            ("PATH", "/usr/bin:/bin"),
            ("HOME", "/home/me"),
        ]);
        assert_eq!(without_image(given), left);
        let usual = env(&[("GDK_BACKEND", "wayland"), ("PATH", "/usr/bin")]);
        assert_eq!(without_image(usual.clone()), usual);
    }

    #[test]
    fn a_script_for_other_shells_is_no_program_on_windows() {
        assert_eq!(
            names_on_windows("npm"),
            ["npm.com", "npm.exe", "npm.bat", "npm.cmd"]
        );
        assert_eq!(names_on_windows("Node.EXE")[0], "Node.EXE");
        assert_eq!(names_on_windows("python3.12")[1], "python3.12.exe");
    }

    #[cfg(windows)]
    #[test]
    fn finds_programs_on_the_path() {
        let found = which("cmd").unwrap();
        assert!(found.is_absolute() && found.extension().is_some());
        let full = r"C:\Windows\System32\cmd";
        assert_eq!(which(full), Some(PathBuf::from(format!("{full}.exe"))));
        assert!(which("surely-not-a-real-program-name").is_none());
        assert!(login_var("path").is_some());
        assert!(home().unwrap().is_dir());
        assert!(Path::new(&user_shell()).is_file());
    }

    #[cfg(unix)]
    #[test]
    fn parses_env_output_after_banner_noise() {
        let mut output = b"Welcome!\nsome banner".to_vec();
        output.extend_from_slice(MARKER.as_bytes());
        output.extend_from_slice(
            b"PATH=/opt/bin:/usr/bin\0MULTI=a\nb\0_=/usr/bin/env\0SHLVL=2\0EMPTY=\0",
        );
        let env = parse(&output).unwrap();
        assert_eq!(env["PATH"], "/opt/bin:/usr/bin");
        assert_eq!(env["MULTI"], "a\nb");
        assert_eq!(env["EMPTY"], "");
        assert!(!env.contains_key("_") && !env.contains_key("SHLVL"));
        assert!(parse(b"no marker").is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn finds_the_shell_of_the_account() {
        let shell = account_shell().unwrap();
        assert!(Path::new(&shell).is_file(), "{shell}");
    }

    #[cfg(unix)]
    #[test]
    fn finds_programs_on_the_path() {
        assert!(which("sh").is_some());
        assert_eq!(which("/bin/sh"), Some(PathBuf::from("/bin/sh")));
        assert!(which("surely-not-a-real-program-name").is_none());
    }
}
