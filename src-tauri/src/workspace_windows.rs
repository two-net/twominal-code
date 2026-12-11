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
//!
//! The registry also keeps the session (SRS WB-16): each window's storage id
//! and frame. The list of open windows is written to the state store as it
//! changes, and a launch reopens it as `window.restoreWindows` says.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{
    AppHandle, Emitter, Manager, Runtime, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

use crate::platform::paths::AppPaths;
use crate::platform::session::{self, Quit};
use crate::platform::state::{Recent, RecentKind, StateStore, WindowBounds, WindowSession};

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
    /// Each window's storage id (see `platform::session`).
    workspace_ids: HashMap<String, String>,
    /// Each window's frame, for the session.
    frames: HashMap<String, Frame>,
    /// Windows in the order they opened.
    order: Vec<String>,
    /// Bumped by frame changes; a write waits for them to settle.
    frame_generation: u64,
}

#[derive(Debug, Clone, Copy, Default)]
struct Frame {
    /// The frame when neither maximized nor full screen.
    bounds: Option<WindowBounds>,
    maximized: bool,
    fullscreen: bool,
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
    /// Names this window's storage and backups.
    workspace_id: Option<String>,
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

    pub fn workspace_id(&self, label: &str) -> Option<String> {
        self.lock().workspace_ids.get(label).cloned()
    }

    /// Windows whose workbench has started.
    pub fn ready_labels(&self) -> Vec<String> {
        self.lock().ready.iter().cloned().collect()
    }

    fn destroyed(&self, label: &str) {
        let mut registry = self.lock();
        registry.by_path.retain(|_, l| l != label);
        registry.targets.remove(label);
        registry.ready.remove(label);
        registry.pending.remove(label);
        registry.workspace_ids.remove(label);
        registry.frames.remove(label);
        registry.order.retain(|l| l != label);
        if registry.last_focused.as_deref() == Some(label) {
            registry.last_focused = None;
        }
    }

    /// A new window's place in the session.
    fn added(&self, label: &str, workspace_id: String, frame: Frame) {
        let mut registry = self.lock();
        registry
            .workspace_ids
            .insert(label.to_owned(), workspace_id);
        registry.frames.insert(label.to_owned(), frame);
        registry.order.push(label.to_owned());
    }

    fn session_of(registry: &Registry, label: &str) -> Option<WindowSession> {
        let frame = registry.frames.get(label).copied().unwrap_or_default();
        Some(WindowSession {
            workspace_id: registry.workspace_ids.get(label)?.clone(),
            target: registry.targets.get(label).map(|t| Recent {
                path: t.path.clone(),
                kind: match t.kind {
                    TargetKind::Folder => RecentKind::Folder,
                    TargetKind::File => RecentKind::File,
                },
            }),
            bounds: frame.bounds,
            maximized: frame.maximized,
            fullscreen: frame.fullscreen,
        })
    }

    /// The open windows, the last focused last.
    fn sessions(&self) -> Vec<WindowSession> {
        let registry = self.lock();
        let mut labels = registry.order.clone();
        if let Some(focused) = &registry.last_focused {
            if let Some(i) = labels.iter().position(|l| l == focused) {
                let focused = labels.remove(i);
                labels.push(focused);
            }
        }
        labels
            .iter()
            .filter_map(|l| Self::session_of(&registry, l))
            .collect()
    }
}

/// Writes the open windows to the state store.
pub fn persist_session<R: Runtime>(app: &AppHandle<R>) {
    if let Some(store) = app.try_state::<StateStore>() {
        store.set_windows(app.state::<WindowRegistry>().sessions(), None);
    }
}

/// A window closed: it leaves the session, unless the app is quitting. The
/// last one is remembered, so the next launch can reopen it.
pub fn window_destroyed<R: Runtime>(app: &AppHandle<R>, label: &str) {
    let registry = app.state::<WindowRegistry>();
    let exiting = app.try_state::<Quit>().is_some_and(|q| q.exiting());
    if !exiting {
        let last = {
            let inner = registry.lock();
            (inner.order.len() == 1 && inner.order[0] == label)
                .then(|| WindowRegistry::session_of(&inner, label))
                .flatten()
        };
        registry.destroyed(label);
        if let Some(store) = app.try_state::<StateStore>() {
            store.set_windows(registry.sessions(), last);
        }
    } else {
        registry.destroyed(label);
    }
}

