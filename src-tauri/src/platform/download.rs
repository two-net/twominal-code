//! Downloads of agents and extensions: over HTTPS only, through the proxy the
//! login shell names, trusting the certificates the operating system trusts.
//! A server on this computer may also answer over plain HTTP.

use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::mpsc;
use std::time::Duration;

use sha2::{Digest, Sha256};
use ureq::tls::{RootCerts, TlsConfig};
use ureq::{Agent, Proxy};

use crate::platform::env;
use crate::platform::error::{Error, Result};

/// How long a server may send nothing in the middle of a download.
const STALL: Duration = Duration::from_secs(60);
/// No download takes longer, whatever it is.
const LONGEST: Duration = Duration::from_secs(2 * 60 * 60);

/// The environment's proxy for HTTPS, if it names one that is meant for `host`.
fn proxy(host: &str) -> Option<Proxy> {
    let env = env::login_env();
    let value = |names: &[&str]| {
        names
            .iter()
            .find_map(|name| env.get(*name).filter(|v| !v.is_empty()))
            .cloned()
    };
    if value(&["NO_PROXY", "no_proxy"]).is_some_and(|list| goes_around(&list, host)) {
        return None;
    }
    value(&["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"])
        .and_then(|url| Proxy::new(&url).ok())
}

/// Whether NO_PROXY names a host: `*`, the host, or a domain it is in.
fn goes_around(list: &str, host: &str) -> bool {
    let host = name_of(host);
    list.split(',')
        .map(|entry| entry.trim().trim_start_matches('*').trim_start_matches('.'))
        .zip(list.split(','))
        .any(|(name, entry)| {
            if entry.trim() == "*" {
                return true;
            }
            let name = name_of(name);
            !name.is_empty()
                && (host.eq_ignore_ascii_case(name)
                    || host
                        .to_ascii_lowercase()
                        .ends_with(&format!(".{}", name.to_ascii_lowercase())))
        })
}

/// A host without its port.
fn name_of(host: &str) -> &str {
    if let Some(rest) = host.strip_prefix('[') {
        return rest.split(']').next().unwrap_or(rest);
    }
    match host.rsplit_once(':') {
        Some((name, port)) if !name.contains(':') && port.bytes().all(|b| b.is_ascii_digit()) => {
            name
        }
        _ => host,
    }
}

/// Whether a URL is of a server on this computer.
pub fn is_local(url: &str) -> bool {
    matches!(name_of(host(url)), "localhost" | "127.0.0.1" | "::1")
}

fn agent(url: &str) -> Agent {
    Agent::config_builder()
        .https_only(!is_local(url))
        .proxy(proxy(host(url)))
        .user_agent("twominal-code")
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(60)))
        .timeout_recv_body(Some(LONGEST))
        .tls_config(
            TlsConfig::builder()
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .build()
        .into()
}

fn open(url: &str) -> Result<(impl Read, Option<u64>)> {
    let response = agent(url).get(url).call().map_err(|err| match err {
        ureq::Error::StatusCode(404) => Error::new(
            "ENOENT",
            format!("{} does not have it (HTTP 404)", host(url)),
        ),
        ureq::Error::StatusCode(code) => {
            Error::new("EHTTP", format!("{} answered with HTTP {code}", host(url)))
        }
        err => Error::new("ENET", format!("cannot reach {}: {err}", host(url))),
    })?;
    let body = response.into_body();
    let length = body.content_length();
    Ok((Patient::new(body.into_reader(), STALL), length))
}

/// Reads on a thread of its own, so that a server which stops sending is
/// noticed. ureq can only limit how long all of it takes.
struct Patient {
    chunks: mpsc::Receiver<io::Result<Vec<u8>>>,
    chunk: io::Cursor<Vec<u8>>,
    stall: Duration,
}

impl Patient {
    fn new(mut from: impl Read + Send + 'static, stall: Duration) -> Self {
        // Few enough that a slow disk holds the download up, not the memory.
        let (tx, chunks) = mpsc::sync_channel(8);
        std::thread::spawn(move || loop {
            let mut buffer = vec![0u8; 128 * 1024];
            let read = match from.read(&mut buffer) {
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                read => read,
            };
            let last = !matches!(read, Ok(n) if n > 0);
            let sent = tx.send(read.map(|n| {
                buffer.truncate(n);
                buffer
            }));
            if last || sent.is_err() {
                break;
            }
        });
        Self {
            chunks,
            chunk: io::Cursor::default(),
            stall,
        }
    }
}

impl Read for Patient {
    fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
        let n = self.chunk.read(to)?;
        if n > 0 || to.is_empty() {
            return Ok(n);
        }
        match self.chunks.recv_timeout(self.stall) {
            Ok(chunk) => {
                self.chunk = io::Cursor::new(chunk?);
                self.chunk.read(to)
            }
            Err(mpsc::RecvTimeoutError::Timeout) => Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "the server stopped sending",
            )),
            // Its thread has said that this is the end.
            Err(mpsc::RecvTimeoutError::Disconnected) => Ok(0),
        }
    }
}

