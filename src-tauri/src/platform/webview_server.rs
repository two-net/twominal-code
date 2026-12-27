//! Serves the pages that extensions draw (webviews, SRS EXT-9).
//!
//! A page of an extension must not be able to do what the app's own page
//! can. So it is in a frame with another origin, `http://127.0.0.1:<port>`,
//! and Tauri refuses commands from there. It is not a scheme of our own:
//! Tauri takes those for the app's.
//!
//! Each extension has a port, and so an origin, of its own: what one keeps
//! in the browser's storage is closed to the others. The port stays the same
//! if it can, as that storage goes by it.
//!
//! Every page has a token that the window made up, and it is the first part
//! of all its addresses. Only the page itself and the files in its folders
//! are served under it, and other programs on this computer do not know it.
//!
//! The window's own videos come from here, too, as they are read in parts:
//! each is a page without a text that has one file instead of folders.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use percent_encoding::percent_decode_str;
use serde::Deserialize;
use tauri::{Runtime, State, WebviewWindow};

use super::error::{Error, Result};
use super::fs::atomic_write;

/// 128 bits, as hexadecimal digits.
const MIN_TOKEN: usize = 32;
const MAX_TOKEN: usize = 128;
const MAX_HEAD: usize = 64 * 1024;
/// How long a connection stays open for another request.
const IDLE: Duration = Duration::from_secs(60);

/// A page, as the window says it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    /// Whose it is, as `publisher.name`.
    extension: String,
    html: String,
    /// A `Content-Security-Policy` that holds whatever the page says itself.
    policy: Option<String>,
    /// The folders whose files it can load, or single files.
    roots: Vec<PathBuf>,
}

struct OpenPage {
    window: String,
    page: Arc<Page>,
}

#[derive(Default)]
struct Open {
    /// Those that are listening, by extension.
    ports: HashMap<String, u16>,
    /// By token.
    pages: HashMap<String, OpenPage>,
}

#[derive(Clone)]
pub struct WebviewServer {
    open: Arc<Mutex<Open>>,
    /// Has the port that each extension had last.
    known: Arc<PathBuf>,
}

impl WebviewServer {
    pub fn new(known: PathBuf) -> Self {
        Self {
            open: Arc::default(),
            known: Arc::new(known),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Open> {
        self.open.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The port where an extension's pages are. It is opened if it is not yet.
    fn port(&self, extension: &str) -> Result<u16> {
        let extension = extension.to_lowercase();
        let mut open = self.lock();
        if let Some(port) = open.ports.get(&extension) {
            return Ok(*port);
        }
        let mut known: HashMap<String, u16> = std::fs::read(&*self.known)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let before = known.get(&extension).copied();
        let listener = before
            .and_then(|port| TcpListener::bind((Ipv4Addr::LOCALHOST, port)).ok())
            .map_or_else(|| TcpListener::bind((Ipv4Addr::LOCALHOST, 0)), Ok)
            .map_err(failed)?;
        let port = listener.local_addr().map_err(failed)?.port();
        if before != Some(port) {
            known.retain(|_, other| *other != port);
            known.insert(extension.clone(), port);
            // Without it, the pages only lose what they stored.
            let saved = serde_json::to_vec_pretty(&known)
                .map_err(|e| Error::new("EIO", e.to_string()))
                .and_then(|bytes| atomic_write(&self.known, &bytes));
            if let Err(err) = saved {
                log::warn!("cannot keep the ports of webviews: {err}");
            }
        }
        open.ports.insert(extension.clone(), port);
        drop(open);
        self.listen(listener, extension, port);
        Ok(port)
    }

    fn listen(&self, listener: TcpListener, extension: String, port: u16) {
        let server = self.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else {
                    // Out of files, perhaps: it may pass.
                    std::thread::sleep(Duration::from_millis(100));
                    continue;
                };
                let (server, extension) = (server.clone(), extension.clone());
                std::thread::spawn(move || {
                    // The browser hangs up whenever it likes.
                    let _ = server.serve(stream, &extension, port);
                });
            }
        });
    }

