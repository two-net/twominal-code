//! Child programs the app talks to over pipes: debug adapters (`dap`) and
//! agents (`agent_process`). They run with the login shell's environment.
//!
//! A program may start others. On Unix those are in its process group, and on
//! Windows in its job, so that all of them can be ended together.

use std::collections::HashMap;
use std::ffi::OsStr;
use std::io::{BufRead, BufReader, Read};
use std::ops::{Deref, DerefMut};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::env;

/// A command that opens no console window on Windows, where each program
/// that is made for one would have its own.
pub fn quiet(program: impl AsRef<OsStr>) -> Command {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    cmd
}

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
    let mut cmd = quiet(resolved);
    cmd.args(args);
    cmd.env_clear();
    cmd.envs(env::login_env());
    cmd.envs(extra);
    if let Some(dir) = cwd.as_ref().filter(|d| d.is_dir()) {
        cmd.current_dir(dir);
    }
    cmd
}

/// A program that was started, and on Windows the job with what it starts.
pub struct Program {
    child: Child,
    #[cfg(windows)]
    job: Option<job::Job>,
}

impl Deref for Program {
    type Target = Child;
    fn deref(&self) -> &Child {
        &self.child
    }
}

impl DerefMut for Program {
    fn deref_mut(&mut self) -> &mut Child {
        &mut self.child
    }
}

impl Program {
    /// Ends it at once. On Windows with what it started, as VS Code does it:
    /// there it may be `cmd.exe`, which runs the real one.
    pub fn kill(&mut self) -> std::io::Result<()> {
        #[cfg(windows)]
        if let Some(job) = &self.job {
            job.end();
        }
        self.child.kill()
    }
}

/// Starts a command with all three streams piped.
pub fn spawn(mut cmd: Command) -> std::io::Result<Program> {
    start(piped(&mut cmd), false)
}

/// Has a command take its input from us and give us what it writes.
pub fn piped(cmd: &mut Command) -> &mut Command {
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
}

/// Starts a command that leads a group of its own, for `signal_group`.
pub fn spawn_group(cmd: &mut Command) -> std::io::Result<Program> {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    start(cmd, true)
}

/// `bound`: what it leaves running ends when nobody holds the `Program` any
/// more, or this app ends in whatever way (Windows).
fn start(cmd: &mut Command, bound: bool) -> std::io::Result<Program> {
    let child = cmd.spawn()?;
    #[cfg(not(windows))]
    let _ = bound;
    Ok(Program {
        // What it starts before this is not in the job. Nothing is as fast.
        #[cfg(windows)]
        job: job::Job::with(&child, bound)
            .inspect_err(|e| log::warn!("a program has no job: {e}"))
            .ok(),
        child,
    })
}

#[cfg(windows)]
mod job {
    use std::io::{Error, Result};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::process::Child;
    use std::ptr::null;

    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_BREAKAWAY_OK, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    /// A program and all that it starts, except what asks to be apart.
    pub struct Job(OwnedHandle);

    impl Job {
        pub fn with(child: &Child, bound: bool) -> Result<Self> {
            // SAFETY: the handle is new and ours, the limits are as large as
            // they say, and the program's handle lives as long as `child`.
            unsafe {
                let handle = CreateJobObjectW(null(), null());
                if handle.is_null() {
                    return Err(Error::last_os_error());
                }
                let job = Self(OwnedHandle::from_raw_handle(handle));
                let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK
                    | if bound {
                        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                    } else {
                        0
                    };
                let set = SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    (&raw const limits).cast(),
                    std::mem::size_of_val(&limits) as u32,
                );
                if set == 0 || AssignProcessToJobObject(handle, child.as_raw_handle()) == 0 {
                    return Err(Error::last_os_error());
                }
                Ok(job)
            }
        }

