//! File access for the workbench and the editor core.
//!
//! File contents cross the IPC boundary as raw bytes, never as JSON strings:
//! reads return a `Response` the webview receives as an `ArrayBuffer`, and
//! writes take a raw request body with the path in an `x-path` header. The
//! editor core decodes and encodes text itself.
//!
//! Writes happen in place (truncate and write), like VS Code: hard links,
//! ownership and permissions of the file stay as they were. Half a file after
//! a crash is made good by the backup of its text, which is written first and
//! deleted last (SRS REL-1). `settle` keeps that order on the disk, too.
//!
//! Also here: listing folders, creating, renaming, copying and deleting
//! (to the trash or for good), all reporting errors with POSIX codes.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};

use super::error::{Error, Result};
use super::paths;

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
    /// Return only when the text is on the disk, before anything written later.
    pub sync: bool,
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
    let mut file = File::create(path)?;
    file.write_all(contents)?;
    if options.sync {
        settle(&file)?;
    }
    drop(file);
    stat(path)
}

/// Has what was written to `file` reach the disk before anything that is
/// written later, also if the power fails. Without this a system may put a
/// rename or a deletion on the disk first, and the file is empty after it.
///
/// On macOS this is a barrier, which is much faster than to wait until the
/// disk has emptied its own memory.
pub fn settle(file: &File) -> std::io::Result<()> {
    #[cfg(target_os = "macos")]
    {
        use std::os::fd::AsRawFd;
        // SAFETY: the descriptor is open as long as `file` is, and this takes no pointer.
        if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_BARRIERFSYNC) } != -1 {
            return Ok(());
        }
        // Not every file system has it. `fsync` is there for all of them.
        // SAFETY: as above.
        if unsafe { libc::fsync(file.as_raw_fd()) } != -1 {
            return Ok(());
        }
        unless_unsupported(std::io::Error::last_os_error())
    }
    #[cfg(not(target_os = "macos"))]
    file.sync_data().or_else(unless_unsupported)
}

/// Some file systems, and what is no file on a disk, cannot do it. A save does
/// not fail because of that.
fn unless_unsupported(err: std::io::Error) -> std::io::Result<()> {
    #[cfg(unix)]
    let known = err.raw_os_error().is_some_and(|code| {
        [
            libc::EINVAL,
            libc::ENOTTY,
            libc::ENOTSUP,
            libc::EOPNOTSUPP,
            libc::ENOSYS,
        ]
        .contains(&code)
    });
    #[cfg(not(unix))]
    let known = err.kind() == std::io::ErrorKind::Unsupported;
    if known {
        Ok(())
    } else {
        Err(err)
    }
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
/// `x-no-overwrite: 1`, `x-mkdirp: 1`, `x-sync: 1`, `x-etag-mtime` with
/// `x-etag-size`.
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
        sync: header("x-sync").as_deref() == Some("1"),
    };
    let contents = contents.clone();
    blocking(move || write(&path, &contents, options)).await
}

/// One child of a folder.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    /// What the entry is; for a symbolic link, what its target is.
    pub kind: Kind,
    pub symlink: bool,
}

/// The children of a folder, in no particular order. Entries that cannot be
/// read (a permission error, a name that vanished) are left out.
pub fn list(path: &Path) -> Result<Vec<Entry>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(path)?.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        let symlink = file_type.is_symlink();
        let kind = if symlink {
            match fs::metadata(entry.path()) {
                Ok(meta) if meta.is_dir() => Kind::Directory,
                Ok(meta) if meta.is_file() => Kind::File,
                _ => Kind::Other,
            }
        } else if file_type.is_dir() {
            Kind::Directory
        } else if file_type.is_file() {
            Kind::File
        } else {
            Kind::Other
        };
        entries.push(Entry {
            name: entry.file_name().to_string_lossy().into_owned(),
            kind,
            symlink,
        });
    }
    Ok(entries)
}

