//! The environment of the user's login shell, for terminals (and later git,
//! tasks and debug adapters). An app started from the Finder or the Dock
//! gets a sparse environment: a PATH without Homebrew, none of the variables
//! the user's shell files set. As VS Code does, the user's shell runs once as
//! an interactive login shell and its environment is kept.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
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
                std::env::vars().collect()
            }
        }
    })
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
        "powershell.exe".to_owned()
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
    if path.components().count() > 1 {
        return is_executable(path).then(|| path.to_path_buf());
    }
    let search = login_env()
        .get("PATH")
        .cloned()
        .or_else(|| std::env::var("PATH").ok())?;
    let extensions: Vec<String> = if cfg!(windows) {
        vec![String::new(), ".exe".into(), ".cmd".into(), ".bat".into()]
    } else {
        vec![String::new()]
    };
    std::env::split_paths(&search).find_map(|dir| {
        extensions.iter().find_map(|ext| {
            let candidate = dir.join(format!("{program}{ext}"));
            is_executable(&candidate).then_some(candidate)
        })
    })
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
        path.is_file()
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
    Ok(std::env::vars().collect())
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;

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

    #[test]
    fn finds_programs_on_the_path() {
        assert!(which("sh").is_some());
        assert_eq!(which("/bin/sh"), Some(PathBuf::from("/bin/sh")));
        assert!(which("surely-not-a-real-program-name").is_none());
    }
}