/// A window moved, resized, maximized or went full screen. The session is
/// written once the changes settle.
pub fn frame_changed<R: Runtime>(window: &tauri::Window<R>) {
    let app = window.app_handle().clone();
    let registry = app.state::<WindowRegistry>();
    let Ok(scale) = window.scale_factor() else {
        return;
    };
    let maximized = window.is_maximized().unwrap_or(false);
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let bounds = match (window.outer_position(), window.inner_size()) {
        (Ok(position), Ok(size)) if !maximized && !fullscreen => {
            let position = position.to_logical::<f64>(scale);
            let size = size.to_logical::<f64>(scale);
            Some(WindowBounds {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
            })
        }
        _ => None,
    };
    let generation = {
        let mut inner = registry.lock();
        let Some(frame) = inner.frames.get_mut(window.label()) else {
            return;
        };
        frame.maximized = maximized;
        frame.fullscreen = fullscreen;
        if bounds.is_some() {
            frame.bounds = bounds;
        }
        inner.frame_generation += 1;
        inner.frame_generation
    };
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(500));
        let registry = app.state::<WindowRegistry>();
        if registry.lock().frame_generation == generation {
            persist_session(&app);
        }
    });
}

impl WindowRegistry {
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
    let (target, workspace_id, files_to_open) = {
        let mut inner = registry.lock();
        inner.ready.insert(label.clone());
        (
            inner.targets.get(&label).cloned(),
            inner.workspace_ids.get(&label).cloned(),
            inner.pending.remove(&label).unwrap_or_default(),
        )
    };
    WindowContext {
        product_name: app.package_info().name.clone(),
        version: app.package_info().version.to_string(),
        os: std::env::consts::OS,
        label,
        target,
        workspace_id,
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
        let workspace_id = match &key {
            Some(key) => session::workspace_id(key),
            None => session::empty_workspace_id(),
        };
        inner.workspace_ids.insert(label.clone(), workspace_id);
        if let (Some(key), Some(target)) = (key, &target) {
            inner.by_path.insert(key, label.clone());
            inner.targets.insert(label.clone(), target.clone());
        }
    }
    persist_session(&app);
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
    open_empty_with(app, session::empty_workspace_id(), Frame::default())
}

fn open_empty_with<R: Runtime>(
    app: &AppHandle<R>,
    workspace_id: String,
    frame: Frame,
) -> tauri::Result<()> {
    let registry = app.state::<WindowRegistry>();
    let label = registry.next_label();
    let title = app.package_info().name.clone();
    registry.added(&label, workspace_id, frame);
    let result = build_window(app, &label, &title, frame);
    if result.is_err() {
        registry.destroyed(&label);
    }
    persist_session(app);
    result
}

fn open_path<R: Runtime>(app: &AppHandle<R>, path: PathBuf) -> tauri::Result<()> {
    open_path_with(app, path, Frame::default())
}

fn open_path_with<R: Runtime>(
    app: &AppHandle<R>,
    path: PathBuf,
    frame: Frame,
) -> tauri::Result<()> {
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
    registry.added(&label, session::workspace_id(&key), frame);
    let result = build_window(app, &label, &title, frame);
    if result.is_err() {
        registry.destroyed(&label);
    }
    persist_session(app);
    result
}

/// Opens the windows of the last session, as `window.restoreWindows` says,
/// then `paths`. With nothing to open, an empty window.
pub fn start<R: Runtime>(app: &AppHandle<R>, paths: Vec<PathBuf>) -> tauri::Result<()> {
    let app_paths = app.state::<AppPaths>().inner().clone();
    let mode = session::user_setting(&app_paths, "window.restoreWindows")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_else(|| "all".to_owned());
    // "all" and the others give way to paths named at launch; "preserve" does not.
    let restore = match mode.as_str() {
        "none" => false,
        "preserve" => true,
        _ => paths.is_empty(),
    };
    let mut restored = 0;
    if restore {
        let (opened, last) = app.state::<StateStore>().windows();
        for window in windows_to_restore(opened, last, &mode) {
            let frame = frame_on_screen(app, &window);
            let result = match &window.target {
                Some(target) => {
                    let path = PathBuf::from(&target.path);
                    if !path.exists() {
                        continue;
                    }
                    open_path_with(app, path, frame)
                }
                // An empty window comes back only with unsaved work in it.
                None if session::has_backups(&app_paths.data_dir, &window.workspace_id) => {
                    open_empty_with(app, window.workspace_id.clone(), frame)
                }
                None => continue,
            };
            match result {
                Ok(()) => restored += 1,
                Err(err) => log::error!("cannot reopen a window: {err}"),
            }
        }
    }
    if !paths.is_empty() {
        open(app, paths)
    } else if restored == 0 {
        open_empty(app)
    } else {
        Ok(())
    }
}