    fn set(&self, token: String, window: String, page: Page) -> Result<()> {
        if !(MIN_TOKEN..=MAX_TOKEN).contains(&token.len())
            || !token.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(Error::new("EINVAL", "the token is not one"));
        }
        let mut open = self.lock();
        // A window cannot take over the page of another one.
        if open.pages.get(&token).is_some_and(|p| p.window != window) {
            return Err(Error::new("EINVAL", "the token is in use"));
        }
        let page = Arc::new(page);
        open.pages.insert(token, OpenPage { window, page });
        Ok(())
    }

    fn remove(&self, token: &str, window: &str) {
        let mut open = self.lock();
        if open.pages.get(token).is_some_and(|p| p.window == window) {
            open.pages.remove(token);
        }
    }

    pub fn window_destroyed(&self, window: &str) {
        self.lock().pages.retain(|_, page| page.window != window);
    }

    /// Answers what one connection asks, one after another.
    fn serve(&self, mut stream: TcpStream, extension: &str, port: u16) -> io::Result<()> {
        stream.set_read_timeout(Some(IDLE))?;
        stream.set_nodelay(true)?;
        let mut unread = Vec::new();
        while let Some(request) = read_request(&mut stream, &mut unread)? {
            let answer = self.answer(&request, extension, port);
            answer.send(&mut stream, request.head_only)?;
            if request.close {
                break;
            }
        }
        Ok(())
    }

    fn answer(&self, request: &Request, extension: &str, port: u16) -> Answer {
        // Another name for this address is somebody else's trick.
        if request.host.as_deref() != Some(&format!("127.0.0.1:{port}")) {
            return Answer::empty(403);
        }
        let Some((token, rest)) = request
            .path
            .strip_prefix('/')
            .and_then(|path| path.split_once('/'))
        else {
            return Answer::empty(404);
        };
        let Some(page) = self.lock().pages.get(token).map(|p| p.page.clone()) else {
            return Answer::empty(404);
        };
        if !page.extension.eq_ignore_ascii_case(extension) {
            return Answer::empty(404);
        }
        if rest == "page" {
            return Answer::page(&page);
        }
        rest.strip_prefix("file/")
            .and_then(|path| percent_decode_str(path).decode_utf8().ok())
            .and_then(|path| allowed(&file_path(&path), &page.roots))
            .and_then(|path| Answer::file(&path, request.range).ok())
            .unwrap_or_else(|| Answer::empty(404))
    }
}

fn failed(e: io::Error) -> Error {
    Error::new("EIO", format!("cannot listen for webviews: {e}"))
}

/// `users/me/a.png` under `file/` is `/users/me/a.png`, and `c:/a.png` is itself.
fn file_path(path: &str) -> PathBuf {
    if cfg!(windows) && path.as_bytes().get(1) == Some(&b':') {
        return PathBuf::from(path);
    }
    PathBuf::from(format!("/{path}"))
}

/// The real place of a file, if it is in one of the folders. Links count as what they lead to.
fn allowed(path: &Path, roots: &[PathBuf]) -> Option<PathBuf> {
    let real = std::fs::canonicalize(path).ok()?;
    roots
        .iter()
        .filter_map(|root| std::fs::canonicalize(root).ok())
        .any(|root| real.starts_with(root))
        .then_some(real)
}

struct Request {
    head_only: bool,
    path: String,
    host: Option<String>,
    /// The first byte, and the last one if it says so; or only how many from the end.
    range: Option<(Option<u64>, Option<u64>)>,
    close: bool,
}

/// Reads the next request. None when there is no other. `unread` has what came after the last one.
fn read_request(stream: &mut TcpStream, unread: &mut Vec<u8>) -> io::Result<Option<Request>> {
    let wrong = || io::Error::new(io::ErrorKind::InvalidData, "this is no request");
    loop {
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut head = httparse::Request::new(&mut headers);
        let parsed = head.parse(unread).map_err(|_| wrong())?;
        if let httparse::Status::Complete(length) = parsed {
            let header = |name: &str| {
                head.headers
                    .iter()
                    .find(|h| h.name.eq_ignore_ascii_case(name))
                    .and_then(|h| std::str::from_utf8(h.value).ok())
            };
            let method = head.method.unwrap_or_default();
            // Nothing here takes a body, so what follows one would be misread.
            if !matches!(method, "GET" | "HEAD") || header("content-length").is_some() {
                return Err(wrong());
            }
            let address = head.path.unwrap_or_default();
            let request = Request {
                head_only: method == "HEAD",
                path: address.split(['?', '#']).next().unwrap_or("").to_owned(),
                host: header("host").map(str::to_owned),
                range: header("range").and_then(parse_range),
                close: header("connection").is_some_and(|c| c.eq_ignore_ascii_case("close")),
            };
            unread.drain(..length);
            return Ok(Some(request));
        }
        if unread.len() > MAX_HEAD {
            return Err(wrong());
        }
        let mut buffer = [0; 8 * 1024];
        match stream.read(&mut buffer)? {
            0 => return Ok(None),
            read => unread.extend_from_slice(&buffer[..read]),
        }
    }
}

