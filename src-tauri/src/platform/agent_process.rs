//! Agent processes (SRS ACP-2, ACP-9): the transport between the webview's
//! Agent Client Protocol client and an agent. An agent is a program spoken to
//! over stdin and stdout, one JSON message per line; this module moves the
//! lines and knows nothing of what they mean. Each session has a process of
//! its own, which belongs to the window that started it and ends with it.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};

use super::child;
use super::env;
use super::error::{Error, Result};
use super::lane_tools::LaneTools;

/// How long an agent has to finish by itself once its input closed, and then
/// once it was asked to end.
const GRACE: Duration = Duration::from_millis(1500);
const POLL: Duration = Duration::from_millis(50);

/// The program to run, as resolved by the agent host.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentLaunch {
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// The project folder.
    pub cwd: PathBuf,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

/// What the webview hears from an agent.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum AgentEvent {
    /// One line the agent wrote to stdout: a protocol message.
    Message { body: String },
    /// A line the agent wrote to stderr.
    Log { text: String },
    /// The process ended, with its exit code or the signal that ended it.
    Exit {
        code: Option<i32>,
        signal: Option<i32>,
    },
}

struct Process {
    window: String,
    /// Dropping it closes the agent's stdin.
    input: Option<Sender<Vec<u8>>>,
    child: Arc<Mutex<Child>>,
    /// The program and its arguments, to know which installed version is in use.
    words: Vec<String>,
}

#[derive(Default)]
pub struct AgentProcesses {
    running: Mutex<HashMap<u32, Process>>,
    next_id: AtomicU32,
}

impl AgentProcesses {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Process>> {
        self.running.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The window closed: its agents end.
    pub fn window_destroyed(&self, label: &str) {
        self.end_where(|p| p.window == label);
    }

    /// The app quits.
    pub fn end_all(&self) {
        self.end_where(|_| true);
    }

    /// Asks them to end at once: no one is left to wait for them.
    fn end_where(&self, which: impl Fn(&Process) -> bool) {
        let mut running = self.lock();
        for process in running.values_mut().filter(|p| which(p)) {
            process.input = None;
            signal_group(&process.child, Signal::End);
        }
    }

