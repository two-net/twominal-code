//! Debug adapters (SRS WB-13): the transport between the webview's Debug
//! Adapter Protocol client and an adapter. The adapter is a program spoken to
//! over stdin and stdout, a server on a port, or a program that listens on a
//! free port it is given (as `dlv dap --listen` does). Messages use DAP's
//! `Content-Length` framing; each one reaches the webview as JSON text. An
//! adapter belongs to the window that started it and ends with it.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{Manager, Runtime, State, WebviewWindow};

use crate::platform::env;

/// How to reach an adapter.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum AdapterLaunch {
    /// A program spoken to over its stdin and stdout.
    #[serde(rename_all = "camelCase")]
    Executable {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        cwd: Option<PathBuf>,
        #[serde(default)]
        env: HashMap<String, String>,
    },
    /// An adapter already listening on a port (`debugServer` in launch.json).
    #[serde(rename_all = "camelCase")]
    Server {
        #[serde(default = "localhost")]
        host: String,
        port: u16,
    },
    /// A program that listens on the free port put in place of `{port}` in its arguments.
    #[serde(rename_all = "camelCase")]
    ExecutableServer {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default)]
        cwd: Option<PathBuf>,
        #[serde(default)]
        env: HashMap<String, String>,
    },
}

fn localhost() -> String {
    "127.0.0.1".to_owned()
}

/// What the webview hears from an adapter.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum DapEvent {
    /// One protocol message, as JSON text.
    Message { body: String },
    /// A line the adapter wrote to stderr (or stdout, when it is a server).
    Log { text: String },
    /// The connection ended; the adapter's exit code when it was a program we started.
    Exit { code: Option<i32> },
}

/// Splits a byte stream into DAP messages.
#[derive(Default)]
pub struct FrameReader {
    buffer: Vec<u8>,
}

impl FrameReader {
    /// The bodies of the messages `bytes` completes; a partial one waits for more.
    pub fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        self.buffer.extend_from_slice(bytes);
        let mut messages = Vec::new();
        while let Some(end) = find(&self.buffer, b"\r\n\r\n") {
            let header = String::from_utf8_lossy(&self.buffer[..end]).into_owned();
            let length = header.split("\r\n").find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.trim()
                    .eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().ok())
                    .flatten()
            });
            let Some(length) = length else {
                // Not a header we can read: drop it and look for the next.
                self.buffer.drain(..end + 4);
                continue;
            };
            let start = end + 4;
            if self.buffer.len() < start + length {
                break;
            }
            let body = String::from_utf8_lossy(&self.buffer[start..start + length]).into_owned();
            self.buffer.drain(..start + length);
            messages.push(body);
        }
        messages
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// A message framed for the adapter.
pub fn frame(body: &str) -> Vec<u8> {
    let mut out = format!("Content-Length: {}\r\n\r\n", body.len()).into_bytes();
    out.extend_from_slice(body.as_bytes());
    out
}

struct Session {
    window: String,
    input: Sender<Vec<u8>>,
    child: Option<Arc<Mutex<Child>>>,
    stream: Option<TcpStream>,
}

impl Session {
    fn end(self) {
        if let Some(stream) = &self.stream {
            let _ = stream.shutdown(Shutdown::Both);
        }
        if let Some(child) = &self.child {
            let _ = child.lock().unwrap_or_else(|e| e.into_inner()).kill();
        }
    }
}

#[derive(Default)]
pub struct DebugAdapters {
    sessions: Mutex<HashMap<u32, Session>>,
    next_id: AtomicU32,
}

impl DebugAdapters {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Session>> {
        self.sessions.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn end_where(&self, keep: impl Fn(&Session) -> bool) {
        let mut sessions = self.lock();
        let ids: Vec<u32> = sessions
            .iter()
            .filter(|(_, s)| !keep(s))
            .map(|(id, _)| *id)
            .collect();
        for id in ids {
            if let Some(session) = sessions.remove(&id) {
                session.end();
            }
        }
    }

