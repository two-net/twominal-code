//! Child programs the app talks to over pipes: debug adapters (`dap`) and
//! agents (`agent_process`). They run with the login shell's environment.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::env;

/// A command for `program`, a path or a name on the login shell's PATH.
/// `extra` goes on top of the login environment.
pub fn command(
    program: &str,
    args: &[String],
    cwd: &Option<PathBuf>,
    extra: &HashMap<String, String>,
) -> Command {
    let resolved = env::which(program)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| program.to_owned());
    let mut cmd = Command::new(resolved);
    cmd.args(args);
    cmd.env_clear();
    cmd.envs(env::login_env());
    cmd.envs(extra);
    if let Some(dir) = cwd.as_ref().filter(|d| d.is_dir()) {
        cmd.current_dir(dir);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // No console window for the program.
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

/// Starts a command with all three streams piped.
pub fn spawn(mut cmd: Command) -> std::io::Result<Child> {
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
}

/// Calls `on_line` with each line of `from`, on a thread of its own, until it
/// returns false. Bytes that are not UTF-8 are replaced, not dropped.
pub fn forward_lines(
    from: impl Read + Send + 'static,
    mut on_line: impl FnMut(String) -> bool + Send + 'static,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(from);
        let mut line = Vec::new();
        loop {
            line.clear();
            match reader.read_until(b'\n', &mut line) {
                Ok(0) => break,
                Ok(_) => {
                    let text = String::from_utf8_lossy(&line);
                    if !on_line(text.trim_end_matches(['\r', '\n']).to_owned()) {
                        break;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
    })
}

/// Waits for a program to end after its output closed, killing it if it lingers.
pub fn exit_code(child: &Arc<Mutex<Child>>) -> Option<i32> {
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        let mut child = child.lock().unwrap_or_else(|e| e.into_inner());
        match child.try_wait() {
            Ok(Some(status)) => return status.code(),
            Ok(None) if Instant::now() < deadline => {}
            _ => {
                let _ = child.kill();
                return child.wait().ok().and_then(|s| s.code());
            }
        }
        drop(child);
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn lines_come_without_their_ends_and_with_bad_bytes_replaced() {
        let (tx, rx) = std::sync::mpsc::channel();
        forward_lines(&b"one\r\ntwo \xff\nlast"[..], move |line| {
            tx.send(line).is_ok()
        })
        .join()
        .unwrap();
        let lines: Vec<String> = rx.iter().collect();
        assert_eq!(lines, ["one", "two \u{fffd}", "last"]);
    }
}
