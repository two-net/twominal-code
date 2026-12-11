//! One window per opened folder or file.
//!
//! This is the receiving end of the `twc` launcher. For now a window only
//! shows what it was opened for; the workbench (issue #2) will render the real
//! workspace in it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Which window shows which path, and which window was focused last.
#[derive(Default)]
pub struct WindowRegistry {
    inner: Mutex<Registry>,
}

#[derive(Default)]
struct Registry {
    next_id: u64,
    by_path: HashMap<PathBuf, String>,
    last_focused: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowInfo<'a> {
    product_name: &'a str,
    version: String,
    target: Option<Target>,
}

#[derive(Serialize)]
struct Target {
    path: String,
    name: String,
    kind: TargetKind,
    exists: bool,
}

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum TargetKind {
    Folder,
    File,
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

    pub fn destroyed(&self, label: &str) {
        let mut registry = self.lock();
        registry.by_path.retain(|_, l| l != label);
        if registry.last_focused.as_deref() == Some(label) {
            registry.last_focused = None;
        }
    }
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

fn open_path<R: Runtime>(app: &AppHandle<R>, path: PathBuf) -> tauri::Result<()> {
    let registry = app.state::<WindowRegistry>();
    // Same folder reached through `..` or a symlink: same window.
    let key = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());

    let existing = registry.lock().by_path.get(&key).cloned();
    if let Some(window) = existing.and_then(|label| app.get_webview_window(&label)) {
        return bring_to_front(&window);
    }

    let label = registry.next_label();
    registry.lock().by_path.insert(key.clone(), label.clone());

    let target = describe(&path);
    let title = format!("{} — {}", target.name, app.package_info().name);
    let result = build_window(app, &label, &title, Some(target));
    if result.is_err() {
        registry.lock().by_path.remove(&key);
    }
    result
}

fn focus_or_open_empty<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let last = app.state::<WindowRegistry>().lock().last_focused.clone();
    let window = last
        .and_then(|label| app.get_webview_window(&label))
        .or_else(|| app.webview_windows().into_values().next());
    match window {
        Some(window) => bring_to_front(&window),
        None => {
            let label = app.state::<WindowRegistry>().next_label();
            let title = app.package_info().name.clone();
            build_window(app, &label, &title, None)
        }
    }
}

fn bring_to_front<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    window.unminimize()?;
    window.show()?;
    window.set_focus()
}

fn build_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    title: &str,
    target: Option<Target>,
) -> tauri::Result<()> {
    let info = WindowInfo {
        product_name: &app.package_info().name,
        version: app.package_info().version.to_string(),
        target,
    };
    let script = format!(
        "window.__TWOMINAL__ = Object.freeze({});",
        serde_json::to_string(&info)?
    );

    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(1200.0, 800.0)
        .min_inner_size(640.0, 400.0)
        .initialization_script(script)
        .build()?;
    window.set_focus()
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