    /// The window closed: its adapters end.
    pub fn window_destroyed(&self, label: &str) {
        self.end_where(|s| s.window != label);
    }
}

fn command(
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
        // No console window for the adapter.
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

fn spawn(mut cmd: Command, program: &str) -> Result<Child, String> {
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("cannot start the debug adapter {program}: {e}"))
}

/// Sends each line of `from` to the webview as a log line.
fn forward_lines(from: impl Read + Send + 'static, events: Channel<DapEvent>) {
    std::thread::spawn(move || {
        for line in BufReader::new(from).lines() {
            let Ok(text) = line else { break };
            if events.send(DapEvent::Log { text }).is_err() {
                break;
            }
        }
    });
}

fn connect(
    host: &str,
    port: u16,
    deadline: Instant,
    child: Option<&Arc<Mutex<Child>>>,
) -> Result<TcpStream, String> {
    let addresses: Vec<_> = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("cannot resolve {host}: {e}"))?
        .collect();
    loop {
        for address in &addresses {
            if let Ok(stream) = TcpStream::connect_timeout(address, Duration::from_millis(500)) {
                return Ok(stream);
            }
        }
        if let Some(child) = child {
            if let Ok(Some(status)) = child.lock().unwrap_or_else(|e| e.into_inner()).try_wait() {
                return Err(format!(
                    "the debug adapter exited ({status}) before it was listening on port {port}"
                ));
            }
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "cannot connect to the debug adapter at {host}:{port}"
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Waits for a started adapter to end after its output closed, killing it if it lingers.
fn exit_code(child: &Arc<Mutex<Child>>) -> Option<i32> {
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

/// Starts or connects to an adapter. Its messages and log lines come on `events`.
#[tauri::command]
pub async fn dap_start<R: Runtime>(
    window: WebviewWindow<R>,
    launch: AdapterLaunch,
    events: Channel<DapEvent>,
) -> Result<u32, String> {
    let label = window.label().to_owned();
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (reader, writer, child, stream): (Box<dyn Read + Send>, Box<dyn Write + Send>, _, _) =
            match launch {
                AdapterLaunch::Executable {
                    command: program,
                    args,
                    cwd,
                    env,
                } => {
                    let mut child = spawn(command(&program, &args, &cwd, &env), &program)?;
                    let stdout = child.stdout.take().ok_or("no adapter stdout")?;
                    let stdin = child.stdin.take().ok_or("no adapter stdin")?;
                    if let Some(stderr) = child.stderr.take() {
                        forward_lines(stderr, events.clone());
                    }
                    (
                        Box::new(stdout),
                        Box::new(stdin),
                        Some(Arc::new(Mutex::new(child))),
                        None,
                    )
                }
                AdapterLaunch::Server { host, port } => {
                    let stream =
                        connect(&host, port, Instant::now() + Duration::from_secs(5), None)?;
                    let read = stream.try_clone().map_err(|e| e.to_string())?;
                    let write = stream.try_clone().map_err(|e| e.to_string())?;
                    (Box::new(read), Box::new(write), None, Some(stream))
                }
                AdapterLaunch::ExecutableServer {
                    command: program,
                    args,
                    cwd,
                    env,
                } => {
                    let port = TcpListener::bind("127.0.0.1:0")
                        .and_then(|l| l.local_addr())
                        .map_err(|e| format!("no free port for the debug adapter: {e}"))?
                        .port();
                    let args: Vec<String> = args
                        .iter()
                        .map(|a| a.replace("{port}", &port.to_string()))
                        .collect();
                    let mut child = spawn(command(&program, &args, &cwd, &env), &program)?;
                    if let Some(stdout) = child.stdout.take() {
                        forward_lines(stdout, events.clone());
                    }
                    if let Some(stderr) = child.stderr.take() {
                        forward_lines(stderr, events.clone());
                    }
                    let child = Arc::new(Mutex::new(child));
                    let stream = match connect(
                        "127.0.0.1",
                        port,
                        Instant::now() + Duration::from_secs(10),
                        Some(&child),
                    ) {
                        Ok(stream) => stream,
                        Err(err) => {
                            let _ = child.lock().unwrap_or_else(|e| e.into_inner()).kill();
                            return Err(err);
                        }
                    };
                    let read = stream.try_clone().map_err(|e| e.to_string())?;
                    let write = stream.try_clone().map_err(|e| e.to_string())?;
                    (Box::new(read), Box::new(write), Some(child), Some(stream))
                }
            };

        let adapters = app.state::<DebugAdapters>();
        let id = adapters.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (input, queue) = mpsc::channel::<Vec<u8>>();
        let mut writer = writer;
        std::thread::spawn(move || {
            for bytes in queue {
                if writer
                    .write_all(&bytes)
                    .and_then(|_| writer.flush())
                    .is_err()
                {
                    break;
                }
            }
        });

        let waited = child.clone();
        let app_handle = app.clone();
        let mut reader = reader;
        std::thread::spawn(move || {
            let mut frames = FrameReader::default();
            let mut buffer = vec![0u8; 64 * 1024];
            loop {
                match reader.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(n) => {
                        for body in frames.push(&buffer[..n]) {
                            if events.send(DapEvent::Message { body }).is_err() {
                                break;
                            }
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
            let code = waited.as_ref().and_then(exit_code);
            if let Some(session) = app_handle.state::<DebugAdapters>().lock().remove(&id) {
                session.end();
            }
            let _ = events.send(DapEvent::Exit { code });
        });

        adapters.lock().insert(
            id,
            Session {
                window: label,
                input,
                child,
                stream,
            },
        );
        Ok(id)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Sends one protocol message (JSON text) to an adapter.
#[tauri::command]
pub fn dap_send(
    adapters: State<'_, DebugAdapters>,
    id: u32,
    message: String,
) -> Result<(), String> {
    let sessions = adapters.lock();
    let session = sessions
        .get(&id)
        .ok_or_else(|| format!("debug adapter {id} has ended"))?;
    session
        .input
        .send(frame(&message))
        .map_err(|_| format!("debug adapter {id} has ended"))
}

/// Ends an adapter: kills the program, or closes the connection.
#[tauri::command]
pub fn dap_stop(adapters: State<'_, DebugAdapters>, id: u32) {
    let session = adapters.lock().remove(&id);
    if let Some(session) = session {
        session.end();
    }
}

/// A reload starts over: the adapters this window's last load started end.
#[tauri::command]
pub fn dap_kill_window<R: Runtime>(window: WebviewWindow<R>, adapters: State<'_, DebugAdapters>) {
    adapters.window_destroyed(window.label());
}

/// An adapter found on this machine.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundAdapter {
    pub command: String,
    pub args: Vec<String>,
}

fn output_of(program: &str, args: &[&str]) -> Option<String> {
    let args: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
    let output = command(program, &args, &None, &HashMap::new())
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
}

fn found(path: PathBuf, args: &[&str]) -> FoundAdapter {
    FoundAdapter {
        command: path.to_string_lossy().into_owned(),
        args: args.iter().map(|a| (*a).to_owned()).collect(),
    }
}

/// Looks for a built-in adapter: `lldb-dap` (on the PATH, or Xcode's through
/// xcrun), `debugpy` (a Python that can import it) or `dlv`.
#[tauri::command]
pub async fn debug_find_adapter(name: String) -> Option<FoundAdapter> {
    tauri::async_runtime::spawn_blocking(move || match name.as_str() {
        "lldb-dap" => env::which("lldb-dap")
            .map(|p| found(p, &[]))
            .or_else(|| {
                cfg!(target_os = "macos")
                    .then(|| output_of("xcrun", &["--find", "lldb-dap"]))
                    .flatten()
                    .filter(|p| !p.is_empty())
                    .map(|p| found(PathBuf::from(p), &[]))
            })
            .or_else(|| env::which("lldb-vscode").map(|p| found(p, &[]))),
        "debugpy" => ["python3", "python"].iter().find_map(|python| {
            let path = env::which(python)?;
            output_of(&path.to_string_lossy(), &["-c", "import debugpy"])?;
            Some(found(path, &["-m", "debugpy.adapter"]))
        }),
        "dlv" => env::which("dlv").map(|p| found(p, &["dap", "--listen=127.0.0.1:{port}"])),
        _ => None,
    })
    .await
    .ok()
    .flatten()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_split_across_reads() {
        let message = frame(r#"{"seq":1,"type":"event","event":"initialized"}"#);
        let mut reader = FrameReader::default();
        let (a, b) = message.split_at(10);
        assert!(reader.push(a).is_empty());
        let (b1, b2) = b.split_at(b.len() - 3);
        assert!(reader.push(b1).is_empty());
        assert_eq!(
            reader.push(b2),
            vec![r#"{"seq":1,"type":"event","event":"initialized"}"#.to_owned()]
        );
    }

    #[test]
    fn several_frames_in_one_read() {
        let mut bytes = frame(r#"{"seq":1}"#);
        bytes.extend(frame("{\"seq\":2,\"text\":\"h\u{e9}llo\"}"));
        bytes.extend(b"Content-Length: 9\r\n");
        let mut reader = FrameReader::default();
        assert_eq!(
            reader.push(&bytes),
            vec![
                r#"{"seq":1}"#.to_owned(),
                "{\"seq\":2,\"text\":\"h\u{e9}llo\"}".to_owned()
            ]
        );
        assert_eq!(
            reader.push(b"\r\n{\"seq\":3}"),
            vec![r#"{"seq":3}"#.to_owned()]
        );
    }

    #[test]
    fn length_counts_bytes_and_other_headers_are_ignored() {
        let body = "{\"text\":\"\u{1f600}\"}";
        let mut bytes = format!(
            "Content-Type: application/vscode-jsonrpc\r\ncontent-length: {}\r\n\r\n",
            body.len()
        )
        .into_bytes();
        bytes.extend(body.as_bytes());
        assert_eq!(FrameReader::default().push(&bytes), vec![body.to_owned()]);
    }

    #[test]
    fn talks_to_an_adapter_over_stdio() {
        // `cat` echoes each frame back, as an adapter's reply would come.
        if cfg!(windows) {
            return;
        }
        let mut child = spawn(command("cat", &[], &None, &HashMap::new()), "cat").unwrap();
        let mut stdin = child.stdin.take().unwrap();
        let mut stdout = child.stdout.take().unwrap();
        stdin
            .write_all(&frame(
                r#"{"seq":1,"type":"request","command":"initialize"}"#,
            ))
            .unwrap();
        drop(stdin);
        let mut bytes = Vec::new();
        stdout.read_to_end(&mut bytes).unwrap();
        let _ = child.wait();
        assert_eq!(
            FrameReader::default().push(&bytes),
            vec![r#"{"seq":1,"type":"request","command":"initialize"}"#.to_owned()]
        );
    }
}
