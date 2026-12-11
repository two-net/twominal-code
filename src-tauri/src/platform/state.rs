//! The app's own state on disk, `<data>/state.json`: for now the recently
//! opened folders and files.
//!
//! Keys this build does not know are kept as they are, so an older build does
//! not drop what a newer one wrote. Writes are atomic.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Runtime, State};

use super::fs::atomic_write;

/// As in VS Code.
const MAX_RECENT: usize = 500;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RecentKind {
    Folder,
    File,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Recent {
    pub path: String,
    pub kind: RecentKind,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AppState {
    #[serde(default)]
    recently_opened: Vec<Recent>,
    #[serde(flatten)]
    other: Map<String, Value>,
}

pub struct StateStore {
    path: PathBuf,
    state: Mutex<AppState>,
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

    /// Puts `path` first in the list.
    pub fn add_recent(&self, path: &Path, kind: RecentKind) {
        let path = path.to_string_lossy().into_owned();
        let mut state = self.lock();
        if state
            .recently_opened
            .first()
            .is_some_and(|r| r.path == path && r.kind == kind)
        {
            return;
        }
        state.recently_opened.retain(|r| r.path != path);
        state.recently_opened.insert(0, Recent { path, kind });
        state.recently_opened.truncate(MAX_RECENT);
        self.save(&state);
    }

    pub fn remove_recent(&self, path: &str) {
        let mut state = self.lock();
        let before = state.recently_opened.len();
        state.recently_opened.retain(|r| r.path != path);
        if state.recently_opened.len() != before {
            self.save(&state);
        }
    }

    pub fn clear_recent(&self) {
        let mut state = self.lock();
        state.recently_opened.clear();
        self.save(&state);
    }
}

#[tauri::command]
pub fn recent_list(store: State<'_, StateStore>) -> Vec<Recent> {
    store.recent()
}

#[tauri::command]
pub fn recent_add<R: Runtime>(
    app: AppHandle<R>,
    store: State<'_, StateStore>,
    path: PathBuf,
    kind: RecentKind,
) {
    store.add_recent(&path, kind);
    crate::menu::refresh(&app);
}

#[tauri::command]
pub fn recent_remove<R: Runtime>(app: AppHandle<R>, store: State<'_, StateStore>, path: String) {
    store.remove_recent(&path);
    crate::menu::refresh(&app);
}

#[tauri::command]
pub fn recent_clear<R: Runtime>(app: AppHandle<R>, store: State<'_, StateStore>) {
    store.clear_recent();
    crate::menu::refresh(&app);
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
    fn a_corrupt_file_is_set_aside() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("state.json");
        std::fs::write(&file, "{not json").unwrap();
        let store = StateStore::load(file.clone());
        assert!(store.recent().is_empty());
        assert!(dir.path().join("state.json.bad").exists());
    }
}
