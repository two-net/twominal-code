//! Extension hosts (SRS EXT-1, EXT-8): the transport between the webview and
//! the process that runs the programs of extensions. The process is the
//! Node.js that comes with the app, running `resources/host/main.mjs`. Like
//! `lane_tools`, this module moves the messages and knows nothing of what
//! they mean, only where each ends: it starts with its length, as a
//! little-endian `u32`.
//!
//! The process connects back on the loopback interface, twice: its main
//! thread ("main"), and a thread beside that ("watchdog"), which can still
//! speak when an extension keeps the first from it. Both have to say the
//! token of this start. What extensions print goes another way, so it cannot
//! disturb the messages.
//!
//! Each window has at most one. When the window goes, the connection closes,
//! and the process has a few seconds for its extensions to clean up.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tauri::{AppHandle, Manager, Runtime, State, WebviewWindow};

use super::child::{self, Ending, Signal};
use super::env;
use super::error::{Error, Result};
use super::paths::{spelled, AppPaths};

/// Where the process has to connect to: `<port>:<token>`. Other users of the
/// computer can read a program's arguments, but not its environment.
const ADDRESS_ENV: &str = "TWOMINAL_EXTENSION_HOST";
/// How long the process has to connect, and to say its token.
const CONNECT_LIMIT: Duration = Duration::from_secs(30);
const HELLO_LIMIT: Duration = Duration::from_secs(5);
/// How long it may stay without its window: its extensions have 5 s.
const ALONE_LIMIT: Duration = Duration::from_secs(8);
/// How often to look whether the window has left it. Its end is heard of at once.
const LOOK: Duration = Duration::from_secs(1);
/// The token, and a word.
const MAX_HELLO: usize = 160;

/// What the webview hears besides messages.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum HostEvent {
    /// A line that the process or an extension printed.
    Output { text: String, error: bool },
    /// The process ended. Comes last, once.
    Exit {
        code: Option<i32>,
        signal: Option<i32>,
    },
}

/// What one host says, and to whom.
struct Listeners {
    on_messages: Box<dyn Fn(Vec<u8>) + Send + Sync>,
    on_watchdog: Box<dyn Fn(Vec<u8>) + Send + Sync>,
}

struct Running {
    id: u32,
    input: Sender<Vec<u8>>,
    link: Arc<Link>,
    child: Arc<Mutex<Child>>,
}

#[derive(Default)]
pub struct ExtensionHosts {
    running: Mutex<HashMap<String, Running>>,
    next_id: AtomicU32,
}

impl ExtensionHosts {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, Running>> {
        self.running.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The window closed or was loaded again: its extensions clean up and end.
    pub fn window_destroyed(&self, label: &str) {
        if let Some(host) = self.lock().remove(label) {
            host.link.close();
        }
    }
}

/// The connections of one host. Closing it closes those that are still to come, too.
#[derive(Default)]
struct Link(Mutex<(bool, Vec<TcpStream>)>);

impl Link {
    fn lock(&self) -> MutexGuard<'_, (bool, Vec<TcpStream>)> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn add(&self, stream: &TcpStream) -> io::Result<()> {
        let mut link = self.lock();
        if link.0 {
            return Err(io::Error::other("the window is gone"));
        }
        link.1.push(stream.try_clone()?);
        Ok(())
    }

    fn close(&self) {
        let mut link = self.lock();
        link.0 = true;
        for stream in link.1.drain(..) {
            let _ = stream.shutdown(Shutdown::Both);
        }
    }

    fn is_closed(&self) -> bool {
        self.lock().0
    }
}

/// The length of the whole messages at the start of `bytes`.
fn whole(bytes: &[u8]) -> usize {
    let mut at = 0;
    while let Some(head) = bytes.get(at..at + 4) {
        let length = u32::from_le_bytes([head[0], head[1], head[2], head[3]]) as usize;
        let end = at + 4 + length;
        if end > bytes.len() {
            break;
        }
        at = end;
    }
    at
}

