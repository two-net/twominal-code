//! What survives a restart (SRS WB-16): each workspace's saved interface
//! state, hot-exit backups of unsaved editors, and the handshake that lets
//! every window save before the app quits.
//!
//! - `<data>/workspaceStorage/<id>/state.json`: the workbench's state for one
//!   folder, file or empty window. Agent transcripts are next to it, in
//!   `agents/` (see `transcripts`).
//! - `<data>/backups/<id>/<hash>`: one unsaved editor; a first line of JSON
//!   (`{"key", "meta"}`) and then its text.
//!
//! `<id>` is a hash of the workspace's path, or `empty-…` for an empty window.
//! Commands act on the calling window's own workspace.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};

use super::fs::{atomic_write, blocking, is_temporary, Temporary};
use super::paths::AppPaths;
use crate::launch;
use crate::workspace_windows::WindowRegistry;

/// The event that asks a window to save before the app quits.
const BEFORE_QUIT_EVENT: &str = "before-quit";
/// How long a window has to answer that it got the event; one that answers
/// may take as long as it needs (it may be asking about unsaved files).
const QUIT_ACK_TIMEOUT: Duration = Duration::from_secs(3);

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

/// The storage id of a folder or file.
pub fn workspace_id(path: &Path) -> String {
    format!("{:016x}", fnv1a(path.to_string_lossy().as_bytes()))
}

/// What the storage ids of empty windows begin with.
const EMPTY: &str = "empty-";

/// A new storage id for an empty window.
pub fn empty_workspace_id() -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or_default();
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let seed = format!("{nanos}-{}-{n}", std::process::id());
    format!("{EMPTY}{:016x}", fnv1a(seed.as_bytes()))
}

/// Keeps an id to one path segment, whatever the webview or a file says.
pub fn safe_id(id: &str) -> Option<&str> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    ok.then_some(id)
}

/// The folder for what the app keeps about one workspace.
pub fn storage_dir(data_dir: &Path, id: &str) -> Option<PathBuf> {
    Some(data_dir.join("workspaceStorage").join(safe_id(id)?))
}

fn storage_file(data_dir: &Path, id: &str) -> Option<PathBuf> {
    Some(storage_dir(data_dir, id)?.join("state.json"))
}

fn backup_dir(data_dir: &Path, id: &str) -> Option<PathBuf> {
    Some(data_dir.join("backups").join(safe_id(id)?))
}

fn backup_file(dir: &Path, key: &str) -> PathBuf {
    dir.join(format!("{:016x}", fnv1a(key.as_bytes())))
}

/// Whether a file has the name that `backup_file` gives.
fn is_backup(entry: &std::fs::DirEntry) -> bool {
    let name = entry.file_name();
    let name = name.to_string_lossy();
    name.len() == 16 && name.bytes().all(|b| b.is_ascii_hexdigit())
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct Backup {
    pub key: String,
    pub meta: Value,
    pub content: String,
}

/// Keeps a backup as it comes: one line of JSON with its key and what else is
/// known of it, and then the text.
pub fn write_backup(dir: &Path, backup: &[u8]) -> std::io::Result<()> {
    let head = backup.split(|byte| *byte == b'\n').next().unwrap_or(backup);
    let head: Value = serde_json::from_slice(head)?;
    let key = head["key"]
        .as_str()
        .ok_or_else(|| std::io::Error::other("the backup does not say of what it is"))?;
    atomic_write(&backup_file(dir, key), backup).map_err(std::io::Error::other)
}

fn read_backup(path: &Path) -> std::io::Result<Backup> {
    let text = std::fs::read_to_string(path)?;
    let parse = || {
        let (header, content) = text.split_once('\n')?;
        let header: Value = serde_json::from_str(header).ok()?;
        Some(Backup {
            key: header["key"].as_str()?.to_owned(),
            meta: header["meta"].clone(),
            content: content.to_owned(),
        })
    };
    parse().ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidData, "it is damaged"))
}