fn exists(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

fn already_exists(path: &Path) -> Error {
    Error::new("EEXIST", format!("{} already exists", path.display()))
}

/// Whether two paths name the same file, as when only the case of a name
/// changes on a case-insensitive file system.
fn same_file(a: &Path, b: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        match (fs::symlink_metadata(a), fs::symlink_metadata(b)) {
            (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
            _ => false,
        }
    }
    #[cfg(not(unix))]
    {
        exists(b) && a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
    }
}

fn into_itself(from: &Path, to: &Path) -> Option<Error> {
    (to != from && to.starts_with(from))
        .then(|| Error::invalid(format!("cannot put {} inside itself", from.display())))
}

/// Deletes for good: a folder with everything in it, or a file or link.
fn remove(path: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(path)?;
    if meta.is_dir() {
        fs::remove_dir_all(path)?;
    } else if leads_to_folder(&meta) {
        fs::remove_dir(path)?;
    } else {
        fs::remove_file(path)?;
    }
    Ok(())
}

/// Whether this is a link that Windows made for a folder. It has such links
/// and others for files, and deletes the two in different ways.
fn leads_to_folder(link: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileTypeExt;
        link.file_type().is_symlink_dir()
    }
    #[cfg(not(windows))]
    {
        let _ = link;
        false
    }
}

/// Renames, and on Windows tries again for a moment: a virus scanner or the
/// search index often has a file open that was just written.
pub fn move_to(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut wait = std::time::Duration::from_millis(10);
    loop {
        match fs::rename(from, to) {
            Err(err) if cfg!(windows) && wait.as_millis() < 700 && is_held(&err) => {
                std::thread::sleep(wait);
                wait *= 2;
            }
            result => return result,
        }
    }
}

/// ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION and ERROR_LOCK_VIOLATION.
fn is_held(err: &std::io::Error) -> bool {
    matches!(err.raw_os_error(), Some(5 | 32 | 33))
}

pub fn mkdir(path: &Path, recursive: bool) -> Result<()> {
    if recursive {
        fs::create_dir_all(path)?;
    } else {
        fs::create_dir(path)?;
    }
    Ok(())
}

/// Renames or moves `from` to `to`. With `overwrite`, an existing `to` is
/// deleted first; without it, an existing `to` is an `EEXIST` error.
pub fn rename(from: &Path, to: &Path, overwrite: bool) -> Result<()> {
    if let Some(err) = into_itself(from, to) {
        return Err(err);
    }
    if !same_file(from, to) && exists(to) {
        if !overwrite {
            return Err(already_exists(to));
        }
        remove(to)?;
    }
    match move_to(from, to) {
        Err(err) if err.kind() == std::io::ErrorKind::CrossesDevices => {
            copy_tree(from, to)?;
            remove(from)
        }
        result => Ok(result?),
    }
}

/// Copies a file or a whole folder. Links are copied as links.
pub fn copy(from: &Path, to: &Path, overwrite: bool) -> Result<()> {
    if let Some(err) = into_itself(from, to) {
        return Err(err);
    }
    if exists(to) {
        if !overwrite || same_file(from, to) {
            return Err(already_exists(to));
        }
        remove(to)?;
    }
    copy_tree(from, to)
}

fn copy_tree(from: &Path, to: &Path) -> Result<()> {
    let meta = fs::symlink_metadata(from)?;
    if meta.file_type().is_symlink() {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(fs::read_link(from)?, to)?;
            return Ok(());
        }
        // Not everybody may make links there. Then it is what the link leads to.
        #[cfg(windows)]
        {
            use std::os::windows::fs::{symlink_dir, symlink_file};
            let target = fs::read_link(from)?;
            let made = if leads_to_folder(&meta) {
                symlink_dir(target, to)
            } else {
                symlink_file(target, to)
            };
            if made.is_ok() {
                return Ok(());
            }
        }
    }
    if fs::metadata(from)?.is_dir() {
        fs::create_dir(to)?;
        for entry in fs::read_dir(from)? {
            let entry = entry?;
            copy_tree(&entry.path(), &to.join(entry.file_name()))?;
        }
    } else {
        fs::copy(from, to)?;
    }
    Ok(())
}

