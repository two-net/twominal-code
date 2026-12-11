//! File access for the workbench and the editor core.
//!
//! File contents cross the IPC boundary as raw bytes, never as JSON strings:
//! reads return a `Response` the webview receives as an `ArrayBuffer`, and
//! writes take a raw request body with the path in an `x-path` header. The
//! editor core decodes and encodes text itself.
//!
//! Writes happen in place (truncate and write), like VS Code: hard links,
//! ownership and permissions of the file stay as they were.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};

use super::error::{Error, Result};

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    File,
    Directory,
    Other,
}

/// What the frontend needs to know about a file. `mtime` (milliseconds since
/// the epoch, with sub-millisecond precision) and `size` together are the
/// file's version tag: a save checks them to detect changes made on disk.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Stat {
    pub kind: Kind,
    pub size: u64,
    pub mtime: f64,
    pub readonly: bool,
    /// The path itself is a symbolic link; `kind` describes its target.
    pub symlink: bool,
}

pub fn stat(path: &Path) -> Result<Stat> {
    let link = fs::symlink_metadata(path)?;
    let symlink = link.file_type().is_symlink();
    // A dangling link has no target to describe: report the link itself.
    let meta = if symlink {
        fs::metadata(path).unwrap_or(link)
    } else {
        link
    };
    let kind = if meta.is_dir() {
        Kind::Directory
    } else if meta.is_file() {
        Kind::File
    } else {
        Kind::Other
    };
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0);
    Ok(Stat {
        kind,
        size: meta.len(),
        mtime,
        readonly: meta.permissions().readonly(),
        symlink,
    })
}

/// The version a save expects to find on disk.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Etag {
    pub mtime: f64,
    pub size: u64,
}

#[derive(Debug, Default, Clone, Copy)]
pub struct WriteOptions {
    /// Fail with `EEXIST` instead of replacing an existing file.
    pub no_overwrite: bool,
    /// Create missing parent folders.
    pub mkdirp: bool,
    /// Fail with `ECONFLICT` unless the file on disk still has this version.
    pub expect: Option<Etag>,
}

pub fn write(path: &Path, contents: &[u8], options: WriteOptions) -> Result<Stat> {
    match stat(path) {
        Ok(current) => {
            if current.kind == Kind::Directory {
                return Err(Error::new(
                    "EISDIR",
                    format!("{} is a folder", path.display()),
                ));
            }
            if options.no_overwrite {
                return Err(Error::new(
                    "EEXIST",
                    format!("{} already exists", path.display()),
                ));
            }
            if let Some(expected) = options.expect {
                if current.size != expected.size || (current.mtime - expected.mtime).abs() > 0.001 {
                    return Err(Error::new(
                        "ECONFLICT",
                        format!("{} was changed on disk", path.display()),
                    ));
                }
            }
        }
        Err(err) if err.code == "ENOENT" => {
            if options.mkdirp {
                if let Some(parent) = path.parent() {
                    fs::create_dir_all(parent)?;
                }
            }
        }
        Err(err) => return Err(err),
    }
    fs::write(path, contents)?;
    stat(path)
}

#[tauri::command]
pub async fn fs_stat(path: PathBuf) -> Result<Stat> {
    blocking(move || stat(&path)).await
}

#[tauri::command]
pub async fn fs_read(path: PathBuf) -> Result<Response> {
    blocking(move || {
        if stat(&path)?.kind == Kind::Directory {
            return Err(Error::new(
                "EISDIR",
                format!("{} is a folder", path.display()),
            ));
        }
        Ok(Response::new(fs::read(&path)?))
    })
    .await
}