/// The backups of a window. What a run that ended in the middle of writing one
/// left behind goes. One that says nothing is put aside, so that it does not
/// bring the window back each time.
pub fn read_backups(dir: &Path) -> Vec<Backup> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut backups: Vec<Backup> = entries
        .flatten()
        .filter(|e| {
            if is_temporary(&e.file_name().to_string_lossy()) == Some(Temporary::LeftOver) {
                let _ = std::fs::remove_file(e.path());
            }
            is_backup(e)
        })
        .filter_map(|e| match read_backup(&e.path()) {
            Ok(backup) => Some(backup),
            Err(err) => {
                log::error!("cannot read the backup {}: {err}", e.path().display());
                if err.kind() == std::io::ErrorKind::InvalidData {
                    let _ = std::fs::rename(e.path(), e.path().with_extension("bad"));
                }
                None
            }
        })
        .collect();
    backups.sort_by(|a, b| a.key.cmp(&b.key));
    backups
}

pub fn delete_backup(dir: &Path, key: &str) -> std::io::Result<()> {
    match std::fs::remove_file(backup_file(dir, key)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => {
            // An empty folder goes too, so it does not mark the workspace as having backups.
            let _ = std::fs::remove_dir(dir);
            Ok(())
        }
    }
}

/// Whether a storage id has unsaved work worth reopening its window for.
pub fn has_backups(data_dir: &Path, id: &str) -> bool {
    backup_dir(data_dir, id)
        .and_then(|dir| std::fs::read_dir(dir).ok())
        .is_some_and(|entries| entries.flatten().any(|e| is_backup(&e)))
}

/// The empty windows that have unsaved work in them. Nothing else than their
/// storage ids tells of them.
pub fn empty_windows_with_backups(data_dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(data_dir.join("backups")) else {
        return Vec::new();
    };
    let mut ids: Vec<String> = entries
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|id| id.starts_with(EMPTY) && has_backups(data_dir, id))
        .collect();
    ids.sort();
    ids
}

/// Gives a window's backups to a new, empty one and returns its storage id:
/// for a folder that is gone. If it comes back, the rest is still there.
pub fn move_backups_to_empty(data_dir: &Path, from: &str) -> std::io::Result<String> {
    let id = empty_workspace_id();
    let invalid = || std::io::Error::other("bad storage id");
    let source = backup_dir(data_dir, from).ok_or_else(invalid)?;
    std::fs::rename(source, backup_dir(data_dir, &id).ok_or_else(invalid)?)?;
    Ok(id)
}