/// Passes messages on, as many at once as have come.
fn forward(mut stream: TcpStream, on_messages: impl Fn(Vec<u8>)) {
    let mut waiting: Vec<u8> = Vec::new();
    let mut chunk = vec![0; 256 * 1024];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                waiting.extend_from_slice(&chunk[..count]);
                let end = whole(&waiting);
                if end > 0 {
                    let rest = waiting.split_off(end);
                    on_messages(std::mem::replace(&mut waiting, rest));
                }
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => break,
        }
    }
}

/// Reads what a connection starts with: the token and which one it is. Byte by
/// byte, so that nothing of what follows is lost.
fn hello(stream: &mut TcpStream) -> io::Result<String> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(HELLO_LIMIT))?;
    let mut said = Vec::new();
    let mut byte = [0];
    while said.len() < MAX_HELLO {
        stream.read_exact(&mut byte)?;
        if byte[0] == b'\n' {
            stream.set_read_timeout(None)?;
            return Ok(String::from_utf8_lossy(&said).into_owned());
        }
        said.push(byte[0]);
    }
    Err(io::Error::new(
        io::ErrorKind::InvalidData,
        "it said no token",
    ))
}

/// Waits for the process to connect, and moves its messages. Nothing can
/// connect once both connections are there.
fn serve(
    listener: TcpListener,
    token: String,
    input: Receiver<Vec<u8>>,
    link: Arc<Link>,
    listeners: Listeners,
) -> io::Result<()> {
    listener.set_nonblocking(true)?;
    let Listeners {
        on_messages,
        on_watchdog,
    } = listeners;
    let mut main = Some((input, on_messages));
    let mut watchdog = Some(on_watchdog);
    let deadline = Instant::now() + CONNECT_LIMIT;
    while main.is_some() || watchdog.is_some() {
        if link.is_closed() {
            return Ok(());
        }
        let mut stream = match listener.accept() {
            Ok((stream, _)) => stream,
            Err(_) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(5));
                continue;
            }
            Err(e) => return Err(e),
        };
        let said = hello(&mut stream).unwrap_or_default();
        match said.strip_prefix(token.as_str()) {
            Some(" main") if main.is_some() => {
                link.add(&stream)?;
                stream.set_nodelay(true)?;
                let mut out = stream.try_clone()?;
                let Some((input, on_messages)) = main.take() else {
                    continue;
                };
                std::thread::spawn(move || {
                    for bytes in input {
                        if out.write_all(&bytes).is_err() {
                            break;
                        }
                    }
                });
                std::thread::spawn(move || forward(stream, on_messages));
            }
            Some(" watchdog") if watchdog.is_some() => {
                link.add(&stream)?;
                let Some(on_watchdog) = watchdog.take() else {
                    continue;
                };
                std::thread::spawn(move || forward(stream, on_watchdog));
            }
            _ => log::warn!("a program without the token wanted to be the extension host"),
        }
    }
    Ok(())
}

/// Waits for the process to end. One that its window has left is made to.
fn wait(child: &Arc<Mutex<Child>>, link: &Link) -> HostEvent {
    let ending = Ending::of(child);
    let mut left: Option<Instant> = None;
    let status = loop {
        if ending.within(LOOK) {
            break child.lock().unwrap_or_else(|e| e.into_inner()).wait().ok();
        }
        if link.is_closed() && left.get_or_insert_with(Instant::now).elapsed() > ALONE_LIMIT {
            child::signal_group(child, Signal::Kill);
            break child.lock().unwrap_or_else(|e| e.into_inner()).wait().ok();
        }
    };
    // What extensions started and forgot, such as language servers.
    child::signal_group(child, Signal::End);
    #[cfg(unix)]
    let signal = status.and_then(|s| std::os::unix::process::ExitStatusExt::signal(&s));
    #[cfg(not(unix))]
    let signal = None;
    HostEvent::Exit {
        code: status.and_then(|s| s.code()),
        signal,
    }
}