        pub fn end(&self) {
            // SAFETY: the handle is open as long as this is.
            unsafe {
                TerminateJobObject(self.0.as_raw_handle(), 1);
            }
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Signal {
    End,
    Kill,
}

/// Signals a program and what it started. Windows has no way to ask a program
/// without a window to end, so there both signals end it. It must have been
/// started with `spawn_group`.
pub fn signal_group(child: &Arc<Mutex<Program>>, signal: Signal) {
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
    pub fn of(child: &Arc<Mutex<Program>>) -> Self {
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
fn wait_until_ended(child: &Mutex<Program>) {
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

#[cfg(windows)]
fn wait_until_ended(child: &Mutex<Program>) {
    use std::os::windows::io::{AsHandle, AsRawHandle};
    use windows_sys::Win32::System::Threading::{WaitForSingleObject, INFINITE};
    let program = child.lock().unwrap_or_else(|e| e.into_inner());
    // One of our own, which stays open whatever becomes of the other.
    let handle = program.as_handle().try_clone_to_owned();
    drop(program);
    match handle {
        // SAFETY: the handle is open until the end of this.
        Ok(handle) => unsafe {
            WaitForSingleObject(handle.as_raw_handle(), INFINITE);
        },
        Err(err) => log::error!("cannot wait for a program: {err}"),
    }
}

/// Waits for a program to end after its output closed, killing it if it lingers.
pub fn exit_code(child: &Arc<Mutex<Program>>) -> Option<i32> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    fn started(script: &str) -> Arc<Mutex<Program>> {
        let mut command = quiet("/bin/sh");
        command.args(["-c", script]);
        Arc::new(Mutex::new(spawn_group(piped(&mut command)).unwrap()))
    }

    /// The same for PowerShell.
    #[cfg(windows)]
    fn started(script: &str) -> Arc<Mutex<Program>> {
        let mut command = quiet("powershell.exe");
        command.args(["-NoProfile", "-NonInteractive", "-Command", script]);
        Arc::new(Mutex::new(spawn_group(piped(&mut command)).unwrap()))
    }

    /// Ends by itself a moment later, with 7. On a busy computer PowerShell
    /// needs half a minute to start, which is not what is measured here.
    fn short() -> Arc<Mutex<Program>> {
        if cfg!(not(windows)) {
            return started("sleep 0.3; exit 7");
        }
        let mut command = quiet("cmd.exe");
        command.args(["/d", "/c", "ping -n 2 127.0.0.1 >nul & exit 7"]);
        Arc::new(Mutex::new(spawn_group(piped(&mut command)).unwrap()))
    }
    const LONG: &str = if cfg!(windows) {
        "Start-Sleep 60"
    } else {
        "exec sleep 60"
    };

    #[test]
    fn an_end_is_heard_at_once_and_the_status_is_kept() {
        let child = short();
        let ending = Ending::of(&child);
        assert!(!ending.within(Duration::from_millis(50)));
        let from = Instant::now();
        assert!(ending.within(Duration::from_secs(30)));
        assert!(from.elapsed() < Duration::from_secs(20));
        assert_eq!(child.lock().unwrap().wait().unwrap().code(), Some(7));
        // Also for who asks later, or after somebody has the status.
        assert!(ending.within(Duration::ZERO));
        assert!(Ending::of(&child).within(Duration::from_secs(10)));
    }

    #[test]
    fn a_program_can_be_ended_while_somebody_waits_for_it() {
        let child = started(LONG);
        let ending = Ending::of(&child);
        assert!(!ending.within(Duration::from_millis(50)));
        child.lock().unwrap().kill().unwrap();
        assert!(ending.within(Duration::from_secs(10)));
        assert!(!child.lock().unwrap().wait().unwrap().success());
    }

    /// Windows knows the parent of a process only as long as that runs.
    #[cfg(windows)]
    #[test]
    fn what_a_program_leaves_running_can_still_be_ended() {
        let started = started(
            "(Start-Process -PassThru -WindowStyle Hidden powershell.exe '-NoProfile -Command Start-Sleep 60').Id",
        );
        let stdout = started.lock().unwrap().stdout.take().unwrap();
        let mut line = String::new();
        BufReader::new(stdout).read_line(&mut line).unwrap();
        let left: u32 = line.trim().parse().unwrap();
        let runs = || {
            let list = quiet("tasklist.exe")
                .args(["/NH", "/FI", &format!("PID eq {left}")])
                .output()
                .unwrap();
            String::from_utf8_lossy(&list.stdout).contains("powershell")
        };
        assert!(Ending::of(&started).within(Duration::from_secs(30)));
        assert!(runs());
        signal_group(&started, Signal::End);
        std::thread::sleep(Duration::from_millis(500));
        assert!(!runs());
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