/// Body: the raw bytes. Headers: `x-path` (URI-encoded), and optionally
/// `x-no-overwrite: 1`, `x-mkdirp: 1`, `x-etag-mtime` with `x-etag-size`.
#[tauri::command]
pub async fn fs_write(request: Request<'_>) -> Result<Stat> {
    let InvokeBody::Raw(contents) = request.body() else {
        return Err(Error::invalid("fs_write expects raw bytes"));
    };
    let header = |name: &str| -> Option<String> {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
    };
    let path = header("x-path")
        .and_then(|p| percent_decode(&p))
        .map(PathBuf::from)
        .ok_or_else(|| Error::invalid("fs_write needs an x-path header"))?;
    let expect = match (header("x-etag-mtime"), header("x-etag-size")) {
        (Some(mtime), Some(size)) => Some(Etag {
            mtime: mtime
                .parse()
                .map_err(|_| Error::invalid("bad x-etag-mtime"))?,
            size: size
                .parse()
                .map_err(|_| Error::invalid("bad x-etag-size"))?,
        }),
        _ => None,
    };
    let options = WriteOptions {
        no_overwrite: header("x-no-overwrite").as_deref() == Some("1"),
        mkdirp: header("x-mkdirp").as_deref() == Some("1"),
        expect,
    };
    let contents = contents.clone();
    blocking(move || write(&path, &contents, options)).await
}

/// Runs blocking file work off the async runtime's worker threads.
pub async fn blocking<T, F>(work: F) -> Result<T>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| Error::new("EIO", e.to_string()))?
}

/// Decodes `encodeURIComponent` output. `None` if it is not valid UTF-8.
pub fn percent_decode(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = bytes.get(i + 1..i + 3)?;
            if !hex.iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
            let hex = std::str::from_utf8(hex).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percent_decode_round_trips_unicode_and_reserved_characters() {
        assert_eq!(
            percent_decode("%2Fhome%2Fn%C3%BCt%20%25%20x.txt").as_deref(),
            Some("/home/nüt % x.txt")
        );
        assert_eq!(percent_decode("plain").as_deref(), Some("plain"));
        assert_eq!(percent_decode("bad%2"), None);
        assert_eq!(percent_decode("bad%zz"), None);
        assert_eq!(percent_decode("%FF"), None);
    }

    #[test]
    fn write_then_stat_reports_size_and_kind() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        let written = write(&file, b"hello", WriteOptions::default()).unwrap();
        assert_eq!(written.kind, Kind::File);
        assert_eq!(written.size, 5);
        assert_eq!(stat(&file).unwrap(), written);
        assert_eq!(stat(dir.path()).unwrap().kind, Kind::Directory);
    }

    #[test]
    fn write_refuses_to_overwrite_when_asked() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        write(&file, b"one", WriteOptions::default()).unwrap();
        let options = WriteOptions {
            no_overwrite: true,
            ..Default::default()
        };
        assert_eq!(write(&file, b"two", options).unwrap_err().code, "EEXIST");
        assert_eq!(fs::read(&file).unwrap(), b"one");
    }

    #[test]
    fn write_detects_a_change_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        let first = write(&file, b"one", WriteOptions::default()).unwrap();
        let expect = Some(Etag {
            mtime: first.mtime,
            size: first.size,
        });
        // Someone else writes the file: the size changes.
        fs::write(&file, b"changed elsewhere").unwrap();
        let options = WriteOptions {
            expect,
            ..Default::default()
        };
        assert_eq!(
            write(&file, b"mine", options).unwrap_err().code,
            "ECONFLICT"
        );
        assert_eq!(fs::read(&file).unwrap(), b"changed elsewhere");
    }

    #[test]
    fn write_with_matching_version_succeeds() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        let first = write(&file, b"one", WriteOptions::default()).unwrap();
        let options = WriteOptions {
            expect: Some(Etag {
                mtime: first.mtime,
                size: first.size,
            }),
            ..Default::default()
        };
        write(&file, b"two", options).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"two");
    }

    #[test]
    fn write_creates_parents_only_when_asked() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("deep/er/a.txt");
        assert_eq!(
            write(&file, b"x", WriteOptions::default())
                .unwrap_err()
                .code,
            "ENOENT"
        );
        let options = WriteOptions {
            mkdirp: true,
            ..Default::default()
        };
        write(&file, b"x", options).unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"x");
    }

    #[test]
    fn writing_over_a_folder_fails() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            write(dir.path(), b"x", WriteOptions::default())
                .unwrap_err()
                .code,
            "EISDIR"
        );
    }
}