/// The windows a launch reopens: those open at the end of the last session
/// (or the last one closed, if none was), filtered by the mode.
fn windows_to_restore(
    opened: Vec<WindowSession>,
    last: Option<WindowSession>,
    mode: &str,
) -> Vec<WindowSession> {
    let mut windows = if opened.is_empty() {
        last.into_iter().collect()
    } else {
        opened
    };
    match mode {
        "one" => {
            let keep = windows.pop();
            windows = keep.into_iter().collect();
        }
        "folders" => windows.retain(|w| {
            w.target
                .as_ref()
                .is_some_and(|t| t.kind == RecentKind::Folder)
        }),
        _ => {}
    }
    windows
}

/// The saved frame, unless it is no longer on any screen.
fn frame_on_screen<R: Runtime>(app: &AppHandle<R>, window: &WindowSession) -> Frame {
    let mut frame = Frame {
        bounds: window.bounds,
        maximized: window.maximized,
        fullscreen: window.fullscreen,
    };
    if let Some(bounds) = frame.bounds {
        let monitors = app.available_monitors().unwrap_or_default();
        let visible = monitors.iter().any(|m| {
            let scale = m.scale_factor();
            let position = m.position().to_logical::<f64>(scale);
            let size = m.size().to_logical::<f64>(scale);
            // Enough of the title bar to drag it back.
            let (x, y) = (bounds.x + 60.0, bounds.y + 10.0);
            x >= position.x
                && x < position.x + size.width
                && y >= position.y
                && y < position.y + size.height
        });
        if !visible && !monitors.is_empty() {
            frame.bounds = Some(WindowBounds {
                x: f64::NAN,
                y: f64::NAN,
                ..bounds
            });
        }
    }
    frame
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

fn build_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    title: &str,
    frame: Frame,
) -> tauri::Result<()> {
    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(1200.0, 800.0)
        .min_inner_size(640.0, 400.0);
    if let Some(bounds) = frame.bounds {
        builder = builder.inner_size(bounds.width.max(640.0), bounds.height.max(400.0));
        // A frame no longer on screen keeps its size but not its place.
        if bounds.x.is_finite() && bounds.y.is_finite() {
            builder = builder.position(bounds.x, bounds.y);
        }
    }
    let window = builder.build()?;
    if frame.maximized {
        window.maximize()?;
    }
    if frame.fullscreen {
        window.set_fullscreen(true)?;
    }
    // Its frame is in the session from the start, not only once it moves.
    frame_changed(&window.as_ref().window());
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

    #[test]
    fn restore_modes_choose_windows() {
        let window = |id: &str, kind: Option<RecentKind>| WindowSession {
            workspace_id: id.into(),
            target: kind.map(|kind| Recent {
                path: format!("/{id}"),
                kind,
            }),
            bounds: None,
            maximized: false,
            fullscreen: false,
        };
        let opened = vec![
            window("a", Some(RecentKind::Folder)),
            window("b", Some(RecentKind::File)),
            window("c", None),
        ];
        let ids = |windows: Vec<WindowSession>| {
            windows
                .into_iter()
                .map(|w| w.workspace_id)
                .collect::<Vec<_>>()
        };
        assert_eq!(
            ids(windows_to_restore(opened.clone(), None, "all")),
            ["a", "b", "c"]
        );
        // The last focused is last.
        assert_eq!(ids(windows_to_restore(opened.clone(), None, "one")), ["c"]);
        assert_eq!(ids(windows_to_restore(opened, None, "folders")), ["a"]);
        // With none open at the end, the last one closed.
        assert_eq!(
            ids(windows_to_restore(vec![], Some(window("z", None)), "all")),
            ["z"]
        );
    }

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
