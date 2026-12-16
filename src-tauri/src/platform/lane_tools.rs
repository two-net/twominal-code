//! Lane tools (SRS HAR-8): the way from an agent to the tools this app has
//! for it. An agent starts its tool (MCP) servers itself, as programs it
//! speaks to over stdin and stdout, one JSON message per line. For this app's
//! own tools that program is the app's binary as a relay (`relay`): it
//! connects to the running app and passes the lines on. Like `agent_process`,
//! this module moves the lines and knows nothing of what they mean.
//!
//! The app listens on the loopback interface only. The first line has to be
//! the token of a session, which the webview made up and only that session's
//! agent gets, so no program can speak for a session that is not its own.
//! A token ends with its session, and with its window.

use std::collections::HashMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::process::ExitCode;
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};

use super::child;
use super::error::{Error, Result};
use super::paths::spelled;

/// Makes the binary a relay instead of the app.
pub const RELAY_ARG: &str = "--lane-tools";
/// Tells the relay where to go: `<port>:<token>`. Other users of the computer
/// can read a program's arguments, but not its environment.
const RELAY_ENV: &str = "TWOMINAL_LANE_TOOLS";
/// How long a program that connects has to say its token.
const HELLO_LIMIT: Duration = Duration::from_secs(10);
/// 128 bits, as hexadecimal digits.
const MIN_TOKEN: usize = 32;
const MAX_TOKEN: usize = 128;

/// What the webview hears. An agent may start its servers several times, so
/// a session can have several connections.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum LaneToolsEvent {
    Opened { connection: u32 },
    Message { connection: u32, body: String },
    Closed { connection: u32 },
}

type OnEvent = Arc<dyn Fn(LaneToolsEvent) + Send + Sync>;

struct Session {
    window: String,
    on_event: OnEvent,
}

struct Connection {
    token: String,
    input: Sender<Vec<u8>>,
    stream: TcpStream,
}

#[derive(Default)]
struct Open {
    port: Option<u16>,
    sessions: HashMap<String, Session>,
    connections: HashMap<u32, Connection>,
    last_id: u32,
}

#[derive(Default, Clone)]
pub struct LaneTools(Arc<Mutex<Open>>);

impl LaneTools {
    fn lock(&self) -> MutexGuard<'_, Open> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Lets the agent of a session connect with this token. Returns the port.
    fn open(&self, token: String, window: String, on_event: OnEvent) -> Result<u16> {
        if !(MIN_TOKEN..=MAX_TOKEN).contains(&token.len())
            || !token.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(Error::new("EINVAL", "the token is not one"));
        }
        let mut open = self.lock();
        let port = match open.port {
            Some(port) => port,
            None => {
                let port = self.listen()?;
                open.port = Some(port);
                port
            }
        };
        open.sessions.insert(token, Session { window, on_event });
        Ok(port)
    }

    fn listen(&self) -> Result<u16> {
        let failed = |e: io::Error| Error::new("EIO", format!("cannot listen for agents: {e}"));
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(failed)?;
        let port = listener.local_addr().map_err(failed)?.port();
        let tools = self.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else {
                    // Out of files, perhaps: it may pass.
                    std::thread::sleep(Duration::from_millis(100));
                    continue;
                };
                let tools = tools.clone();
                std::thread::spawn(move || {
                    if let Err(err) = tools.serve(stream) {
                        log::warn!("a program that wanted to use lane tools was sent away: {err}");
                    }
                });
            }
        });
        Ok(port)
    }

    /// Talks to one relay until either side ends it.
    fn serve(&self, stream: TcpStream) -> io::Result<()> {
        stream.set_read_timeout(Some(HELLO_LIMIT))?;
        let mut reader = BufReader::new(stream.try_clone()?);
        let mut hello = Vec::new();
        (&mut reader)
            .take(MAX_TOKEN as u64 + 2)
            .read_until(b'\n', &mut hello)?;
        stream.set_read_timeout(None)?;
        let token = String::from_utf8_lossy(&hello).trim_end().to_owned();
        let mut out = stream.try_clone()?;

        let (input, queue) = mpsc::channel::<Vec<u8>>();
        let (id, on_event) = {
            // Under one lock, so that a session that ends now takes this along.
            let mut open = self.lock();
            let Some(on_event) = open.sessions.get(&token).map(|s| s.on_event.clone()) else {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "it has no token of an open session",
                ));
            };
            open.last_id += 1;
            let id = open.last_id;
            open.connections.insert(
                id,
                Connection {
                    token,
                    input,
                    stream,
                },
            );
            (id, on_event)
        };
        on_event(LaneToolsEvent::Opened { connection: id });
        std::thread::spawn(move || {
            for bytes in queue {
                if out.write_all(&bytes).is_err() {
                    break;
                }
            }
        });
        let message = on_event.clone();
        let _ = child::forward_lines(reader, move |body| {
            if !body.trim().is_empty() {
                message(LaneToolsEvent::Message {
                    connection: id,
                    body,
                });
            }
            true
        })
        .join();
        if let Some(connection) = self.lock().connections.remove(&id) {
            let _ = connection.stream.shutdown(Shutdown::Both);
        }
        on_event(LaneToolsEvent::Closed { connection: id });
        Ok(())
    }

    fn send(&self, id: u32, message: String) -> Result<()> {
        let ended = || Error::new("ESRCH", "the agent has closed its tools");
        let mut line = message.into_bytes();
        line.push(b'\n');
        let open = self.lock();
        let connection = open.connections.get(&id).ok_or_else(ended)?;
        connection.input.send(line).map_err(|_| ended())
    }

    fn close_where(&self, which: impl Fn(&str, &Session) -> bool) {
        let mut open = self.lock();
        let Open {
            sessions,
            connections,
            ..
        } = &mut *open;
        sessions.retain(|token, session| !which(token, session));
        // `serve` takes it out of the list once it sees the end.
        for connection in connections.values() {
            if !sessions.contains_key(&connection.token) {
                let _ = connection.stream.shutdown(Shutdown::Both);
            }
        }
    }

    /// The window closed or was loaded again: its sessions have ended.
    pub fn window_destroyed(&self, label: &str) {
        self.close_where(|_, session| session.window == label);
    }
}