/// The host of a URL, with its port, for messages.
pub fn host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    rest.split(['/', '?', '#']).next().unwrap_or(rest)
}

fn too_large(max: u64) -> Error {
    Error::new(
        "EFBIG",
        format!("the download is larger than {} MB", max / 1024 / 1024),
    )
}

pub fn bytes(url: &str, max: u64) -> Result<Vec<u8>> {
    let (reader, _) = open(url)?;
    let mut bytes = Vec::new();
    reader.take(max + 1).read_to_end(&mut bytes).map_err(|e| {
        Error::new(
            "ENET",
            format!("the download from {} broke: {e}", host(url)),
        )
    })?;
    if bytes.len() as u64 > max {
        return Err(too_large(max));
    }
    Ok(bytes)
}

pub fn text(url: &str, max: u64) -> Result<String> {
    String::from_utf8(bytes(url, max)?)
        .map_err(|_| Error::new("EINVAL", format!("{} did not send text", host(url))))
}

/// Downloads into `to` and gives the SHA-256 of what came, in hex.
/// `progress` gets the bytes so far and the total, if the server told it.
pub fn file(
    url: &str,
    to: &Path,
    max: u64,
    progress: impl FnMut(u64, Option<u64>),
) -> Result<String> {
    let (reader, total) = open(url)?;
    copy(reader, total, to, max, progress)
        .map_err(|e| Error::new(e.code, format!("{} ({})", e.message, host(url))))
}

fn copy(
    mut reader: impl Read,
    total: Option<u64>,
    to: &Path,
    max: u64,
    mut progress: impl FnMut(u64, Option<u64>),
) -> Result<String> {
    let mut out = std::fs::File::create(to)?;
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; 128 * 1024];
    let mut received = 0u64;
    let mut told = 0u64;
    loop {
        let n = match reader.read(&mut buffer) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(Error::new("ENET", format!("the download broke: {e}"))),
        };
        received += n as u64;
        if received > max {
            return Err(too_large(max));
        }
        hash.update(&buffer[..n]);
        out.write_all(&buffer[..n])?;
        // Often enough to move a progress bar, not once per packet.
        if received - told >= 1024 * 1024 {
            told = received;
            progress(received, total);
        }
    }
    if total.is_some_and(|total| total != received) {
        return Err(Error::new("ENET", "the download ended early"));
    }
    out.flush()?;
    progress(received, Some(received));
    Ok(hex(&hash.finalize()))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_hash_is_of_what_was_written() {
        let dir = tempfile::tempdir().unwrap();
        let to = dir.path().join("file");
        let mut last = None;
        let hash = copy(&b"abc"[..], None, &to, 10, |n, total| {
            last = Some((n, total))
        })
        .unwrap();
        assert_eq!(
            hash,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(std::fs::read(&to).unwrap(), b"abc");
        assert_eq!(last, Some((3, Some(3))));
    }

    #[test]
    fn too_much_or_too_little_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let to = dir.path().join("file");
        let copy_ = |total, max| copy(&b"abcdef"[..], total, &to, max, |_, _| {});
        assert_eq!(copy_(None, 5).unwrap_err().code, "EFBIG");
        assert_eq!(copy_(Some(7), 10).unwrap_err().code, "ENET");
        assert!(copy_(Some(6), 6).is_ok());
    }

    #[test]
    fn a_server_that_stops_sending_is_given_up_on() {
        struct Stuck(bool);
        impl Read for Stuck {
            fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
                if self.0 {
                    std::thread::sleep(Duration::from_secs(5));
                }
                self.0 = true;
                to[..3].copy_from_slice(b"abc");
                Ok(3)
            }
        }
        let mut got = Vec::new();
        let error = Patient::new(Stuck(false), Duration::from_millis(30))
            .read_to_end(&mut got)
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::TimedOut);
        assert_eq!(got, b"abc");
        got.clear();
        Patient::new(&b"all of it"[..], STALL)
            .read_to_end(&mut got)
            .unwrap();
        assert_eq!(got, b"all of it");
    }

    #[test]
    fn no_proxy_names_hosts_and_domains() {
        for (list, host, around) in [
            ("*", "a.com", true),
            ("localhost, b.com", "b.com:443", true),
            ("b.com", "x.b.com", true),
            (".b.com", "x.B.com", true),
            ("*.b.com", "x.b.com", true),
            ("b.com", "ab.com", false),
            ("", "a.com", false),
            (",", "a.com", false),
        ] {
            assert_eq!(goes_around(list, host), around, "{list} {host}");
        }
    }

    #[test]
    fn only_this_computer_may_do_without_https() {
        assert!(is_local("http://localhost:8080/x"));
        assert!(is_local("http://127.0.0.1/x"));
        assert!(is_local("http://[::1]:80/"));
        assert!(!is_local("http://localhost.example.com/"));
        assert!(!is_local("http://example.com/localhost"));
        assert_eq!(text("http://example.com/", 10).unwrap_err().code, "ENET");
    }

    #[test]
    fn messages_name_the_host() {
        assert_eq!(host("https://example.com/a?b"), "example.com");
        assert_eq!(host("https://example.com?x=/"), "example.com");
    }
}