/// `bytes=5-9`, `bytes=5-` or `bytes=-5`. Several parts at once count as no range, which is allowed.
fn parse_range(value: &str) -> Option<(Option<u64>, Option<u64>)> {
    let (first, last) = value.strip_prefix("bytes=")?.split_once('-')?;
    let number = |text: &str| match text.trim() {
        "" => Some(None),
        digits => digits.parse().ok().map(Some),
    };
    match (number(first)?, number(last)?) {
        (None, None) => None,
        range => Some(range),
    }
}

enum Body {
    Text(Arc<Page>),
    Part { file: File, length: u64 },
    None,
}

struct Answer {
    status: u16,
    headers: Vec<(&'static str, String)>,
    body: Body,
}

impl Answer {
    fn empty(status: u16) -> Self {
        Self {
            status,
            headers: Vec::new(),
            body: Body::None,
        }
    }

    fn page(page: &Arc<Page>) -> Self {
        let mut headers = vec![("Content-Type", "text/html; charset=utf-8".to_owned())];
        // A line break would end the header.
        if let Some(policy) = &page.policy {
            let policy = policy.replace(['\r', '\n'], " ");
            headers.push(("Content-Security-Policy", policy));
        }
        Self {
            status: 200,
            headers,
            body: Body::Text(page.clone()),
        }
    }

    fn file(path: &Path, range: Option<(Option<u64>, Option<u64>)>) -> io::Result<Self> {
        let mut file = File::open(path)?;
        let about = file.metadata()?;
        if !about.is_file() {
            return Ok(Self::empty(404));
        }
        let size = about.len();
        let mut headers = vec![
            ("Content-Type", content_type(path).to_owned()),
            ("Accept-Ranges", "bytes".to_owned()),
        ];
        let Some(range) = range else {
            let body = Body::Part { file, length: size };
            return Ok(Self {
                status: 200,
                headers,
                body,
            });
        };
        let (first, last) = match range {
            (Some(first), last) => (first, last.unwrap_or(u64::MAX).min(size.saturating_sub(1))),
            (None, from_end) => (
                size.saturating_sub(from_end.unwrap_or(0)),
                size.saturating_sub(1),
            ),
        };
        if first > last || first >= size {
            headers.push(("Content-Range", format!("bytes */{size}")));
            return Ok(Self {
                status: 416,
                headers,
                body: Body::None,
            });
        }
        file.seek(SeekFrom::Start(first))?;
        headers.push(("Content-Range", format!("bytes {first}-{last}/{size}")));
        Ok(Self {
            status: 206,
            headers,
            body: Body::Part {
                file,
                length: last - first + 1,
            },
        })
    }

    fn send(self, stream: &mut TcpStream, head_only: bool) -> io::Result<()> {
        let reason = match self.status {
            200 => "OK",
            206 => "Partial Content",
            403 => "Forbidden",
            416 => "Range Not Satisfiable",
            _ => "Not Found",
        };
        let length = match &self.body {
            Body::Text(page) => page.html.len() as u64,
            Body::Part { length, .. } => *length,
            Body::None => 0,
        };
        let mut head = format!(
            "HTTP/1.1 {} {reason}\r\nContent-Length: {length}\r\n\
             Cache-Control: no-cache\r\nAccess-Control-Allow-Origin: *\r\n\
             X-Content-Type-Options: nosniff\r\n\
             Referrer-Policy: strict-origin-when-cross-origin\r\n",
            self.status
        );
        for (name, value) in &self.headers {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
        head.push_str("\r\n");
        stream.write_all(head.as_bytes())?;
        if head_only {
            return Ok(());
        }
        match self.body {
            Body::Text(page) => stream.write_all(page.html.as_bytes())?,
            Body::Part { file, length } => {
                // One that has become shorter would leave the rest of the answer open.
                if io::copy(&mut file.take(length), stream)? < length {
                    return Err(io::ErrorKind::UnexpectedEof.into());
                }
            }
            Body::None => {}
        }
        Ok(())
    }
}

/// What a browser needs to know of a file. Scripts and styles do not work without.
fn content_type(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    match extension.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "txt" | "md" | "log" | "csv" | "yaml" | "yml" | "toml" | "ts" => {
            "text/plain; charset=utf-8"
        }
        "xml" | "xsl" => "text/xml; charset=utf-8",
        "xhtml" => "application/xhtml+xml; charset=utf-8",
        "vtt" => "text/vtt; charset=utf-8",
        "wasm" => "application/wasm",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "apng" => "image/apng",
        "jpg" | "jpeg" | "jfif" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "tif" | "tiff" => "image/tiff",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "eot" => "application/vnd.ms-fontobject",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "mov" => "video/quicktime",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "gz" => "application/gzip",
        _ => "application/octet-stream",
    }
}

/// The port of an extension's pages.
#[tauri::command]
pub async fn webview_port(extension: String, server: State<'_, WebviewServer>) -> Result<u16> {
    server.port(&extension)
}

/// Serves a page under its token, or from now on another one.
#[tauri::command]
pub async fn webview_set<R: Runtime>(
    window: WebviewWindow<R>,
    token: String,
    page: Page,
    server: State<'_, WebviewServer>,
) -> Result<()> {
    server.set(token, window.label().to_owned(), page)
}

#[tauri::command]
pub async fn webview_remove<R: Runtime>(
    window: WebviewWindow<R>,
    token: String,
    server: State<'_, WebviewServer>,
) -> Result<()> {
    server.remove(&token, window.label());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    struct Served {
        server: WebviewServer,
        port: u16,
        dir: tempfile::TempDir,
    }

    /// A page of `pub.one` that can load what is in `site`.
    fn served() -> Served {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("site/a b")).unwrap();
        std::fs::write(dir.path().join("site/a b/ü.js"), "0123456789").unwrap();
        std::fs::write(dir.path().join("secret.txt"), "secret").unwrap();
        let server = WebviewServer::new(dir.path().join("ports.json"));
        let port = server.port("pub.one").unwrap();
        let page = page(&dir.path().join("site"));
        server.set(TOKEN.into(), "main".into(), page).unwrap();
        Served { server, port, dir }
    }