/// Moves a file or folder to the trash, or with `use_trash` off deletes it
/// for good.
pub fn delete(path: &Path, use_trash: bool) -> Result<()> {
    if !exists(path) {
        return Err(Error::new(
            "ENOENT",
            format!("{} does not exist", path.display()),
        ));
    }
    if !use_trash {
        return remove(path);
    }
    #[allow(unused_mut)]
    let mut trash = trash::TrashContext::default();
    // The file manager API: no Finder scripting, so no permission prompt and
    // no sound, as in VS Code.
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        trash.set_delete_method(DeleteMethod::NsFileManager);
    }
    trash.delete(path).map_err(|err| {
        Error::new(
            "EIO",
            format!("cannot move {} to the trash: {err}", path.display()),
        )
    })
}

/// What marks the temporary file of `atomic_write`, before the process's id.
const TEMPORARY: &str = ".tmp-";

/// Whether a file is a temporary one of `atomic_write`. One of another process
/// is left over from a run that ended in the middle.
pub fn is_temporary(name: &str) -> Option<Temporary> {
    let (_, rest) = name.rsplit_once(TEMPORARY)?;
    let (process, _) = rest.split_once('-')?;
    Some(if process == std::process::id().to_string() {
        Temporary::Ours
    } else {
        Temporary::LeftOver
    })
}

#[derive(Debug, PartialEq, Eq)]
pub enum Temporary {
    Ours,
    LeftOver,
}

/// Writes a whole file through a temporary file and a rename, so a crash or a
/// power loss leaves either the old contents or the new, never half of them.
/// For the app's own files, not the user's: the rename replaces links and
/// permissions.
pub fn atomic_write(path: &Path, contents: &[u8]) -> Result<()> {
    // Unique per write, so two writes of one file at once do not share a temp file.
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let mut temp = path.as_os_str().to_owned();
    temp.push(format!("{TEMPORARY}{}-{n}", std::process::id()));
    let temp = PathBuf::from(temp);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let written = File::create(&temp).and_then(|mut file| {
        file.write_all(contents)?;
        settle(&file)
    });
    written
        .and_then(|()| move_to(&temp, path))
        .inspect_err(|_| {
            let _ = fs::remove_file(&temp);
        })?;
    Ok(())
}

/// Where a path leads once every symbolic link in it is followed, also if the
/// file, or folders above it, do not exist yet. `..` goes up from where a link
/// led, as the operating system does it.
pub fn real_path(path: &Path) -> Result<PathBuf> {
    fn walk(path: &Path, links: &mut u32) -> Result<PathBuf> {
        let mut at = PathBuf::new();
        for component in path.components() {
            use std::path::Component::*;
            match component {
                Prefix(_) | RootDir => at.push(component),
                CurDir => {}
                ParentDir => {
                    at.pop();
                }
                Normal(name) => {
                    let next = at.join(name);
                    at = match paths::canonical(&next) {
                        Ok(real) => real,
                        // A link whose target does not exist: writing creates the target.
                        Err(_) if next.is_symlink() => {
                            *links += 1;
                            if *links > 40 {
                                return Err(Error::new(
                                    "ELOOP",
                                    format!("too many links in {}", next.display()),
                                ));
                            }
                            walk(&at.join(fs::read_link(&next)?), links)?
                        }
                        Err(_) => next,
                    };
                }
            }
        }
        Ok(at)
    }
    if !path.is_absolute() {
        return Err(Error::invalid(format!(
            "{} is not absolute",
            path.display()
        )));
    }
    walk(path, &mut 0).map(paths::spelled)
}

