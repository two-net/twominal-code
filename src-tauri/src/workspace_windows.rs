//! One window per opened folder or file.
//!
//! This is the receiving end of the `twc` launcher and of File > Open. The
//! registry knows which window shows which path; each window asks for its own
//! target with the `window_context` command when its workbench starts, so a
//! window can later switch to another folder by updating its entry and
//! reloading.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::platform::paths::AppPaths;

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
        if registry.last_focused.as_deref() == Some(label) {
            registry.last_focused = None;
        }
    }

    fn target(&self, label: &str) -> Option<Target> {
        self.lock().targets.get(label).cloned()
    }
}

/// Returns this window's start-up information.
#[tauri::command]
pub fn window_context<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    paths: State<'_, AppPaths>,
) -> WindowContext {
    WindowContext {
        product_name: app.package_info().name.clone(),
        version: app.package_info().version.to_string(),
        os: std::env::consts::OS,
        label: window.label().to_owned(),
        target: registry.target(window.label()),
        paths: paths.inner().clone(),
    }
}

/// Opens the given folders and files, each in its own window.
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

/// Opens a window for each path, or focuses the one that already shows it.
/// With no paths, focuses the most recent window or opens an empty one.
pub fn open<R: Runtime>(app: &AppHandle<R>, paths: Vec<PathBuf>) -> tauri::Result<()> {
    if paths.is_empty() {
        return focus_or_open_empty(app);
    }
    for path in paths {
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

    let label = registry.next_label();
    let target = describe(&path);
    let title = window_title(app, &target);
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