    fn page(root: &Path) -> Page {
        Page {
            extension: "Pub.One".into(),
            html: "<p>hi</p>".into(),
            policy: Some("script-src 'none'".into()),
            roots: vec![root.to_path_buf()],
        }
    }

    /// Sends this and gives all that comes back.
    fn send(port: u16, text: &str) -> String {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        stream.write_all(text.as_bytes()).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        answer
    }

    fn get(port: u16, path: &str, more: &str) -> String {
        send(
            port,
            &format!(
                "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n{more}\r\n"
            ),
        )
    }

    /// The address of a file, as the window writes it.
    fn address(path: &Path) -> String {
        let path = path.to_string_lossy().replace('\\', "/");
        let encoded =
            percent_encoding::utf8_percent_encode(&path, percent_encoding::NON_ALPHANUMERIC)
                .to_string()
                .replace("%2F", "/");
        format!("/{TOKEN}/file/{}", encoded.trim_start_matches('/'))
    }

    #[test]
    fn serves_the_page_and_the_files_in_its_folders() {
        let Served { port, dir, .. } = served();
        let page = get(port, &format!("/{TOKEN}/page?2"), "");
        assert!(page.starts_with("HTTP/1.1 200 OK\r\n"), "{page}");
        assert!(page.contains("Content-Type: text/html"));
        assert!(page.contains("Content-Security-Policy: script-src 'none'\r\n"));
        assert!(page.ends_with("\r\n\r\n<p>hi</p>"));
        let file = get(port, &address(&dir.path().join("site/a b/ü.js")), "");
        assert!(file.contains("Content-Type: text/javascript"), "{file}");
        assert!(file.ends_with("\r\n\r\n0123456789"));
    }

    #[test]
    fn serves_nothing_else() {
        let Served { server, port, dir } = served();
        let refused = |answer: String| {
            assert!(answer.starts_with("HTTP/1.1 404"), "{answer}");
            assert!(!answer.contains("secret"));
        };
        refused(get(port, &address(&dir.path().join("secret.txt")), ""));
        refused(get(
            port,
            &format!("{}/../secret.txt", address(&dir.path().join("site"))),
            "",
        ));
        refused(get(port, &address(&dir.path().join("site")), ""));
        refused(get(port, "/", ""));
        refused(get(port, &format!("/{}/page", "f".repeat(32)), ""));
        #[cfg(unix)]
        {
            let link = dir.path().join("site/link.txt");
            std::os::unix::fs::symlink(dir.path().join("secret.txt"), &link).unwrap();
            refused(get(port, &address(&link), ""));
        }
        // Another extension's port does not have it, and another name is not this computer.
        refused(get(
            server.port("pub.two").unwrap(),
            &format!("/{TOKEN}/page"),
            "",
        ));
        let named = format!(
            "GET /{TOKEN}/page HTTP/1.1\r\nHost: evil.example:{port}\r\nConnection: close\r\n\r\n"
        );
        assert!(send(port, &named).starts_with("HTTP/1.1 403"));
        assert_eq!(
            send(port, "POST / HTTP/1.1\r\nContent-Length: 1\r\n\r\nx"),
            ""
        );
        server.remove(TOKEN, "other");
        assert!(get(port, &format!("/{TOKEN}/page"), "").contains("200 OK"));
        server.window_destroyed("main");
        refused(get(port, &format!("/{TOKEN}/page"), ""));
    }