    /// Whether an agent runs from a file under `dir`.
    pub fn uses(&self, dir: &Path) -> bool {
        self.lock()
            .values()
            .any(|p| p.words.iter().any(|word| Path::new(word).starts_with(dir)))
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Signal {
    End,
    Kill,
}

/// Signals the agent and what it started (its tool servers, its commands):
/// on Unix its process group, on Windows its process tree.
fn signal_group(child: &Arc<Mutex<Child>>, signal: Signal) {
    let mut child = child.lock().unwrap_or_else(|e| e.into_inner());
    #[cfg(unix)]
    {
        let number = match signal {
            Signal::End => libc::SIGTERM,
            Signal::Kill => libc::SIGKILL,
        };
        // The agent leads its own group (see `launch`), so this reaches no one else.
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

struct Started {
    child: Arc<Mutex<Child>>,
    input: Sender<Vec<u8>>,
}

/// Starts an agent and the threads that move its lines. `on_event` gets
/// everything it says; `Exit` comes last, once.
fn launch(
    launch: &AgentLaunch,
    on_event: impl Fn(AgentEvent) + Send + Sync + 'static,
) -> Result<Started> {
    if !launch.cwd.is_dir() {
        return Err(Error::new(
            "ENOTDIR",
            format!("{} is not a folder", launch.cwd.display()),
        ));
    }
    if env::which(&launch.command).is_none() {
        return Err(Error::new(
            "ENOENT",
            format!("{} was not found on this computer", launch.command),
        ));
    }
    let mut cmd = child::command(
        &launch.command,
        &launch.args,
        &Some(launch.cwd.clone()),
        &launch.env,
    );
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = child::spawn(cmd)
        .map_err(|e| Error::new("EIO", format!("cannot start {}: {e}", launch.command)))?;
    let pipes = (child.stdin.take(), child.stdout.take(), child.stderr.take());
    let (Some(mut stdin), Some(stdout), Some(stderr)) = pipes else {
        return Err(Error::new("EIO", "the agent has no pipes"));
    };

    let (input, queue) = mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        for bytes in queue {
            if stdin.write_all(&bytes).and_then(|_| stdin.flush()).is_err() {
                break;
            }
        }
    });

    let on_event = Arc::new(on_event);
    let log = on_event.clone();
    let stderr = child::forward_lines(stderr, move |text| {
        log(AgentEvent::Log { text });
        true
    });
    let message = on_event.clone();
    let stdout = child::forward_lines(stdout, move |body| {
        if !body.trim().is_empty() {
            message(AgentEvent::Message { body });
        }
        true
    });

    let child = Arc::new(Mutex::new(child));
    let waited = child.clone();
    std::thread::spawn(move || {
        // Its output closing ends the conversation, so an agent that stays
        // after that is ended too.
        let mut closed: Option<Instant> = None;
        let status = loop {
            let status = waited
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .try_wait()
                .ok()
                .flatten();
            if status.is_some() {
                break status;
            }
            if stdout.is_finished() {
                let since = *closed.get_or_insert_with(Instant::now);
                if since.elapsed() > GRACE {
                    signal_group(&waited, Signal::Kill);
                    break waited.lock().unwrap_or_else(|e| e.into_inner()).wait().ok();
                }
            }
            std::thread::sleep(POLL);
        };
        // What it wrote last still counts. Something it left running may hold
        // the pipes open, so this does not wait for long.
        let deadline = Instant::now() + Duration::from_millis(500);
        while !(stdout.is_finished() && stderr.is_finished()) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        signal_group(&waited, Signal::End);
        #[cfg(unix)]
        let signal = status.and_then(|s| std::os::unix::process::ExitStatusExt::signal(&s));
        #[cfg(not(unix))]
        let signal = None;
        on_event(AgentEvent::Exit {
            code: status.and_then(|s| s.code()),
            signal,
        });
    });
    Ok(Started { child, input })
}

/// Lets the agent finish by itself, then makes it.
fn end(child: Arc<Mutex<Child>>) {
    std::thread::spawn(move || {
        let ended = |within: Duration| {
            let deadline = Instant::now() + within;
            while Instant::now() < deadline {
                let status = child.lock().unwrap_or_else(|e| e.into_inner()).try_wait();
                if !matches!(status, Ok(None)) {
                    return true;
                }
                std::thread::sleep(POLL);
            }
            false
        };
        if !ended(GRACE) {
            signal_group(&child, Signal::End);
            if !ended(GRACE) {
                signal_group(&child, Signal::Kill);
            }
        }
    });
}

/// Starts an agent in the project folder; what it says comes on `events`.
#[tauri::command]
pub async fn agent_start<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    launch: AgentLaunch,
    events: Channel<AgentEvent>,
) -> Result<u32> {
    let label = window.label().to_owned();
    super::fs::blocking(move || {
        // May take a moment the first time, and must not happen under the lock.
        env::login_env();
        let processes = app.state::<AgentProcesses>();
        let id = processes.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        // Held until the process is listed, so one that ends at once finds itself there.
        let mut running = processes.lock();
        let handle = app.clone();
        let started = self::launch(&launch, move |event| {
            let ended = matches!(event, AgentEvent::Exit { .. });
            if ended {
                handle.state::<AgentProcesses>().lock().remove(&id);
            }
            let _ = events.send(event);
            if ended {
                // It may have been removed or updated while it ran.
                super::agents::clear_unused(&handle);
            }
        })?;
        let mut words = vec![launch.command];
        words.extend(launch.args);
        running.insert(
            id,
            Process {
                window: label,
                input: Some(started.input),
                child: started.child,
                words,
            },
        );
        Ok(id)
    })
    .await
}

/// Sends one protocol message: JSON text without line breaks.
#[tauri::command]
pub fn agent_send(processes: State<'_, AgentProcesses>, id: u32, message: String) -> Result<()> {
    let ended = || Error::new("ESRCH", "the agent has ended");
    let running = processes.lock();
    let process = running.get(&id).ok_or_else(ended)?;
    let mut line = message.into_bytes();
    line.push(b'\n');
    process
        .input
        .as_ref()
        .ok_or_else(ended)?
        .send(line)
        .map_err(|_| ended())
}

/// Ends an agent: closes its input, and makes it end if it does not.
#[tauri::command]
pub fn agent_stop(processes: State<'_, AgentProcesses>, id: u32) {
    if let Some(process) = processes.lock().get_mut(&id) {
        process.input = None;
        end(process.child.clone());
    }
}

/// A reload starts over: the agents this window's last load started end, and
/// what they had to reach this app with.
#[tauri::command]
pub fn agent_kill_window<R: Runtime>(
    window: WebviewWindow<R>,
    processes: State<'_, AgentProcesses>,
    lane_tools: State<'_, LaneTools>,
) {
    processes.window_destroyed(window.label());
    lane_tools.window_destroyed(window.label());
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn shell(script: &str) -> AgentLaunch {
        AgentLaunch {
            command: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            cwd: std::env::temp_dir(),
            env: HashMap::from([("AGENT_TEST".into(), "yes".into())]),
        }
    }

    fn run(launch_: &AgentLaunch) -> (Started, mpsc::Receiver<AgentEvent>) {
        let (tx, rx) = mpsc::channel();
        let started = launch(launch_, move |event| {
            let _ = tx.send(event);
        })
        .unwrap();
        (started, rx)
    }

    fn until_exit(events: &mpsc::Receiver<AgentEvent>) -> Vec<AgentEvent> {
        let mut seen = Vec::new();
        loop {
            let event = events.recv_timeout(Duration::from_secs(10)).unwrap();
            let last = matches!(event, AgentEvent::Exit { .. });
            seen.push(event);
            if last {
                return seen;
            }
        }
    }

    #[test]
    fn lines_go_both_ways_and_the_exit_comes_last() {
        let (started, events) = run(&shell(
            r#"read line; echo "$line"; echo; echo "{\"env\":\"$AGENT_TEST\"}"; echo oops >&2; exit 3"#,
        ));
        started.input.send(b"{\"id\":1}\n".to_vec()).unwrap();
        let seen = until_exit(&events);
        let messages: Vec<_> = seen
            .iter()
            .filter_map(|e| match e {
                AgentEvent::Message { body } => Some(body.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(messages, [r#"{"id":1}"#, r#"{"env":"yes"}"#]);
        assert!(seen.contains(&AgentEvent::Log {
            text: "oops".into()
        }));
        assert_eq!(
            seen.last(),
            Some(&AgentEvent::Exit {
                code: Some(3),
                signal: None
            })
        );
    }

    #[test]
    fn a_crash_reports_its_signal() {
        let (_started, events) = run(&shell("kill -SEGV $$"));
        assert_eq!(
            until_exit(&events).last(),
            Some(&AgentEvent::Exit {
                code: None,
                signal: Some(libc::SIGSEGV)
            })
        );
    }

    #[test]
    fn closing_the_input_lets_an_agent_finish() {
        let (started, events) = run(&shell("cat >/dev/null; echo saved"));
        drop(started.input);
        end(started.child);
        assert_eq!(
            until_exit(&events),
            [
                AgentEvent::Message {
                    body: "saved".into()
                },
                AgentEvent::Exit {
                    code: Some(0),
                    signal: None
                }
            ]
        );
    }

    #[test]
    fn an_agent_that_stays_is_ended_with_its_children() {
        let (started, events) = run(&shell("trap '' TERM; sleep 60 & echo $!; wait; sleep 60"));
        let AgentEvent::Message { body } = events.recv_timeout(Duration::from_secs(10)).unwrap()
        else {
            panic!("no child id");
        };
        drop(started.input);
        end(started.child);
        assert!(matches!(
            until_exit(&events).last(),
            Some(AgentEvent::Exit { code: None, .. })
        ));
        let child: libc::pid_t = body.parse().unwrap();
        std::thread::sleep(Duration::from_millis(200));
        // SAFETY: signal 0 only asks whether the process exists.
        assert_eq!(unsafe { libc::kill(child, 0) }, -1);
    }

    #[test]
    fn a_missing_program_or_folder_is_named() {
        let mut launch_ = shell("");
        launch_.command = "no-such-agent-anywhere".into();
        let error = launch(&launch_, |_| {}).err().unwrap();
        assert_eq!(error.code, "ENOENT");
        assert!(error.message.contains("no-such-agent-anywhere"));
        launch_.cwd = PathBuf::from("/no/such/folder");
        assert_eq!(launch(&launch_, |_| {}).err().unwrap().code, "ENOTDIR");
    }
}
