//! Handoffs (SRS HAR-10): summaries that one agent wrote for another, in the
//! workspace's storage as `agents/handoffs/<id>.md`. They are plain Markdown,
//! for the user to read and change; `src/agent-host/handoffs.ts` writes them.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{Runtime, State, WebviewWindow};

use super::error::{Error, Result};
use super::fs::{atomic_write, blocking};
use super::paths::AppPaths;
use super::session::safe_id;
use super::transcripts;
use crate::workspace_windows::WindowRegistry;

#[derive(Debug, PartialEq, Serialize)]
pub struct Handoff {
    pub id: String,
    pub path: PathBuf,
    pub text: String,
}

fn file(dir: &Path, id: &str) -> Result<PathBuf> {
    let id = safe_id(id).ok_or_else(|| Error::invalid("bad handoff id"))?;
    Ok(dir.join(format!("{id}.md")))
}

fn list(dir: &Path) -> Vec<Handoff> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            let id = safe_id(name.strip_suffix(".md")?)?.to_owned();
            let text = String::from_utf8_lossy(&std::fs::read(&path).ok()?).into_owned();
            Some(Handoff { id, path, text })
        })
        .collect()
}

fn write(dir: &Path, id: &str, text: &str) -> Result<PathBuf> {
    let path = file(dir, id)?;
    atomic_write(&path, text.as_bytes())?;
    Ok(path)
}

fn delete(dir: &Path, id: &str) -> Result<()> {
    match std::fs::remove_file(file(dir, id)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

fn folder<R: Runtime>(
    window: &WebviewWindow<R>,
    registry: &WindowRegistry,
    paths: &AppPaths,
) -> Result<PathBuf> {
    Ok(transcripts::folder(window, registry, paths)?.join("handoffs"))
}

#[tauri::command]
pub async fn handoff_list<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
) -> Result<Vec<Handoff>> {
    let dir = folder(&window, &registry, &paths)?;
    blocking(move || Ok(list(&dir))).await
}

/// Returns where it was written.
#[tauri::command]
pub async fn handoff_write<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
    id: String,
    text: String,
) -> Result<PathBuf> {
    let dir = folder(&window, &registry, &paths)?;
    blocking(move || write(&dir, &id, &text)).await
}

#[tauri::command]
pub async fn handoff_delete<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
    id: String,
) -> Result<()> {
    let dir = folder(&window, &registry, &paths)?;
    blocking(move || delete(&dir, &id)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn handoffs_are_files_that_are_written_listed_and_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path().join("handoffs");
        assert!(list(&dir).is_empty());
        let path = write(&dir, "fix-1", "# Fix\n").unwrap();
        write(&dir, "fix-1", "# Fixed\n").unwrap();
        std::fs::write(dir.join("notes.txt"), "no handoff").unwrap();
        assert_eq!(
            list(&dir),
            [Handoff {
                id: "fix-1".into(),
                path,
                text: "# Fixed\n".into()
            }]
        );
        delete(&dir, "fix-1").unwrap();
        delete(&dir, "fix-1").unwrap();
        assert!(list(&dir).is_empty());
        for id in ["../t", "", "a/b", "a.b"] {
            assert_eq!(write(&dir, id, "x").unwrap_err().code, "EINVAL");
            assert_eq!(delete(&dir, id).unwrap_err().code, "EINVAL");
        }
    }
}