    // A video has only itself (WB-18).
    #[test]
    fn a_page_can_be_given_a_single_file() {
        let Served { server, port, dir } = served();
        let clip = dir.path().join("site/clip.mp4");
        std::fs::write(&clip, "0123456789").unwrap();
        std::fs::write(dir.path().join("site/clip.mp4.txt"), "secret").unwrap();
        server
            .set(TOKEN.into(), "main".into(), page(&clip))
            .unwrap();
        let part = get(
            port,
            &format!("{}?1-10", address(&clip)),
            "Range: bytes=0-1\r\n",
        );
        assert!(part.starts_with("HTTP/1.1 206"), "{part}");
        assert!(part.contains("Content-Type: video/mp4\r\n"));
        assert!(part.contains("Access-Control-Allow-Origin: *\r\n"));
        assert!(part.ends_with("Content-Range: bytes 0-1/10\r\n\r\n01"));
        for other in ["site/clip.mp4.txt", "site/a b/ü.js", "site", "secret.txt"] {
            let answer = get(port, &address(&dir.path().join(other)), "");
            assert!(answer.starts_with("HTTP/1.1 404"), "{other}: {answer}");
        }
    }

    #[test]
    fn serves_parts_of_files_one_after_another() {
        let Served { port, dir, .. } = served();
        let path = address(&dir.path().join("site/a b/ü.js"));
        let part = |range: &str| get(port, &path, &format!("Range: {range}\r\n"));
        assert!(part("bytes=2-4").ends_with("Content-Range: bytes 2-4/10\r\n\r\n234"));
        assert!(part("bytes=7-").ends_with("\r\n\r\n789"));
        assert!(part("bytes=-2").ends_with("\r\n\r\n89"));
        assert!(part("bytes=10-").starts_with("HTTP/1.1 416"));
        assert!(part("bytes=1-2,4-5").starts_with("HTTP/1.1 200"));
        // Two requests in one go, the first only for the head.
        let host = format!("Host: 127.0.0.1:{port}");
        let both = send(
            port,
            &format!("HEAD {path} HTTP/1.1\r\n{host}\r\n\r\nGET {path} HTTP/1.1\r\n{host}\r\nConnection: close\r\n\r\n"),
        );
        assert_eq!(both.matches("HTTP/1.1 200 OK").count(), 2);
        assert_eq!(both.matches("0123456789").count(), 1);
    }

    #[test]
    fn an_extension_keeps_its_port() {
        let Served { server, port, dir } = served();
        assert_eq!(server.port("PUB.one").unwrap(), port);
        let other = server.port("pub.two").unwrap();
        assert_ne!(other, port);
        // The next start of the app. The port is still taken, so it is another one now.
        let next = WebviewServer::new(dir.path().join("ports.json"));
        let moved = next.port("pub.one").unwrap();
        assert_ne!(moved, port);
        let known: HashMap<String, u16> =
            serde_json::from_slice(&std::fs::read(dir.path().join("ports.json")).unwrap()).unwrap();
        assert_eq!(known["pub.one"], moved);
        assert_eq!(known["pub.two"], other);
    }

    #[test]
    fn tokens_are_hard_to_guess() {
        let Served { server, dir, .. } = served();
        let root = dir.path();
        assert!(server.set("12".into(), "main".into(), page(root)).is_err());
        assert!(server
            .set(TOKEN.into(), "other".into(), page(root))
            .is_err());
    }

    /// What all of this rests on. Tauri decides it, so an update could change it.
    #[test]
    fn commands_are_only_for_the_apps_own_page() {
        #[tauri::command]
        fn secret() -> &'static str {
            "secret"
        }
        let app = tauri::test::mock_builder()
            .invoke_handler(tauri::generate_handler![secret])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::default())
            .build()
            .unwrap();
        let ask = |url: &str| {
            let request = tauri::webview::InvokeRequest {
                cmd: "secret".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: url.parse().unwrap(),
                body: tauri::ipc::InvokeBody::default(),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            };
            tauri::test::get_ipc_response(&window, request)
        };
        assert!(ask("http://127.0.0.1:4567/page").is_err());
        assert!(ask("http://localhost:4567/page").is_err());
        let own = if cfg!(windows) {
            "http://tauri.localhost"
        } else {
            "tauri://localhost"
        };
        assert!(ask(own).is_ok());
    }
}