/// Moves a window's storage and backups to another id, when it turns into a
/// workspace (Add Folder, Save Workspace As): its layout, editors and unsaved
/// changes go with it. Nothing already stored under `to` is replaced.
pub fn migrate(data_dir: &Path, from: &str, to: &str) -> std::io::Result<()> {
    if from == to {
        return Ok(());
    }
    let pairs = [
        (storage_dir(data_dir, from), storage_dir(data_dir, to)),
        (backup_dir(data_dir, from), backup_dir(data_dir, to)),
    ];
    for (source, target) in pairs {
        let (Some(source), Some(target)) = (source, target) else {
            continue;
        };
        if !source.exists() || target.exists() {
            continue;
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::rename(&source, &target)?;
    }
    Ok(())
}

// ---- Commands for the calling window's workspace ----

fn window_paths<R: Runtime>(
    window: &WebviewWindow<R>,
    registry: &WindowRegistry,
    paths: &AppPaths,
) -> Result<(String, PathBuf), String> {
    let id = registry
        .workspace_id(window.label())
        .ok_or_else(|| "this window has no workspace storage".to_owned())?;
    Ok((id, paths.data_dir.clone()))
}

#[tauri::command]
pub async fn workspace_state_read<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
) -> Result<Option<Value>, String> {
    let (id, data) = window_paths(&window, &registry, &paths)?;
    let Some(file) = storage_file(&data, &id) else {
        return Ok(None);
    };
    blocking(move || {
        let bytes = std::fs::read(&file).ok();
        Ok(bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok()))
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn workspace_state_write<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
    state: Value,
) -> Result<(), String> {
    let (id, data) = window_paths(&window, &registry, &paths)?;
    let file = storage_file(&data, &id).ok_or("bad storage id")?;
    let bytes = serde_json::to_vec(&state).map_err(|e| e.to_string())?;
    blocking(move || atomic_write(&file, &bytes))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backup_write<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
    request: Request<'_>,
) -> Result<(), String> {
    let InvokeBody::Raw(backup) = request.body() else {
        return Err("a backup is bytes".into());
    };
    let (id, data) = window_paths(&window, &registry, &paths)?;
    let dir = backup_dir(&data, &id).ok_or("bad storage id")?;
    let backup = backup.clone();
    blocking(move || Ok(write_backup(&dir, &backup)?))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backup_delete<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
    key: String,
) -> Result<(), String> {
    let (id, data) = window_paths(&window, &registry, &paths)?;
    let dir = backup_dir(&data, &id).ok_or("bad storage id")?;
    blocking(move || Ok(delete_backup(&dir, &key)?))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn backup_list<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
) -> Result<Vec<Backup>, String> {
    let (id, data) = window_paths(&window, &registry, &paths)?;
    let Some(dir) = backup_dir(&data, &id) else {
        return Ok(Vec::new());
    };
    blocking(move || Ok(read_backups(&dir)))
        .await
        .map_err(|e| e.to_string())
}

// ---- User settings the app needs before any window starts ----

/// Drops `//` and `/* */` comments and trailing commas, so settings.json
/// (JSONC) reads as JSON.
pub fn strip_jsonc(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '"' {
            out.push(c);
            i += 1;
            while i < chars.len() {
                out.push(chars[i]);
                if chars[i] == '\\' && i + 1 < chars.len() {
                    out.push(chars[i + 1]);
                    i += 2;
                    continue;
                }
                i += 1;
                if chars[i - 1] == '"' {
                    break;
                }
            }
        } else if c == '/' && chars.get(i + 1) == Some(&'/') {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
        } else if c == '/' && chars.get(i + 1) == Some(&'*') {
            i += 2;
            while i < chars.len() && !(chars[i] == '*' && chars.get(i + 1) == Some(&'/')) {
                i += 1;
            }
            i += 2;
        } else if c == ',' {
            // A comma before a closing bracket is dropped.
            let next = chars[i + 1..].iter().copied().find(|c| !c.is_whitespace());
            if !matches!(next, Some('}') | Some(']')) {
                out.push(c);
            }
            i += 1;
        } else {
            out.push(c);
            i += 1;
        }
    }
    out
}

/// A value from the user's settings.json ("window.restoreWindows"), if set.
pub fn user_setting(paths: &AppPaths, key: &str) -> Option<Value> {
    let text = std::fs::read_to_string(paths.user_dir.join("settings.json")).ok()?;
    let settings: Value = serde_json::from_str(&strip_jsonc(&text)).ok()?;
    if let Some(value) = settings.get(key) {
        return Some(value.clone());
    }
    // A nested form, { "window": { "restoreWindows": … } }, means the same.
    key.split('.')
        .try_fold(&settings, |node, part| node.get(part))
        .cloned()
}

// ---- Quitting ----

#[derive(Default)]
struct QuitState {
    in_progress: bool,
    /// Windows that have not answered yet.
    waiting: HashSet<String>,
    /// Windows that said they got the request.
    acked: HashSet<String>,
    /// A window was asked about unsaved files and the user cancelled.
    cancelled: bool,
    /// The app is exiting: closing windows no longer changes the session.
    exiting: bool,
}

#[derive(Default)]
pub struct Quit {
    state: Mutex<QuitState>,
    changed: Condvar,
}