/// How an agent starts the relay of its session.
#[derive(Debug, Serialize)]
pub struct RelayLaunch {
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,
}

/// Lets a session's agent connect; what it sends comes on `events`.
#[tauri::command]
pub async fn lane_tools_open<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    token: String,
    events: Channel<LaneToolsEvent>,
) -> Result<RelayLaunch> {
    // Of an AppImage this is the image: what is in it has no libraries outside of it.
    let binary = tauri::process::current_binary(&app.env())
        .map(spelled)
        .map_err(|e| Error::new("EIO", format!("cannot find this program: {e}")))?;
    let on_event: OnEvent = Arc::new(move |event| {
        let _ = events.send(event);
    });
    let port = app
        .state::<LaneTools>()
        .open(token.clone(), window.label().to_owned(), on_event)?;
    Ok(RelayLaunch {
        command: binary.to_string_lossy().into_owned(),
        args: vec![RELAY_ARG.into()],
        env: HashMap::from([(RELAY_ENV.into(), format!("{port}:{token}"))]),
    })
}

/// Sends one message to an agent: JSON text without line breaks.
#[tauri::command]
pub fn lane_tools_send(
    tools: State<'_, LaneTools>,
    connection: u32,
    message: String,
) -> Result<()> {
    tools.send(connection, message)
}

/// The session has ended: its token is worth nothing any more.
#[tauri::command]
pub fn lane_tools_close(tools: State<'_, LaneTools>, token: String) {
    tools.close_where(|open, _| open == token);
}

// ---- The relay: a process of its own, started by an agent ----

/// Passes lines between the agent that started this process and the app, until
/// either of them ends it.
pub fn relay() -> ExitCode {
    let target = std::env::var(RELAY_ENV).unwrap_or_default();
    let Some((port, token)) = target
        .split_once(':')
        .and_then(|(port, token)| Some((port.parse::<u16>().ok()?, token)))
    else {
        eprintln!("This starts the tools that Twominal Code gives to its agents. It is not for use by hand.");
        return ExitCode::FAILURE;
    };
    let passed = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
        .and_then(|stream| pass(stream, token, io::stdin(), io::stdout()));
    match passed {
        // Whatever still reads stdin ends with the process.
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("Cannot reach Twominal Code: {err}");
            ExitCode::FAILURE
        }
    }
}

