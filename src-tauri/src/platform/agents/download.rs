//! Downloads for agents: over HTTPS only, through the proxy the login shell
//! names, trusting the certificates the operating system trusts.

use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;

use sha2::{Digest, Sha256};
use ureq::tls::{RootCerts, TlsConfig};
use ureq::{Agent, Proxy};

use crate::platform::env;
use crate::platform::error::{Error, Result};

/// The environment's proxy for HTTPS, if it names one.
fn proxy() -> Option<Proxy> {
    let env = env::login_env();
    ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
        .iter()
        .find_map(|name| env.get(*name).filter(|v| !v.is_empty()))
        .and_then(|url| Proxy::new(url).ok())
}

fn agent() -> Agent {
    Agent::config_builder()
        .https_only(true)
        .proxy(proxy())
        .user_agent("twominal-code")
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(60)))
        .tls_config(
            TlsConfig::builder()
                .root_certs(RootCerts::PlatformVerifier)
                .build(),
        )
        .build()
        .into()
}

fn open(url: &str) -> Result<(Box<dyn Read + Send>, Option<u64>)> {
    let response = agent().get(url).call().map_err(|err| match err {
        ureq::Error::StatusCode(code) => {
            Error::new("EHTTP", format!("{} answered with HTTP {code}", host(url)))
        }
        err => Error::new("ENET", format!("cannot reach {}: {err}", host(url))),
    })?;
    let body = response.into_body();
    let length = body.content_length();
    Ok((Box::new(body.into_reader()), length))
}

/// The host of a URL, for messages.
fn host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    rest.split(['/', '?', '#']).next().unwrap_or(rest)
}

fn too_large(max: u64) -> Error {
    Error::new(
        "EFBIG",
        format!("the download is larger than {} MB", max / 1024 / 1024),
    )
}

pub fn text(url: &str, max: u64) -> Result<String> {
    let (reader, _) = open(url)?;
    let mut text = String::new();
    reader
        .take(max + 1)
        .read_to_string(&mut text)
        .map_err(|e| {
            Error::new(
                "ENET",
                format!("the download from {} broke: {e}", host(url)),
            )
        })?;
    if text.len() as u64 > max {
        return Err(too_large(max));
    }
    Ok(text)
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

fn hex(bytes: &[u8]) -> String {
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
    fn messages_name_the_host() {
        assert_eq!(host("https://example.com/a?b"), "example.com");
        assert_eq!(host("https://example.com?x=/"), "example.com");
    }
}
