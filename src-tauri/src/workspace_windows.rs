//! One window per opened folder or file.
//!
//! This is the receiving end of the `twc` launcher and of File > Open. The
//! registry knows which window shows which path; each window asks for its own
//! target with the `window_context` command when its workbench starts. A
//! window switches to another folder (or to none) by updating its entry and
//! reloading.
//!
//! A file opens in the window whose folder contains it, as in VS Code;
//! otherwise it gets a window of its own. Files for a window whose workbench
//! has not started yet wait in its queue and come with its context.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, Runtime, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

use crate::platform::paths::AppPaths;
use crate::platform::state::{RecentKind, StateStore};

/// The event that asks a running workbench to open files.
const OPEN_FILES_EVENT: &str = "open-files";

/// Which window shows which path, and which window was focused last.
#[derive(Default)]
pub struct WindowRegistry {
    inner: Mutex<Registry>,
}

#[derive(Default)]
struct Registry {
    next_id: u64,
    by_path: HashMap<PathBuf, String>,
    targets: HashMap<String, Target>,
    last_focused: Option<String>,
    /// Windows whose workbench has asked for its context.
    ready: HashSet<String>,
    /// Files to open in a window once it is ready.
    pending: HashMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Target {
    pub path: String,
    pub name: String,
    pub kind: TargetKind,
    pub exists: bool,
}

#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TargetKind {
    Folder,
    File,
}

/// Everything a window's workbench needs to start.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowContext {
    product_name: String,
    version: String,
    os: &'static str,
    label: String,
    target: Option<Target>,
    paths: AppPaths,
    /// Files to open as the workbench starts.
    files_to_open: Vec<String>,
}

impl WindowRegistry {
    fn lock(&self) -> std::sync::MutexGuard<'_, Registry> {
        // A panic while holding the lock leaves plain data behind; keep going.
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn next_label(&self) -> String {
        let mut registry = self.lock();
        registry.next_id += 1;
        format!("w{}", registry.next_id)
    }

    pub fn focused(&self, label: &str) {
        self.lock().last_focused = Some(label.to_owned());
    }

    pub fn last_focused(&self) -> Option<String> {
        self.lock().last_focused.clone()
    }

    pub fn destroyed(&self, label: &str) {
        let mut registry = self.lock();
        registry.by_path.retain(|_, l| l != label);
        registry.targets.remove(label);
        registry.ready.remove(label);
        registry.pending.remove(label);
        if registry.last_focused.as_deref() == Some(label) {
            registry.last_focused = None;
        }
    }

    /// The window whose folder contains `file`.
    fn folder_window_for(&self, file: &Path) -> Option<String> {
        let registry = self.lock();
        registry
            .by_path
            .iter()
            .filter(|(path, label)| {
                file.starts_with(path)
                    && registry
                        .targets
                        .get(*label)
                        .is_some_and(|t| t.kind == TargetKind::Folder)
            })
            // The innermost folder wins.
            .max_by_key(|(path, _)| path.components().count())
            .map(|(_, label)| label.clone())
    }
}

/// Returns this window's start-up information, and marks it ready to be sent
/// files directly.
#[tauri::command]
pub fn window_context<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
) -> WindowContext {
    let label = window.label().to_owned();
    let (target, files_to_open) = {
        let mut inner = registry.lock();
        inner.ready.insert(label.clone());
        (
            inner.targets.get(&label).cloned(),
            inner.pending.remove(&label).unwrap_or_default(),
        )
    };
    WindowContext {
        product_name: app.package_info().name.clone(),
        version: app.package_info().version.to_string(),
        os: std::env::consts::OS,
        label,
        target,
        paths: paths.inner().clone(),
        files_to_open,
    }
}

/// Opens the given folders and files: each folder in its own window, each
/// file in the window of the folder that contains it or in its own.
#[tauri::command]
pub fn open_paths<R: Runtime>(app: AppHandle<R>, paths: Vec<PathBuf>) -> Result<(), String> {
    open(&app, paths).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn new_window<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    open_empty(&app).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn close_window<R: Runtime>(window: WebviewWindow<R>) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

/// What `set_window_folder` did.
#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FolderSwitch {
    /// This window now shows the folder: reload to start over with it.
    Reload,
    /// Another window already shows the folder and was brought to the front.
    Focused,
}

/// Points this window at another folder, or at none (Close Folder).
#[tauri::command]
pub fn set_window_folder<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    path: Option<PathBuf>,
) -> Result<FolderSwitch, String> {
    let registry = app.state::<WindowRegistry>();
    let label = window.label().to_owned();
    let key = path.as_deref().map(canonical);
    if let Some(key) = &key {
        let other = registry.lock().by_path.get(key).cloned();
        if let Some(other) = other.filter(|l| *l != label) {
            if let Some(other) = app.get_webview_window(&other) {
                bring_to_front(&other).map_err(|e| e.to_string())?;
                return Ok(FolderSwitch::Focused);
            }
        }
    }
    let target = path.as_deref().map(describe);
    {
        let mut inner = registry.lock();
        inner.by_path.retain(|_, l| *l != label);
        inner.targets.remove(&label);
        inner.ready.remove(&label);
        if let (Some(key), Some(target)) = (key, &target) {
            inner.by_path.insert(key, label.clone());
            inner.targets.insert(label.clone(), target.clone());
        }
    }
    let title = match &target {
        Some(target) => {
            remember(&app, target);
            window_title(&app, target)
        }
        None => app.package_info().name.clone(),
    };
    window.set_title(&title).map_err(|e| e.to_string())?;
    Ok(FolderSwitch::Reload)
}