#[tauri::command]
pub async fn fs_realpath(paths: Vec<PathBuf>) -> Result<Vec<PathBuf>> {
    blocking(move || paths.iter().map(|path| real_path(path)).collect()).await
}

#[tauri::command]
pub async fn fs_list(path: PathBuf) -> Result<Vec<Entry>> {
    blocking(move || list(&path)).await
}

#[tauri::command]
pub async fn fs_mkdir(path: PathBuf, recursive: bool) -> Result<()> {
    blocking(move || mkdir(&path, recursive)).await
}

#[tauri::command]
pub async fn fs_rename(from: PathBuf, to: PathBuf, overwrite: bool) -> Result<()> {
    blocking(move || rename(&from, &to, overwrite)).await
}

#[tauri::command]
pub async fn fs_copy(from: PathBuf, to: PathBuf, overwrite: bool) -> Result<()> {
    blocking(move || copy(&from, &to, overwrite)).await
}

#[tauri::command]
pub async fn fs_delete(path: PathBuf, use_trash: bool) -> Result<()> {
    blocking(move || delete(&path, use_trash)).await
}

/// Encodes text in a legacy encoding (a WHATWG label such as
/// `windows-1252`). The webview encodes UTF-8 and UTF-16 itself.
#[tauri::command]
pub fn text_encode(encoding: String, text: String) -> Result<Response> {
    Ok(Response::new(encode(&encoding, &text)?))
}

/// A character the encoding cannot represent becomes `?`, as in VS Code
/// (encoding_rs alone would write an HTML character reference).
pub fn encode(label: &str, text: &str) -> Result<Vec<u8>> {
    use encoding_rs::EncoderResult;
    let encoding = encoding_rs::Encoding::for_label(label.as_bytes())
        .ok_or_else(|| Error::invalid(format!("unknown encoding {label}")))?;
    let mut encoder = encoding.new_encoder();
    let mut out = Vec::with_capacity(text.len() + 16);
    let mut input = text;
    loop {
        let (result, read) =
            encoder.encode_from_utf8_to_vec_without_replacement(input, &mut out, true);
        input = &input[read..];
        match result {
            EncoderResult::InputEmpty => return Ok(out),
            EncoderResult::OutputFull => out.reserve(input.len() + 16),
            EncoderResult::Unmappable(_) => out.push(b'?'),
        }
    }
}