/// The Node.js and the program that come with the app.
fn programs<R: Runtime>(app: &AppHandle<R>) -> Result<(PathBuf, PathBuf)> {
    let resources = app
        .path()
        .resource_dir()
        .map(spelled)
        .map_err(|e| Error::new("ENOENT", e.to_string()))?
        .join("resources");
    let node = resources
        .join("node")
        .join(if cfg!(windows) { "node.exe" } else { "node" });
    let host = resources.join("host").join("main.mjs");
    for path in [&node, &host] {
        if !path.is_file() {
            return Err(Error::new(
                "ENOENT",
                format!("{} is missing from the app", path.display()),
            ));
        }
    }
    Ok((node, host))
}

/// Starts this window's extension host, in place of one it may have. `token`
/// is made up by the webview: at least 128 bits, as hexadecimal digits.
#[tauri::command]
pub async fn extension_host_start<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    token: String,
    events: Channel<HostEvent>,
    messages: Channel<InvokeResponseBody>,
    watchdog: Channel<InvokeResponseBody>,
) -> Result<u32> {
    if !(32..=128).contains(&token.len()) || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::new("EINVAL", "the token is not one"));
    }
    let label = window.label().to_owned();
    super::fs::blocking(move || {
        let hosts = app.state::<ExtensionHosts>();
        hosts.window_destroyed(&label);
        let (node, host) = programs(&app)?;
        let failed =
            |e: io::Error| Error::new("EIO", format!("cannot start the extension host: {e}"));
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(failed)?;
        let port = listener.local_addr().map_err(failed)?.port();
        // May take a moment the first time.
        env::login_env();
        let mut cmd = child::command(
            &node.to_string_lossy(),
            &[host.to_string_lossy().into_owned()],
            &app.state::<AppPaths>().home_dir,
            &HashMap::from([(ADDRESS_ENV.into(), format!("{port}:{token}"))]),
        );
        child::own_group(&mut cmd);
        let mut process = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(failed)?;
        let (stdout, stderr) = (process.stdout.take(), process.stderr.take());
        let child = Arc::new(Mutex::new(process));
        let link = Arc::new(Link::default());
        let (input, queue) = mpsc::channel();
        let id = hosts.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        hosts.lock().insert(
            label.clone(),
            Running {
                id,
                input,
                link: link.clone(),
                child: child.clone(),
            },
        );

        let listeners = Listeners {
            on_messages: Box::new(move |bytes| {
                let _ = messages.send(InvokeResponseBody::Raw(bytes));
            }),
            on_watchdog: Box::new(move |bytes| {
                let _ = watchdog.send(InvokeResponseBody::Raw(bytes));
            }),
        };
        let connected = link.clone();
        let waited = child.clone();
        std::thread::spawn(move || {
            if let Err(err) = serve(listener, token, queue, connected, listeners) {
                log::error!("the extension host did not connect: {err}");
                child::signal_group(&waited, Signal::Kill);
            }
        });
        let print = |error| {
            let events = events.clone();
            move |text| events.send(HostEvent::Output { text, error }).is_ok()
        };
        let streams = [
            stdout.map(|from| child::forward_lines(from, print(false))),
            stderr.map(|from| child::forward_lines(from, print(true))),
        ];
        std::thread::spawn(move || {
            let exit = wait(&child, &link);
            link.close();
            // The last lines often say why it ended. What it left running may
            // hold the streams open, so this does not wait for long.
            let deadline = Instant::now() + Duration::from_millis(500);
            while !streams.iter().flatten().all(|s| s.is_finished()) && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
            let hosts = app.state::<ExtensionHosts>();
            let mut running = hosts.lock();
            if running.get(&label).is_some_and(|host| host.id == id) {
                running.remove(&label);
            }
            drop(running);
            let _ = events.send(exit);
        });
        Ok(id)
    })
    .await
}