impl Quit {
    fn lock(&self) -> std::sync::MutexGuard<'_, QuitState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn exiting(&self) -> bool {
        self.lock().exiting
    }

    pub fn set_exiting(&self) {
        self.lock().exiting = true;
    }

    /// The page of a window ended, so it does not answer any more.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn page_ended(&self, label: &str) {
        self.lock().waiting.remove(label);
        self.changed.notify_all();
    }
}

/// Asks every window to save its state and backups (and, with hot exit off,
/// about unsaved files), then exits unless one cancelled.
pub fn request_quit<R: Runtime>(app: &AppHandle<R>) {
    leave(app, None, |app| app.exit(0));
}

/// Does what `request_quit` does and ends with `then`. `except` is a window
/// that cannot answer: its workbench has not started, so it has nothing to
/// save either.
fn leave<R: Runtime>(
    app: &AppHandle<R>,
    except: Option<&str>,
    then: impl FnOnce(&AppHandle<R>) + Send + 'static,
) {
    let quit = app.state::<Quit>();
    let mut labels: Vec<String> = app.state::<WindowRegistry>().ready_labels();
    labels.retain(|label| Some(label.as_str()) != except);
    {
        let mut state = quit.lock();
        if state.in_progress || state.exiting {
            return;
        }
        state.in_progress = true;
        state.cancelled = false;
        state.waiting = labels.iter().cloned().collect();
        state.acked.clear();
    }
    for label in &labels {
        if let Err(err) = app.emit_to(
            tauri::EventTarget::webview_window(label),
            BEFORE_QUIT_EVENT,
            (),
        ) {
            log::error!("cannot ask {label} to save: {err}");
            quit.lock().waiting.remove(label);
        }
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let quit = app.state::<Quit>();
        let deadline = Instant::now() + QUIT_ACK_TIMEOUT;
        let mut state = quit.lock();
        loop {
            let unacked: Vec<String> = state
                .waiting
                .iter()
                .filter(|l| !state.acked.contains(*l))
                .cloned()
                .collect();
            if state.waiting.is_empty() {
                break;
            }
            let now = Instant::now();
            if now >= deadline && !unacked.is_empty() {
                log::warn!("quitting without an answer from {}", unacked.join(", "));
                if state.waiting.len() == unacked.len() {
                    break;
                }
                // Keep waiting for the windows that answered.
                for label in unacked {
                    state.waiting.remove(&label);
                }
                continue;
            }
            let timeout = if unacked.is_empty() {
                Duration::from_secs(3600)
            } else {
                deadline.saturating_duration_since(now)
            };
            state = quit
                .changed
                .wait_timeout(state, timeout)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        state.in_progress = false;
        if state.cancelled {
            log::info!("quit cancelled");
            return;
        }
        state.exiting = true;
        drop(state);
        crate::workspace_windows::persist_session(&app);
        then(&app);
    });
}

/// Starts over in safe mode (SRS EXT-14), for a window that cannot start.
/// The session brings the windows back, so the new run gets no paths.
#[tauri::command]
pub fn restart_safe_mode<R: Runtime>(app: AppHandle<R>, window: WebviewWindow<R>) {
    log::info!("restarting in safe mode");
    leave(&app, Some(window.label()), |app| {
        let handle = app.clone();
        let restarting = app.run_on_main_thread(move || {
            launch::restart(&handle, &[launch::DISABLE_EXTENSIONS]);
        });
        if let Err(err) = restarting {
            log::error!("cannot restart in safe mode: {err}");
        }
    });
}

#[tauri::command]
pub fn app_quit<R: Runtime>(app: AppHandle<R>) {
    request_quit(&app);
}

/// The window got the quit request and is saving.
#[tauri::command]
pub fn quit_ack<R: Runtime>(window: WebviewWindow<R>, quit: State<'_, Quit>) {
    quit.lock().acked.insert(window.label().to_owned());
    quit.changed.notify_all();
}