/// Keeps an id or a version from a registry to one path segment.
pub fn safe_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '+'))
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
    fn names_stay_one_path_segment() {
        for name in ["claude-acp", "1.0.73+180523.e6179a031de9", "a_b"] {
            assert!(safe_name(name), "{name}");
        }
        for name in ["", ".", "..", "../x", "a/b", "a\\b", ".hidden", "a b"] {
            assert!(!safe_name(name), "{name}");
        }
    }

    /// Links that need no rights, and files that Windows hides.
    #[cfg(windows)]
    #[test]
    fn what_only_windows_has() {
        let run = |program: &str, args: &[&std::ffi::OsStr]| {
            let mut command = crate::platform::child::quiet(program);
            assert!(command.args(args).output().unwrap().status.success());
        };
        let dir = tempfile::tempdir().unwrap();
        let (folder, link) = (dir.path().join("folder"), dir.path().join("link"));
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("a.txt"), "a").unwrap();
        run(
            "cmd",
            &[
                "/c".as_ref(),
                "mklink".as_ref(),
                "/J".as_ref(),
                link.as_ref(),
                folder.as_ref(),
            ],
        );
        let real = paths::canonical(&folder).unwrap();
        assert_eq!(
            real_path(&link.join("new.txt")).unwrap(),
            real.join("new.txt")
        );
        copy(&link, &dir.path().join("copy"), false).unwrap();
        assert!(dir.path().join("copy").join("a.txt").is_file());
        delete(&link, false).unwrap();
        assert!(!exists(&link) && folder.join("a.txt").is_file());

        let hidden = folder.join("a.txt");
        run("attrib", &["+h".as_ref(), hidden.as_ref()]);
        write(&hidden, b"b", WriteOptions::default()).unwrap();
        assert_eq!(fs::read(&hidden).unwrap(), b"b");

        // One that is read-only is in each repository, under .git/objects.
        run("attrib", &["+r".as_ref(), hidden.as_ref()]);
        delete(&folder, false).unwrap();
        assert!(!exists(&folder));
    }

    #[test]
    fn a_rename_waits_for_who_has_the_file_open() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.json");
        fs::write(&path, "old").unwrap();
        let held = File::open(&path).unwrap();
        let reader = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(100));
            drop(held);
        });
        atomic_write(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        reader.join().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn real_path_follows_links_and_takes_what_does_not_exist() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        fs::create_dir_all(root.join("work/sub")).unwrap();
        fs::create_dir(root.join("outside")).unwrap();
        fs::write(root.join("work/file"), "x").unwrap();
        symlink(root.join("outside"), root.join("work/out")).unwrap();
        symlink("../../outside/new", root.join("work/sub/dangling")).unwrap();
        symlink("loop", root.join("work/loop")).unwrap();
        let real = |path: &str| real_path(&root.join(path)).unwrap();
        assert_eq!(real("work/file"), root.join("work/file"));
        assert_eq!(real("work/new/deep/../file"), root.join("work/new/file"));
        assert_eq!(real("work/out/new.txt"), root.join("outside/new.txt"));
        // Up from where the link leads, not from where it is.
        assert_eq!(real("work/out/../x"), root.join("x"));
        assert_eq!(real("work/sub/dangling"), root.join("outside/new"));
        assert_eq!(real("work/../../../../../../../../.."), Path::new("/"));
        assert_eq!(
            real_path(&root.join("work/loop")).unwrap_err().code,
            "ELOOP"
        );
        assert!(real_path(Path::new("relative")).is_err());
    }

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
    fn write_that_settles_keeps_the_file_itself() {
        let dir = tempfile::tempdir().unwrap();
        let (file, other) = (dir.path().join("a.txt"), dir.path().join("b.txt"));
        fs::write(&file, "a longer text").unwrap();
        fs::hard_link(&file, &other).unwrap();
        let options = WriteOptions {
            sync: true,
            ..Default::default()
        };
        assert_eq!(write(&file, b"short", options).unwrap().size, 5);
        // Still the same file under both names.
        assert_eq!(fs::read(&other).unwrap(), b"short");
    }

    #[cfg(unix)]
    #[test]
    fn what_is_on_no_disk_can_be_written() {
        let options = WriteOptions {
            sync: true,
            ..Default::default()
        };
        write(Path::new("/dev/null"), b"x", options).unwrap();
    }

    #[test]
    fn atomic_write_leaves_the_old_file_or_the_new() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("deep/state.json");
        atomic_write(&file, b"one").unwrap();
        atomic_write(&file, b"two").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"two");
        // One that fails leaves nothing behind.
        let folder = dir.path().join("folder");
        fs::create_dir_all(folder.join("full")).unwrap();
        assert!(atomic_write(&folder, b"x").is_err());
        assert_eq!(list(dir.path()).unwrap().len(), 2);
    }

    #[test]
    fn knows_the_temporary_files_of_other_runs() {
        let ours = format!("state.json.tmp-{}-3", std::process::id());
        assert_eq!(is_temporary(&ours), Some(Temporary::Ours));
        assert_eq!(
            is_temporary("0123456789abcdef.tmp-0-3"),
            Some(Temporary::LeftOver)
        );
        assert_eq!(is_temporary("0123456789abcdef"), None);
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

    #[test]
    fn lists_folders_files_and_links() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir(dir.path().join("sub")).unwrap();
        fs::write(dir.path().join("a.txt"), "a").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.path().join("sub"), dir.path().join("link")).unwrap();
        let mut entries = list(dir.path()).unwrap();
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        let names: Vec<_> = entries
            .iter()
            .map(|e| (e.name.as_str(), e.kind, e.symlink))
            .collect();
        let expected = [
            ("a.txt", Kind::File, false),
            #[cfg(unix)]
            ("link", Kind::Directory, true),
            ("sub", Kind::Directory, false),
        ];
        assert_eq!(names, expected);
    }

    #[test]
    fn rename_refuses_to_overwrite_unless_asked() {
        let dir = tempfile::tempdir().unwrap();
        let (a, b) = (dir.path().join("a"), dir.path().join("b"));
        fs::write(&a, "a").unwrap();
        fs::write(&b, "b").unwrap();
        assert_eq!(rename(&a, &b, false).unwrap_err().code, "EEXIST");
        rename(&a, &b, true).unwrap();
        assert!(!a.exists());
        assert_eq!(fs::read(&b).unwrap(), b"a");
    }

    #[test]
    fn rename_changes_only_the_case() {
        let dir = tempfile::tempdir().unwrap();
        let (lower, upper) = (dir.path().join("name.txt"), dir.path().join("NAME.txt"));
        fs::write(&lower, "x").unwrap();
        rename(&lower, &upper, false).unwrap();
        let names: Vec<_> = list(dir.path())
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(names, vec!["NAME.txt"]);
    }

    #[test]
    fn a_folder_cannot_move_into_itself() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("f");
        fs::create_dir(&folder).unwrap();
        assert_eq!(
            rename(&folder, &folder.join("inner"), false)
                .unwrap_err()
                .code,
            "EINVAL"
        );
        assert_eq!(
            copy(&folder, &folder.join("inner"), false)
                .unwrap_err()
                .code,
            "EINVAL"
        );
    }

    #[test]
    fn copies_a_folder_tree() {
        let dir = tempfile::tempdir().unwrap();
        let from = dir.path().join("from");
        fs::create_dir_all(from.join("deep")).unwrap();
        fs::write(from.join("deep/x.txt"), "x").unwrap();
        let to = dir.path().join("to");
        copy(&from, &to, false).unwrap();
        assert_eq!(fs::read(to.join("deep/x.txt")).unwrap(), b"x");
        assert_eq!(copy(&from, &to, false).unwrap_err().code, "EEXIST");
        assert!(from.join("deep/x.txt").exists());
    }

    #[test]
    fn deletes_for_good() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("f");
        fs::create_dir_all(folder.join("g")).unwrap();
        fs::write(folder.join("g/x"), "x").unwrap();
        delete(&folder, false).unwrap();
        assert!(!folder.exists());
        assert_eq!(delete(&folder, false).unwrap_err().code, "ENOENT");
    }

    #[test]
    fn mkdir_fails_on_an_existing_folder() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("a/b");
        assert_eq!(mkdir(&folder, false).unwrap_err().code, "ENOENT");
        mkdir(&folder, true).unwrap();
        assert_eq!(mkdir(&folder, false).unwrap_err().code, "EEXIST");
    }

    #[test]
    fn atomic_write_replaces_the_file_and_leaves_no_temp() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("state/state.json");
        atomic_write(&file, b"one").unwrap();
        atomic_write(&file, b"two").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"two");
        assert_eq!(list(&dir.path().join("state")).unwrap().len(), 1);
    }

    #[test]
    fn encodes_legacy_encodings_with_question_marks_for_the_rest() {
        assert_eq!(encode("windows-1252", "café €").unwrap(), b"caf\xe9 \x80");
        assert_eq!(encode("iso-8859-1", "a→b").unwrap(), b"a?b");
        assert_eq!(encode("nope", "x").unwrap_err().code, "EINVAL");
    }
}