fn pass(
    mut stream: TcpStream,
    token: &str,
    mut input: impl Read + Send + 'static,
    mut output: impl Write,
) -> io::Result<()> {
    stream.write_all(format!("{token}\n").as_bytes())?;
    let mut to_app = stream.try_clone()?;
    std::thread::spawn(move || {
        let _ = io::copy(&mut input, &mut to_app);
        // The app closes its side then, which ends the loop below.
        let _ = to_app.shutdown(Shutdown::Write);
    });
    let mut buffer = [0; 16 * 1024];
    loop {
        match stream.read(&mut buffer) {
            // This side, too, while stdin still has it. Windows does not wake
            // the app's read for its own end, only for this one.
            Ok(0) => return stream.shutdown(Shutdown::Write).or(Ok(())),
            Ok(count) => {
                output.write_all(&buffer[..count])?;
                output.flush()?;
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::Receiver;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";
    const OTHER: &str = "fedcba9876543210fedcba9876543210";
    const WAIT: Duration = Duration::from_secs(10);

    fn open(tools: &LaneTools, token: &str, window: &str) -> (u16, Receiver<LaneToolsEvent>) {
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let on_event: OnEvent = Arc::new(move |event| {
            let _ = tx.lock().unwrap().send(event);
        });
        (
            tools.open(token.into(), window.into(), on_event).unwrap(),
            rx,
        )
    }

    /// Reads what is sent to it until the sender goes away.
    struct Pipe(Receiver<Vec<u8>>);
    impl Read for Pipe {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            let Ok(bytes) = self.0.recv() else {
                return Ok(0);
            };
            buffer[..bytes.len()].copy_from_slice(&bytes);
            Ok(bytes.len())
        }
    }
    struct Sink(Sender<Vec<u8>>);
    impl Write for Sink {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            let _ = self.0.send(bytes.to_vec());
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    /// A relay: what it reads, what it writes, and how it ended.
    type Relay = (Sender<Vec<u8>>, Receiver<Vec<u8>>, Receiver<io::Result<()>>);
    fn start_relay(port: u16, token: &'static str) -> Relay {
        let (input, stdin) = mpsc::channel();
        let (stdout, output) = mpsc::channel();
        let (done, ended) = mpsc::channel();
        std::thread::spawn(move || {
            let stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            let _ = done.send(pass(stream, token, Pipe(stdin), Sink(stdout)));
        });
        (input, output, ended)
    }

    fn opened(events: &Receiver<LaneToolsEvent>) -> u32 {
        match events.recv_timeout(WAIT).unwrap() {
            LaneToolsEvent::Opened { connection } => connection,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn lines_go_both_ways_until_the_agent_ends() {
        let tools = LaneTools::default();
        let (port, events) = open(&tools, TOKEN, "w1");
        let (input, output, ended) = start_relay(port, TOKEN);
        let connection = opened(&events);
        input.send(b"{\"id\":1}\n\n{\"id\"".to_vec()).unwrap();
        input.send(b":2}\n".to_vec()).unwrap();
        for body in [r#"{"id":1}"#, r#"{"id":2}"#] {
            assert_eq!(
                events.recv_timeout(WAIT).unwrap(),
                LaneToolsEvent::Message {
                    connection,
                    body: body.into()
                }
            );
        }
        tools.send(connection, "{\"result\":1}".into()).unwrap();
        assert_eq!(output.recv_timeout(WAIT).unwrap(), b"{\"result\":1}\n");
        drop(input);
        assert_eq!(
            events.recv_timeout(WAIT).unwrap(),
            LaneToolsEvent::Closed { connection }
        );
        assert!(ended.recv_timeout(WAIT).unwrap().is_ok());
        assert_eq!(
            tools.send(connection, "{}".into()).unwrap_err().code,
            "ESRCH"
        );
    }

    #[test]
    fn nobody_gets_in_without_the_token_of_an_open_session() {
        let tools = LaneTools::default();
        let (port, events) = open(&tools, TOKEN, "w1");
        for token in ["", "0123", OTHER] {
            let (_input, _, ended) = start_relay(port, token);
            // The other side may be gone before the rest is written.
            let _ = ended.recv_timeout(WAIT).unwrap();
        }
        assert!(events.try_recv().is_err());
        // Nor with one that is easily guessed.
        let nothing: OnEvent = Arc::new(|_| {});
        for token in ["", "0123", "not a token at all, but long enough"] {
            let error = tools
                .open(token.into(), "w1".into(), nothing.clone())
                .unwrap_err();
            assert_eq!(error.code, "EINVAL");
        }
    }

    #[test]
    fn a_session_hears_only_its_own_agent() {
        let tools = LaneTools::default();
        let (port, one) = open(&tools, TOKEN, "w1");
        let (same, two) = open(&tools, OTHER, "w1");
        assert_eq!(port, same);
        let (input, _, _) = start_relay(port, OTHER);
        let connection = opened(&two);
        input.send(b"hello\n".to_vec()).unwrap();
        assert_eq!(
            two.recv_timeout(WAIT).unwrap(),
            LaneToolsEvent::Message {
                connection,
                body: "hello".into()
            }
        );
        assert!(one.try_recv().is_err());
    }

    #[test]
    fn a_window_that_closes_ends_its_relays_and_tokens_only() {
        let tools = LaneTools::default();
        let (port, one) = open(&tools, TOKEN, "w1");
        let (_, two) = open(&tools, OTHER, "w2");
        let (_in1, _, ended1) = start_relay(port, TOKEN);
        let (_in2, _, ended2) = start_relay(port, OTHER);
        let connection = opened(&one);
        opened(&two);
        tools.window_destroyed("w1");
        assert_eq!(
            one.recv_timeout(WAIT).unwrap(),
            LaneToolsEvent::Closed { connection }
        );
        ended1.recv_timeout(WAIT).unwrap().unwrap();
        assert!(ended2.try_recv().is_err());
        assert!(two.try_recv().is_err());
        let (_input, _, ended) = start_relay(port, TOKEN);
        let _ = ended.recv_timeout(WAIT).unwrap();
        assert!(one.try_recv().is_err());
    }
}
