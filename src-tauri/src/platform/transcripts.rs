//! Agent transcripts (SRS ACP-17, SEC-6), in the workspace's storage:
//!
//! - `<data>/workspaceStorage/<id>/agents/<thread>.json`: what the thread
//!   list shows of it, and the agent's own session id.
//! - `<data>/workspaceStorage/<id>/agents/<thread>.jsonl`: what happened, one
//!   JSON object per line, only ever added to.
//!
//! The agent host writes and reads both; this module does not look inside.

use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;
use tauri::{Runtime, State, WebviewWindow};

use super::error::{Error, Result};
use super::fs::{atomic_write, blocking};
use super::paths::AppPaths;
use super::session::{safe_id, storage_dir};
use crate::workspace_windows::WindowRegistry;

#[derive(Debug, PartialEq, Serialize)]
pub struct Thread {
    pub id: String,
    pub meta: Value,
}

fn file(dir: &Path, thread: &str, extension: &str) -> Result<PathBuf> {
    let thread = safe_id(thread).ok_or_else(|| Error::invalid("bad thread id"))?;
    Ok(dir.join(format!("{thread}.{extension}")))
}

fn list(dir: &Path) -> Vec<Thread> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let id = name.strip_suffix(".json")?.to_owned();
            let meta = std::fs::read(entry.path())
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok());
            if meta.is_none() {
                log::warn!("ignoring unreadable thread {}", entry.path().display());
            }
            Some(Thread { id, meta: meta? })
        })
        .collect()
}

/// Adds lines. One that a crash cut short is ended first, so that only it is lost.
fn append(dir: &Path, thread: &str, lines: &str) -> Result<()> {
    append_with(dir, thread, lines, |file, out| file.write_all(out))
}

/// If writing fails half way, nothing is added: whoever asked tries again, and
/// then no line is there twice.
fn append_with(
    dir: &Path,
    thread: &str,
    lines: &str,
    write: impl FnOnce(&mut File, &[u8]) -> std::io::Result<()>,
) -> Result<()> {
    let path = file(dir, thread, "jsonl")?;
    std::fs::create_dir_all(dir)?;
    let mut file = OpenOptions::new()
        .create(true)
        .read(true)
        .append(true)
        .open(&path)?;
    let before = file.metadata()?.len();
    let mut out = String::with_capacity(lines.len() + 2);
    if before > 0 {
        file.seek(SeekFrom::End(-1))?;
        let mut last = [0u8];
        file.read_exact(&mut last)?;
        if last != *b"\n" {
            out.push('\n');
        }
    }
    out.push_str(lines);
    if !out.ends_with('\n') {
        out.push('\n');
    }
    // In one write, so that lines of two writers cannot mix.
    if let Err(error) = write(&mut file, out.as_bytes()) {
        // A file that is open for adding cannot be cut on Windows.
        let cut = OpenOptions::new()
            .write(true)
            .open(&path)
            .and_then(|file| file.set_len(before));
        if let Err(e) = cut {
            log::warn!("cannot cut {} back: {e}", path.display());
        }
        return Err(error.into());
    }
    Ok(())
}

fn read(dir: &Path, thread: &str) -> Result<String> {
    match std::fs::read(file(dir, thread, "jsonl")?) {
        Ok(bytes) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e.into()),
    }
}

fn delete(dir: &Path, thread: &str) -> Result<()> {
    for extension in ["json", "jsonl"] {
        match std::fs::remove_file(file(dir, thread, extension)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
            _ => {}
        }
    }
    Ok(())
}

/// The workspace's folder for what its agents did.
pub(super) fn folder<R: Runtime>(
    window: &WebviewWindow<R>,
    registry: &WindowRegistry,
    paths: &AppPaths,
) -> Result<PathBuf> {
    registry
        .workspace_id(window.label())
        .and_then(|id| storage_dir(&paths.data_dir, &id))
        .map(|dir| dir.join("agents"))
        .ok_or_else(|| Error::invalid("this window has no workspace storage"))
}

#[tauri::command]
pub async fn transcript_list<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
) -> Result<Vec<Thread>> {
    let dir = folder(&window, &registry, &paths)?;
    blocking(move || Ok(list(&dir))).await
}

#[tauri::command]
pub async fn transcript_write_meta<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
    thread: String,
    meta: Value,
) -> Result<()> {
    let path = file(&folder(&window, &registry, &paths)?, &thread, "json")?;
    blocking(move || atomic_write(&path, meta.to_string().as_bytes())).await
}

#[tauri::command]
pub async fn transcript_append<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
    thread: String,
    lines: String,
) -> Result<()> {
    let dir = folder(&window, &registry, &paths)?;
    blocking(move || append(&dir, &thread, &lines)).await
}

#[tauri::command]
pub async fn transcript_read<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
    thread: String,
) -> Result<String> {
    let dir = folder(&window, &registry, &paths)?;
    blocking(move || read(&dir, &thread)).await
}

#[tauri::command]
pub async fn transcript_delete<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
    thread: String,
) -> Result<()> {
    let dir = folder(&window, &registry, &paths)?;
    blocking(move || delete(&dir, &thread)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn threads_are_listed_added_to_and_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path().join("agents");
        assert!(list(&dir).is_empty());
        assert_eq!(read(&dir, "t1").unwrap(), "");
        append(&dir, "t1", "{\"a\":1}").unwrap();
        append(&dir, "t1", "{\"a\":2}\n{\"a\":3}\n").unwrap();
        assert_eq!(
            read(&dir, "t1").unwrap(),
            "{\"a\":1}\n{\"a\":2}\n{\"a\":3}\n"
        );
        atomic_write(&file(&dir, "t1", "json").unwrap(), b"{\"title\":\"One\"}").unwrap();
        std::fs::write(dir.join("broken.json"), "{").unwrap();
        assert_eq!(
            list(&dir),
            [Thread {
                id: "t1".into(),
                meta: json!({ "title": "One" })
            }]
        );
        delete(&dir, "t1").unwrap();
        delete(&dir, "t1").unwrap();
        assert!(list(&dir).is_empty());
        assert_eq!(read(&dir, "t1").unwrap(), "");
    }

    #[test]
    fn a_line_cut_short_costs_only_itself() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("t.jsonl"), "{\"a\":1}\n{\"a\":").unwrap();
        append(dir.path(), "t", "{\"a\":3}").unwrap();
        assert_eq!(
            read(dir.path(), "t").unwrap(),
            "{\"a\":1}\n{\"a\":\n{\"a\":3}\n"
        );
    }

    #[test]
    fn lines_that_fail_half_way_are_not_there_twice_after_a_second_try() {
        let dir = tempfile::tempdir().unwrap();
        append(dir.path(), "t", "{\"a\":1}").unwrap();
        append_with(dir.path(), "t", "{\"a\":2}\n{\"a\":3}", |file, out| {
            file.write_all(&out[..10])?;
            Err(std::io::ErrorKind::StorageFull.into())
        })
        .unwrap_err();
        assert_eq!(read(dir.path(), "t").unwrap(), "{\"a\":1}\n");
        append(dir.path(), "t", "{\"a\":2}\n{\"a\":3}").unwrap();
        assert_eq!(
            read(dir.path(), "t").unwrap(),
            "{\"a\":1}\n{\"a\":2}\n{\"a\":3}\n"
        );
    }

    #[test]
    fn ids_stay_in_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        for id in ["../t", "", "a/b", "a.b"] {
            assert_eq!(append(dir.path(), id, "x").unwrap_err().code, "EINVAL");
        }
    }
}