/// Sends whole messages to a host, which the header `x-extension-host` names. The body is
/// their bytes.
#[tauri::command]
pub fn extension_host_send<R: Runtime>(
    hosts: State<'_, ExtensionHosts>,
    window: WebviewWindow<R>,
    request: Request<'_>,
) -> Result<()> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(Error::new("EINVAL", "messages are bytes"));
    };
    let id = request
        .headers()
        .get("x-extension-host")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u32>().ok());
    let ended = || Error::new("ESRCH", "the extension host has ended");
    let running = hosts.lock();
    let host = running
        .get(window.label())
        .filter(|host| Some(host.id) == id)
        .ok_or_else(ended)?;
    host.input.send(bytes.clone()).map_err(|_| ended())
}

/// Ends this window's host. `now`: it is stuck, and gets no time to clean up.
#[tauri::command]
pub fn extension_host_stop<R: Runtime>(
    hosts: State<'_, ExtensionHosts>,
    window: WebviewWindow<R>,
    now: bool,
) {
    let child = now
        .then(|| hosts.lock().get(window.label()).map(|h| h.child.clone()))
        .flatten();
    hosts.window_destroyed(window.label());
    if let Some(child) = child {
        child::signal_group(&child, Signal::Kill);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";
    const WAIT: Duration = Duration::from_secs(10);

    fn message(text: &str) -> Vec<u8> {
        let mut bytes = (text.len() as u32).to_le_bytes().to_vec();
        bytes.extend_from_slice(text.as_bytes());
        bytes
    }

    #[test]
    fn only_whole_messages_count() {
        let mut bytes = message("one");
        bytes.extend(message(""));
        let two = bytes.len();
        bytes.extend(message("three"));
        assert_eq!(whole(&bytes), bytes.len());
        for cut in two..bytes.len() {
            assert_eq!(whole(&bytes[..cut]), two);
        }
        assert_eq!(whole(&[]), 0);
        assert_eq!(whole(&[1, 0]), 0);
    }

    #[test]
    fn a_host_with_the_token_is_heard_and_gets_what_was_sent_before() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let (input, queue) = channel();
        let (heard, hears) = channel();
        let (barked, barks) = channel();
        let link = Arc::new(Link::default());
        let shared = link.clone();
        let (heard, barked) = (Mutex::new(heard), Mutex::new(barked));
        let served = std::thread::spawn(move || {
            let listeners = Listeners {
                on_messages: Box::new(move |bytes| heard.lock().unwrap().send(bytes).unwrap()),
                on_watchdog: Box::new(move |bytes| barked.lock().unwrap().send(bytes).unwrap()),
            };
            serve(listener, TOKEN.into(), queue, shared, listeners)
        });
        input.send(message("early")).unwrap();

        let mut stranger = TcpStream::connect(address).unwrap();
        stranger
            .write_all(b"fedcba9876543210fedcba9876543210 main\n")
            .unwrap();
        let mut main = TcpStream::connect(address).unwrap();
        main.write_all(format!("{TOKEN} main\n").as_bytes())
            .unwrap();
        // In one go with its first words, and cut in two.
        let said = message("hello window");
        main.write_all(&said[..6]).unwrap();
        main.flush().unwrap();
        std::thread::sleep(Duration::from_millis(30));
        main.write_all(&said[6..]).unwrap();
        assert_eq!(hears.recv_timeout(WAIT).unwrap(), said);
        let mut early = vec![0; 9];
        main.read_exact(&mut early).unwrap();
        assert_eq!(early, message("early"));

        let mut watchdog = TcpStream::connect(address).unwrap();
        watchdog
            .write_all(format!("{TOKEN} watchdog\n").as_bytes())
            .unwrap();
        watchdog.write_all(&message("blocked")).unwrap();
        assert_eq!(barks.recv_timeout(WAIT).unwrap(), message("blocked"));
        served.join().unwrap().unwrap();
        // Nobody else can come.
        assert!(TcpStream::connect(address).is_err());

        link.close();
        assert_eq!(main.read(&mut [0; 1]).unwrap_or(0), 0);
        assert!(link.add(&main).is_err());
    }
}