/// The window is done: `proceed` is false if the user cancelled.
#[tauri::command]
pub fn quit_reply<R: Runtime>(window: WebviewWindow<R>, quit: State<'_, Quit>, proceed: bool) {
    let mut state = quit.lock();
    state.waiting.remove(window.label());
    if !proceed {
        state.cancelled = true;
    }
    drop(state);
    quit.changed.notify_all();
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn migrate_moves_storage_and_backups() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let state = storage_file(data, "old").unwrap();
        std::fs::create_dir_all(state.parent().unwrap()).unwrap();
        std::fs::write(&state, "{}").unwrap();
        let backups = backup_dir(data, "old").unwrap();
        std::fs::create_dir_all(&backups).unwrap();
        std::fs::write(backups.join("0123456789abcdef"), "1").unwrap();
        // Something already stored for the new id stays as it is.
        let kept = storage_file(data, "kept").unwrap();
        std::fs::create_dir_all(kept.parent().unwrap()).unwrap();
        std::fs::write(&kept, "kept").unwrap();

        migrate(data, "old", "new").unwrap();
        assert_eq!(
            std::fs::read_to_string(storage_file(data, "new").unwrap()).unwrap(),
            "{}"
        );
        assert!(has_backups(data, "new"));
        assert!(!state.exists() && !backups.exists());

        let other = storage_file(data, "other").unwrap();
        std::fs::create_dir_all(other.parent().unwrap()).unwrap();
        std::fs::write(&other, "other").unwrap();
        migrate(data, "other", "kept").unwrap();
        assert_eq!(std::fs::read_to_string(&kept).unwrap(), "kept");
        assert!(other.exists());
        // Missing or unsafe ids do nothing.
        migrate(data, "absent", "new2").unwrap();
        migrate(data, "../x", "new3").unwrap();
    }

    #[test]
    fn ids_are_stable_and_safe() {
        assert_eq!(
            workspace_id(Path::new("/a/b")),
            workspace_id(Path::new("/a/b"))
        );
        assert_ne!(
            workspace_id(Path::new("/a/b")),
            workspace_id(Path::new("/a/c"))
        );
        assert!(safe_id(&workspace_id(Path::new("/x"))).is_some());
        assert!(safe_id(&empty_workspace_id()).is_some());
        assert_ne!(empty_workspace_id(), empty_workspace_id());
        assert!(safe_id("../etc").is_none());
        assert!(safe_id("").is_none());
    }

    /// As the webview sends it.
    fn bytes(backup: &Backup) -> Vec<u8> {
        let head = json!({ "key": backup.key, "meta": backup.meta });
        format!("{head}\n{}", backup.content).into_bytes()
    }

    #[test]
    fn backups_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let backups = dir.path().join("backups").join("abc");
        let one = Backup {
            key: "file:///a.txt".into(),
            meta: json!({ "path": "/a.txt", "eol": "\n" }),
            content: "line one\r\nline two\n\n\u{1F600}".into(),
        };
        let two = Backup {
            key: "untitled:Untitled-1".into(),
            meta: json!({ "untitled": "Untitled-1" }),
            content: String::new(),
        };
        write_backup(&backups, &bytes(&one)).unwrap();
        write_backup(&backups, &bytes(&two)).unwrap();
        assert_eq!(read_backups(&backups)[0], one);
        // A newer backup of the same editor replaces the older.
        let one = Backup {
            content: "changed".into(),
            ..one
        };
        write_backup(&backups, &bytes(&one)).unwrap();
        assert_eq!(read_backups(&backups), vec![one, two]);
        // What is no backup is not kept.
        for other in [&b""[..], b"text", b"{}\ntext", b"{\"key\":1}\ntext"] {
            assert!(write_backup(&backups, other).is_err());
        }
        assert_eq!(read_backups(&backups).len(), 2);
        assert!(has_backups(dir.path(), "abc"));

        delete_backup(&backups, "file:///a.txt").unwrap();
        delete_backup(&backups, "file:///a.txt").unwrap();
        assert_eq!(read_backups(&backups).len(), 1);
        delete_backup(&backups, "untitled:Untitled-1").unwrap();
        assert!(!has_backups(dir.path(), "abc"));
        assert!(!backups.exists());
    }

    #[test]
    fn half_a_backup_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let backups = dir.path().join("backups").join("abc");
        std::fs::create_dir_all(&backups).unwrap();
        // The run ended before it got its name.
        let left = backups.join("0123456789abcdef.tmp-0-7");
        std::fs::write(&left, "{\"key\":\"file:///a").unwrap();
        assert!(!has_backups(dir.path(), "abc"));
        // One of this run is still being written.
        let ours = backups.join(format!("0123456789abcdef.tmp-{}-7", std::process::id()));
        std::fs::write(&ours, "").unwrap();
        assert!(!has_backups(dir.path(), "abc"));
        assert_eq!(read_backups(&backups), vec![]);
        assert!(!left.exists() && ours.exists());
        // One that the disk has damaged is put aside.
        let damaged = backups.join("0123456789abcdef");
        std::fs::write(&damaged, [0; 100]).unwrap();
        assert!(has_backups(dir.path(), "abc"));
        assert_eq!(read_backups(&backups), vec![]);
        assert!(!has_backups(dir.path(), "abc"));
        assert!(damaged.with_extension("bad").exists());
    }

    #[test]
    fn backups_lead_to_their_windows() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        assert!(empty_windows_with_backups(data).is_empty());
        let backup = Backup {
            key: "untitled:Untitled-1".into(),
            meta: json!({ "untitled": "Untitled-1" }),
            content: "text".into(),
        };
        for id in ["empty-2", "empty-1", "0123"] {
            write_backup(&backup_dir(data, id).unwrap(), &bytes(&backup)).unwrap();
        }
        std::fs::create_dir_all(backup_dir(data, "empty-3").unwrap()).unwrap();
        assert_eq!(empty_windows_with_backups(data), ["empty-1", "empty-2"]);
        // The folder of one is gone.
        let state = storage_file(data, "0123").unwrap();
        std::fs::create_dir_all(state.parent().unwrap()).unwrap();
        std::fs::write(&state, "{}").unwrap();
        let id = move_backups_to_empty(data, "0123").unwrap();
        assert!(empty_windows_with_backups(data).contains(&id));
        assert_eq!(read_backups(&backup_dir(data, &id).unwrap()), vec![backup]);
        assert!(!has_backups(data, "0123") && state.exists());
    }

    #[test]
    fn jsonc_reads_as_json() {
        let text = r#"{
            // a comment with "quotes" and a , comma
            "window.restoreWindows": "none", /* block
            comment */
            "a": "// not a comment, \"really\"",
            "list": [1, 2,],
        }"#;
        let value: Value = serde_json::from_str(&strip_jsonc(text)).unwrap();
        assert_eq!(value["window.restoreWindows"], "none");
        assert_eq!(value["a"], "// not a comment, \"really\"");
        assert_eq!(value["list"], json!([1, 2]));
    }

    #[test]
    fn user_settings_flat_or_nested() {
        let dir = tempfile::tempdir().unwrap();
        let paths = AppPaths {
            user_dir: dir.path().to_path_buf(),
            data_dir: dir.path().to_path_buf(),
            log_dir: dir.path().to_path_buf(),
            home_dir: None,
        };
        assert_eq!(user_setting(&paths, "window.restoreWindows"), None);
        std::fs::write(
            dir.path().join("settings.json"),
            r#"{ "window": { "restoreWindows": "one" } }"#,
        )
        .unwrap();
        assert_eq!(
            user_setting(&paths, "window.restoreWindows"),
            Some(json!("one"))
        );
        std::fs::write(
            dir.path().join("settings.json"),
            "{\n  // mine\n  \"window.restoreWindows\": \"folders\",\n}",
        )
        .unwrap();
        assert_eq!(
            user_setting(&paths, "window.restoreWindows"),
            Some(json!("folders"))
        );
    }
}
