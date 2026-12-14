//! The app's own state on disk, `<data>/state.json`: the recently opened
//! folders and files, the windows to reopen at the next launch, whether the
//! first-run setup (importing from VS Code) was done, and what the workbench
//! keeps for every window (`workbench`, by `src/workbench/session/appState.ts`).
//!
//! Keys this build does not know are kept as they are, so an older build does
//! not drop what a newer one wrote. Writes are atomic.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter, State, WebviewWindow};

use super::fs::atomic_write;

/// As in VS Code.
const MAX_RECENT: usize = 500;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RecentKind {
    Folder,
    File,
    /// A `.code-workspace` file.
    Workspace,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Recent {
    pub path: String,
    pub kind: RecentKind,
}

/// A window's frame, in logical pixels.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct WindowBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// What it takes to reopen a window as it was.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowSession {
    /// Names the window's storage and backups.
    pub workspace_id: String,
    /// Its folder or file; none for an empty window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<Recent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bounds: Option<WindowBounds>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub maximized: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fullscreen: bool,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppState {
    #[serde(default)]
    recently_opened: Vec<Recent>,
    /// The open windows, the last focused last; kept current, so a crash or
    /// a quit the app cannot intercept still reopens them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    opened_windows: Vec<WindowSession>,
    /// The last window closed when no other was open (VS Code reopens it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_active_window: Option<WindowSession>,
    /// The first-run setup was finished or set aside.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    first_run_completed: bool,
    /// What the workbench keeps for every window, as it gave it.
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    workbench: Map<String, Value>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

pub struct StateStore {
    path: PathBuf,
    state: Mutex<AppState>,
    /// A window of this run already offered the first-run setup.
    first_run_claimed: AtomicBool,
}

impl StateStore {
    /// Reads the state file. A missing file is an empty state; an unreadable
    /// one is set aside as `state.json.bad` and replaced.
    pub fn load(path: PathBuf) -> Self {
        let state = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|err| {
                log::error!("{} is not valid ({err}); starting afresh", path.display());
                let _ = std::fs::rename(&path, path.with_extension("json.bad"));
                AppState::default()
            }),
            Err(_) => AppState::default(),
        };
        Self {
            path,
            state: Mutex::new(state),
            first_run_claimed: AtomicBool::new(false),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, AppState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn save(&self, state: &AppState) {
        let result = serde_json::to_vec_pretty(state)
            .map_err(|e| e.to_string())
            .and_then(|bytes| atomic_write(&self.path, &bytes).map_err(|e| e.to_string()));
        if let Err(err) = result {
            log::error!("cannot write {}: {err}", self.path.display());
        }
    }

    pub fn recent(&self) -> Vec<Recent> {
        self.lock().recently_opened.clone()
    }

    /// Puts `path` first in the list. Returns whether that changed it.
    pub fn add_recent(&self, path: &Path, kind: RecentKind) -> bool {
        let path = path.to_string_lossy().into_owned();
        let mut state = self.lock();
        if state
            .recently_opened
            .first()
            .is_some_and(|r| r.path == path && r.kind == kind)
        {
            return false;
        }
        state.recently_opened.retain(|r| r.path != path);
        state.recently_opened.insert(0, Recent { path, kind });
        state.recently_opened.truncate(MAX_RECENT);
        self.save(&state);
        true
    }

    pub fn remove_recent(&self, path: &str) {
        let mut state = self.lock();
        let before = state.recently_opened.len();
        state.recently_opened.retain(|r| r.path != path);
        if state.recently_opened.len() != before {
            self.save(&state);
        }
    }

    /// The windows open at the end of the last session, and the last one closed.
    pub fn windows(&self) -> (Vec<WindowSession>, Option<WindowSession>) {
        let state = self.lock();
        (
            state.opened_windows.clone(),
            state.last_active_window.clone(),
        )
    }

    /// Records the open windows; `last_active`, if given, replaces the last closed one.
    pub fn set_windows(&self, opened: Vec<WindowSession>, last_active: Option<WindowSession>) {
        let mut state = self.lock();
        let unchanged = state.opened_windows == opened
            && (last_active.is_none() || state.last_active_window == last_active);
        if unchanged {
            return;
        }
        state.opened_windows = opened;
        if last_active.is_some() {
            state.last_active_window = last_active;
        }
        self.save(&state);
    }

    /// Whether this window should offer the first-run setup: only one window
    /// per run, and only until it is done.
    pub fn claim_first_run(&self) -> bool {
        !self.lock().first_run_completed && !self.first_run_claimed.swap(true, Ordering::SeqCst)
    }

    pub fn complete_first_run(&self) {
        let mut state = self.lock();
        if !state.first_run_completed {
            state.first_run_completed = true;
            self.save(&state);
        }
    }

    /// What the workbench keeps for every window.
    pub fn workbench(&self) -> Map<String, Value> {
        self.lock().workbench.clone()
    }

    /// Keeps `value` for the workbench; null takes it away. Returns whether
    /// that changed anything.
    pub fn set_workbench(&self, key: &str, value: Value) -> bool {
        let mut state = self.lock();
        let before = state.workbench.get(key).unwrap_or(&Value::Null);
        if *before == value {
            return false;
        }
        if value.is_null() {
            state.workbench.remove(key);
        } else {
            state.workbench.insert(key.into(), value);
        }
        self.save(&state);
        true
    }

    pub fn clear_recent(&self) {
        let mut state = self.lock();
        state.recently_opened.clear();
        self.save(&state);
    }
}

/// True for the one window that should offer the first-run setup.
#[tauri::command]
pub fn first_run_claim(store: State<'_, StateStore>) -> bool {
    store.claim_first_run()
}

#[tauri::command]
pub fn first_run_complete(store: State<'_, StateStore>) {
    store.complete_first_run();
}

#[tauri::command]
pub fn recent_list(store: State<'_, StateStore>) -> Vec<Recent> {
    store.recent()
}

const CHANGED_EVENT: &str = "app-state-changed";

/// Tells every window of a change. The one that made it knows its own.
#[derive(Clone, Serialize)]
struct Changed {
    window: String,
    key: String,
    value: Value,
}

#[tauri::command]
pub fn app_state_read(store: State<'_, StateStore>) -> Map<String, Value> {
    store.workbench()
}

#[tauri::command]
pub fn app_state_write(
    app: AppHandle,
    window: WebviewWindow,
    store: State<'_, StateStore>,
    key: String,
    value: Value,
) {
    if store.set_workbench(&key, value.clone()) {
        let window = window.label().to_owned();
        let _ = app.emit(CHANGED_EVENT, Changed { window, key, value });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recent_entries_move_to_the_front_once() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("state.json");
        let store = StateStore::load(file.clone());
        store.add_recent(Path::new("/a"), RecentKind::Folder);
        store.add_recent(Path::new("/b"), RecentKind::File);
        store.add_recent(Path::new("/a"), RecentKind::Folder);
        let paths: Vec<_> = store.recent().into_iter().map(|r| r.path).collect();
        assert_eq!(paths, vec!["/a", "/b"]);

        let reloaded = StateStore::load(file);
        assert_eq!(reloaded.recent(), store.recent());
        reloaded.remove_recent("/a");
        assert_eq!(reloaded.recent().len(), 1);
        reloaded.clear_recent();
        assert!(reloaded.recent().is_empty());
    }

    #[test]
    fn unknown_keys_survive_a_save() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("state.json");
        std::fs::write(&file, r#"{"windows":[{"x":1}],"recentlyOpened":[]}"#).unwrap();
        let store = StateStore::load(file.clone());
        store.add_recent(Path::new("/a"), RecentKind::Folder);
        let saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(saved["windows"][0]["x"], 1);
        assert_eq!(saved["recentlyOpened"][0]["path"], "/a");
    }

    #[test]
    fn what_the_workbench_keeps_is_readable_and_can_be_taken_away() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("state.json");
        let store = StateStore::load(file.clone());
        let commands = serde_json::json!(["a", "b"]);
        assert!(store.set_workbench("recentCommands", commands.clone()));
        assert!(!store.set_workbench("recentCommands", commands.clone()));
        let saved = std::fs::read_to_string(&file).unwrap();
        assert!(saved.contains("\"workbench\": {\n    \"recentCommands\": [\n"));

        let reloaded = StateStore::load(file.clone());
        assert_eq!(reloaded.workbench()["recentCommands"], commands);
        assert!(reloaded.set_workbench("recentCommands", Value::Null));
        assert!(!reloaded.set_workbench("recentCommands", Value::Null));
        assert!(StateStore::load(file).workbench().is_empty());
    }

    #[test]
    fn windows_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("state.json");
        let store = StateStore::load(file.clone());
        let window = WindowSession {
            workspace_id: "abc".into(),
            target: Some(Recent {
                path: "/a".into(),
                kind: RecentKind::Folder,
            }),
            bounds: Some(WindowBounds {
                x: 10.0,
                y: 20.0,
                width: 800.0,
                height: 600.0,
            }),
            maximized: false,
            fullscreen: true,
        };
        store.set_windows(vec![window.clone()], None);
        store.set_windows(vec![], Some(window.clone()));
        let reloaded = StateStore::load(file);
        assert_eq!(reloaded.windows(), (vec![], Some(window)));
    }

    #[test]
    fn first_run_is_offered_once_until_completed() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("state.json");
        let store = StateStore::load(file.clone());
        assert!(store.claim_first_run());
        // Another window of the same run does not offer it again.
        assert!(!store.claim_first_run());
        // A new run offers it again until it is completed.
        let store = StateStore::load(file.clone());
        assert!(store.claim_first_run());
        store.complete_first_run();
        let saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(saved["firstRunCompleted"], true);
        assert!(!StateStore::load(file).claim_first_run());
    }

    #[test]
    fn a_corrupt_file_is_set_aside() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("state.json");
        std::fs::write(&file, "{not json").unwrap();
        let store = StateStore::load(file.clone());
        assert!(store.recent().is_empty());
        assert!(dir.path().join("state.json.bad").exists());
    }
}
