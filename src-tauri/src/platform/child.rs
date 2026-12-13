//! Child programs the app talks to over pipes: debug adapters (`dap`) and
//! agents (`agent_process`). They run with the login shell's environment.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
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

/// Has the program lead a process group of its own, for `signal_group`.
pub fn own_group(cmd: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    #[cfg(not(unix))]
    let _ = cmd;
}

#[derive(Clone, Copy, PartialEq)]
pub enum Signal {
    End,
    Kill,
}

/// Signals a program and what it started: on Unix its process group, on
/// Windows its process tree. It must have been started with `own_group`.
pub fn signal_group(child: &Arc<Mutex<Child>>, signal: Signal) {
    let mut child = child.lock().unwrap_or_else(|e| e.into_inner());
    #[cfg(unix)]
    {
        let number = match signal {
            Signal::End => libc::SIGTERM,
            Signal::Kill => libc::SIGKILL,
        };
        // It leads its own group, so this reaches no one else.
        // SAFETY: `killpg` only sends a signal; a group that is gone is an error we ignore.
        unsafe {
            libc::killpg(child.id() as libc::pid_t, number);
        }
        if signal == Signal::Kill {
            let _ = child.kill();
        }
    }
    #[cfg(windows)]
    {
        let _ = signal;
        use std::os::windows::process::CommandExt;
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .creation_flags(0x0800_0000)
            .status();
        let _ = child.kill();
    }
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

/// Hears when a program ends. Nobody has to wake up again and again to look,
/// which would cost processor time as long as it runs (SRS PERF-4).
pub struct Ending(Receiver<()>);

impl Ending {
    pub fn of(child: &Arc<Mutex<Child>>) -> Self {
        let (running, ended) = mpsc::channel::<()>();
        let child = child.clone();
        std::thread::spawn(move || {
            wait_until_ended(&child);
            drop(running);
        });
        Self(ended)
    }

    /// Waits that long at most, and says whether it has ended. Its status is
    /// still to be had from `Child::wait`, which then does not block.
    pub fn within(&self, time: Duration) -> bool {
        !matches!(self.0.recv_timeout(time), Err(RecvTimeoutError::Timeout))
    }
}

/// Blocks, but leaves the lock to others, who may have to end the program.
#[cfg(unix)]
fn wait_until_ended(child: &Mutex<Child>) {
    let id = child.lock().unwrap_or_else(|e| e.into_inner()).id();
    loop {
        // SAFETY: `waitid` only writes to `info`. With WNOWAIT the program
        // stays a zombie, so its id cannot become that of another one before
        // `Child` has its status.
        let result = unsafe {
            let mut info: libc::siginfo_t = std::mem::zeroed();
            libc::waitid(libc::P_PID, id, &mut info, libc::WEXITED | libc::WNOWAIT)
        };
        // Any other error says that there is no such child: somebody has its status already.
        if result == 0 || std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted
        {
            return;
        }
    }
}

#[cfg(not(unix))]
fn wait_until_ended(child: &Mutex<Child>) {
    while matches!(
        child.lock().unwrap_or_else(|e| e.into_inner()).try_wait(),
        Ok(None)
    ) {
        std::thread::sleep(Duration::from_millis(200));
    }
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

    fn started(script: &str) -> Arc<Mutex<Child>> {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        Arc::new(Mutex::new(spawn(command).unwrap()))
    }

    #[test]
    fn an_end_is_heard_at_once_and_the_status_is_kept() {
        let child = started("sleep 0.3; exit 7");
        let ending = Ending::of(&child);
        assert!(!ending.within(Duration::from_millis(50)));
        let from = Instant::now();
        assert!(ending.within(Duration::from_secs(10)));
        assert!(from.elapsed() < Duration::from_secs(5));
        assert_eq!(child.lock().unwrap().wait().unwrap().code(), Some(7));
        // Also for who asks later, or after somebody has the status.
        assert!(ending.within(Duration::ZERO));
        assert!(Ending::of(&child).within(Duration::from_secs(10)));
    }

    #[test]
    fn a_program_can_be_ended_while_somebody_waits_for_it() {
        let child = started("exec sleep 60");
        let ending = Ending::of(&child);
        assert!(!ending.within(Duration::from_millis(50)));
        child.lock().unwrap().kill().unwrap();
        assert!(ending.within(Duration::from_secs(10)));
        assert!(!child.lock().unwrap().wait().unwrap().success());
    }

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