/// Opens a window for each path, or focuses the one that already shows it.
/// With no paths, focuses the most recent window or opens an empty one.
pub fn open<R: Runtime>(app: &AppHandle<R>, paths: Vec<PathBuf>) -> tauri::Result<()> {
    if paths.is_empty() {
        return focus_or_open_empty(app);
    }
    // Folders first, so files can land in their windows.
    let (folders, files): (Vec<_>, Vec<_>) = paths.into_iter().partition(|p| p.is_dir());
    for path in folders.into_iter().chain(files) {
        open_path(app, path)?;
    }
    Ok(())
}

/// Opens a new, empty window.
pub fn open_empty<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let label = app.state::<WindowRegistry>().next_label();
    let title = app.package_info().name.clone();
    build_window(app, &label, &title)
}

fn open_path<R: Runtime>(app: &AppHandle<R>, path: PathBuf) -> tauri::Result<()> {
    let registry = app.state::<WindowRegistry>();
    // Same folder reached through `..` or a symlink: same window.
    let key = canonical(&path);

    let existing = registry.lock().by_path.get(&key).cloned();
    if let Some(window) = existing.and_then(|label| app.get_webview_window(&label)) {
        return bring_to_front(&window);
    }

    if !path.is_dir() {
        if let Some(label) = registry.folder_window_for(&key) {
            if let Some(window) = app.get_webview_window(&label) {
                remember(app, &describe(&path));
                send_files(app, &label, vec![key.to_string_lossy().into_owned()])?;
                return bring_to_front(&window);
            }
        }
    }

    let label = registry.next_label();
    let target = describe(&path);
    let title = window_title(app, &target);
    remember(app, &target);
    {
        let mut inner = registry.lock();
        inner.by_path.insert(key.clone(), label.clone());
        inner.targets.insert(label.clone(), target);
    }
    let result = build_window(app, &label, &title);
    if result.is_err() {
        let mut inner = registry.lock();
        inner.by_path.remove(&key);
        inner.targets.remove(&label);
    }
    result
}

/// Sends files to a window's workbench, or queues them until it starts.
fn send_files<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    files: Vec<String>,
) -> tauri::Result<()> {
    let registry = app.state::<WindowRegistry>();
    let mut inner = registry.lock();
    if inner.ready.contains(label) {
        drop(inner);
        app.emit_to(
            tauri::EventTarget::webview_window(label),
            OPEN_FILES_EVENT,
            files,
        )
    } else {
        inner
            .pending
            .entry(label.to_owned())
            .or_default()
            .extend(files);
        Ok(())
    }
}

fn remember<R: Runtime>(app: &AppHandle<R>, target: &Target) {
    if !target.exists {
        return;
    }
    if let Some(store) = app.try_state::<StateStore>() {
        let kind = match target.kind {
            TargetKind::Folder => RecentKind::Folder,
            TargetKind::File => RecentKind::File,
        };
        store.add_recent(Path::new(&target.path), kind);
        crate::menu::refresh(app);
    }
}

fn focus_or_open_empty<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let last = app.state::<WindowRegistry>().last_focused();
    let window = last
        .and_then(|label| app.get_webview_window(&label))
        .or_else(|| app.webview_windows().into_values().next());
    match window {
        Some(window) => bring_to_front(&window),
        None => open_empty(app),
    }
}

fn bring_to_front<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    window.unminimize()?;
    window.show()?;
    window.set_focus()
}

fn build_window<R: Runtime>(app: &AppHandle<R>, label: &str, title: &str) -> tauri::Result<()> {
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(1200.0, 800.0)
        .min_inner_size(640.0, 400.0)
        .build()?;
    window.set_focus()
}

fn window_title<R: Runtime>(app: &AppHandle<R>, target: &Target) -> String {
    format!("{} — {}", target.name, app.package_info().name)
}

fn canonical(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn describe(path: &Path) -> Target {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string());
    Target {
        path: path.display().to_string(),
        name,
        kind: if path.is_dir() {
            TargetKind::Folder
        } else {
            TargetKind::File
        },
        exists: path.exists(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn registry_with(folders: &[(&str, &str)]) -> WindowRegistry {
        let registry = WindowRegistry::default();
        {
            let mut inner = registry.lock();
            for (path, label) in folders {
                inner.by_path.insert(PathBuf::from(path), label.to_string());
                inner.targets.insert(
                    label.to_string(),
                    Target {
                        path: path.to_string(),
                        name: String::new(),
                        kind: TargetKind::Folder,
                        exists: true,
                    },
                );
            }
        }
        registry
    }

    #[test]
    fn a_file_goes_to_the_innermost_folder_window() {
        let registry = registry_with(&[("/work", "w1"), ("/work/app", "w2"), ("/other", "w3")]);
        assert_eq!(
            registry.folder_window_for(Path::new("/work/app/src/main.rs")),
            Some("w2".into())
        );
        assert_eq!(
            registry.folder_window_for(Path::new("/work/README.md")),
            Some("w1".into())
        );
        assert_eq!(
            registry.folder_window_for(Path::new("/elsewhere/a.txt")),
            None
        );
        // A sibling whose name merely starts the same is not inside.
        assert_eq!(
            registry.folder_window_for(Path::new("/work-two/a.txt")),
            None
        );
    }
}
