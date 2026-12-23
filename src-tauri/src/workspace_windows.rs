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
    AppHandle, Emitter, LogicalSize, Manager, Runtime, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::appearance;
use crate::launch::SafeMode;
use crate::platform::paths::{self, AppPaths};
use crate::platform::session::{self, WorkspaceIds};
use crate::platform::state::{Recent, RecentKind, StateStore, WindowBounds, WindowSession};
use crate::quit::Quit;
use crate::splash;
use crate::t;

/// The event that asks a running workbench to open files.
const OPEN_FILES_EVENT: &str = "open-files";

/// Which window shows which path, and which window was focused last.
#[derive(Default)]
pub struct WindowRegistry {
    inner: Mutex<Registry>,
    /// Each window's storage id, which platform services look up as well.
    workspace_ids: WorkspaceIds,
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
    /// Windows whose page ended by itself and is being loaded again.
    recovered: HashSet<String>,
    /// Each window's frame, for the session.
    frames: HashMap<String, Frame>,
    /// Windows in the order they opened.
    order: Vec<String>,
    /// The folders each workspace window shows, as its workbench reported
    /// them: files inside them open there.
    roots: HashMap<String, Vec<PathBuf>>,
    /// Counts what changed in the session; a write waits until no more does.
    session_changes: u64,
    /// The next window built shows the splash screen.
    splash_next: bool,
    /// The windows of the last session are being opened. Until all of them
    /// are, the list on the disk is the better one.
    starting: bool,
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
    /// A workspace the app keeps for the window (made by Add Folder), not
    /// one the user saved.
    pub untitled: bool,
}

#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum TargetKind {
    Folder,
    File,
    /// A `.code-workspace` file.
    Workspace,
}

impl TargetKind {
    fn recent(self) -> RecentKind {
        match self {
            TargetKind::Folder => RecentKind::Folder,
            TargetKind::File => RecentKind::File,
            TargetKind::Workspace => RecentKind::Workspace,
        }
    }
}

/// Whether `path` names a workspace file rather than a file to edit.
pub fn is_workspace_file(path: &Path) -> bool {
    !path.is_dir() && path.extension().is_some_and(|e| e == WORKSPACE_EXTENSION)
}

pub const WORKSPACE_EXTENSION: &str = "code-workspace";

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
    /// Every extension is disabled (SRS EXT-14).
    safe_mode: bool,
    /// The page before this one ended by itself (SRS REL-2).
    recovered: bool,
}

impl WindowRegistry {
    pub fn new(workspace_ids: WorkspaceIds) -> Self {
        Self {
            workspace_ids,
            ..Self::default()
        }
    }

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

    /// Windows whose workbench has started.
    pub fn ready_labels(&self) -> Vec<String> {
        self.lock().ready.iter().cloned().collect()
    }

    /// The window's page ended by itself. The one that comes next says so.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn page_ended(&self, label: &str) {
        let mut registry = self.lock();
        registry.ready.remove(label);
        registry.roots.remove(label);
        registry.recovered.insert(label.to_owned());
    }

    /// Whether the next window built shows the splash screen.
    fn set_splash(&self, show: bool) {
        self.lock().splash_next = show;
    }

    /// Whether the window being built shows it. Only one does.
    fn take_splash(&self) -> bool {
        std::mem::take(&mut self.lock().splash_next)
    }

    fn destroyed(&self, label: &str) {
        let mut registry = self.lock();
        registry.by_path.retain(|_, l| l != label);
        registry.targets.remove(label);
        registry.ready.remove(label);
        registry.pending.remove(label);
        registry.recovered.remove(label);
        self.workspace_ids.remove(label);
        registry.frames.remove(label);
        registry.roots.remove(label);
        registry.order.retain(|l| l != label);
        if registry.last_focused.as_deref() == Some(label) {
            registry.last_focused = None;
        }
    }

    /// A new window's place in the session.
    fn added(&self, label: &str, workspace_id: String, frame: Frame) {
        let mut registry = self.lock();
        self.workspace_ids.set(label, workspace_id);
        registry.frames.insert(label.to_owned(), frame);
        registry.order.push(label.to_owned());
    }

    fn session_of(&self, registry: &Registry, label: &str) -> Option<WindowSession> {
        let frame = registry.frames.get(label).copied().unwrap_or_default();
        Some(WindowSession {
            workspace_id: self.workspace_ids.get(label)?,
            target: registry.targets.get(label).map(|t| Recent {
                path: t.path.clone(),
                kind: t.kind.recent(),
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
            .filter_map(|l| self.session_of(&registry, l))
            .collect()
    }
}

/// Writes the open windows to the state store.
pub fn persist_session<R: Runtime>(app: &AppHandle<R>) {
    let registry = app.state::<WindowRegistry>();
    if registry.lock().starting {
        return;
    }
    if let Some(store) = app.try_state::<StateStore>() {
        store.set_windows(registry.sessions(), None);
    }
}

/// Writes them once nothing has changed for a while, and not on this thread.
pub fn persist_session_soon<R: Runtime>(app: &AppHandle<R>) {
    let change = {
        let registry = app.state::<WindowRegistry>();
        let mut inner = registry.lock();
        inner.session_changes += 1;
        inner.session_changes
    };
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(500));
        if app.state::<WindowRegistry>().lock().session_changes == change {
            persist_session(&app);
        }
    });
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
                .then(|| registry.session_of(&inner, label))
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
    {
        let mut inner = registry.lock();
        let Some(frame) = inner.frames.get_mut(window.label()) else {
            return;
        };
        frame.maximized = maximized;
        frame.fullscreen = fullscreen;
        if bounds.is_some() {
            frame.bounds = bounds;
        }
    }
    persist_session_soon(&app);
}

impl WindowRegistry {
    /// The window whose folder, or one of whose workspace folders,
    /// contains `file`.
    fn folder_window_for(&self, file: &Path) -> Option<String> {
        let registry = self.lock();
        let folders = registry.by_path.iter().filter(|(_, label)| {
            registry
                .targets
                .get(*label)
                .is_some_and(|t| t.kind == TargetKind::Folder)
        });
        let roots = registry
            .roots
            .iter()
            .flat_map(|(label, roots)| roots.iter().map(move |root| (root, label)));
        folders
            .chain(roots)
            .filter(|(path, _)| file.starts_with(path))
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
    safe_mode: State<'_, SafeMode>,
) -> WindowContext {
    let label = window.label().to_owned();
    let (target, workspace_id, files_to_open, recovered) = {
        let mut inner = registry.lock();
        inner.ready.insert(label.clone());
        (
            inner.targets.get(&label).cloned(),
            registry.workspace_ids.get(&label),
            inner.pending.remove(&label).unwrap_or_default(),
            inner.recovered.remove(&label),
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
        safe_mode: safe_mode.0,
        recovered,
    }
}

/// Opens the given folders and files: each folder in its own window, each
/// file in the window of the folder that contains it or in its own.
#[tauri::command(async)]
pub fn open_paths<R: Runtime>(app: AppHandle<R>, paths: Vec<PathBuf>) -> Result<(), String> {
    from_the_loop(&app, |app| open(app, paths)).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn new_window<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    from_the_loop(&app, open_empty).map_err(|e| e.to_string())
}

/// Opens them once whoever asks has its answer, as `from_the_loop` needs it.
pub fn open_soon<R: Runtime>(app: &AppHandle<R>, paths: Vec<PathBuf>) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(err) = from_the_loop(&app, |app| open(app, paths)) {
            log::error!("cannot open forwarded paths: {err}");
        }
    });
}

/// Has the main thread open windows when it comes to it, and waits for that.
///
/// Windows makes no web view while a page, or another program, waits for the
/// main thread to answer: the app would stand still for good. So this is
/// called from another thread, and never with the main one waiting for it.
fn from_the_loop<R: Runtime>(
    app: &AppHandle<R>,
    work: impl FnOnce(&AppHandle<R>) -> tauri::Result<()> + Send + 'static,
) -> tauri::Result<()> {
    let (done, result) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = done.send(work(&handle));
    })?;
    // Without an answer, the app is ending.
    result.recv().unwrap_or(Ok(()))
}

#[tauri::command]
pub fn close_window<R: Runtime>(window: WebviewWindow<R>) -> Result<(), String> {
    window.close().map_err(|e| e.to_string())
}

/// A workspace window's folders, so that files inside them open there.
#[tauri::command]
pub fn window_set_roots<R: Runtime>(
    window: WebviewWindow<R>,
    registry: State<'_, WindowRegistry>,
    roots: Vec<PathBuf>,
) {
    let roots = roots.iter().map(|r| canonical(r)).collect();
    registry
        .lock()
        .roots
        .insert(window.label().to_owned(), roots);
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

/// Points this window at another folder or workspace file, or at none
/// (Close Folder). With `migrate`, the window keeps its layout, editors and
/// unsaved changes: for a folder becoming a workspace.
#[tauri::command]
pub fn set_window_folder<R: Runtime>(
    app: AppHandle<R>,
    window: WebviewWindow<R>,
    path: Option<PathBuf>,
    migrate: Option<bool>,
) -> Result<FolderSwitch, String> {
    let path = path.map(paths::spelled);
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
    let target = path.as_deref().map(|p| target_for(&app, p));
    {
        let mut inner = registry.lock();
        inner.by_path.retain(|_, l| *l != label);
        inner.targets.remove(&label);
        inner.ready.remove(&label);
        inner.roots.remove(&label);
        let workspace_id = match &key {
            Some(key) => session::workspace_id(key),
            None => session::empty_workspace_id(),
        };
        if migrate == Some(true) {
            if let Some(old) = registry.workspace_ids.get(&label) {
                let data_dir = &app.state::<AppPaths>().data_dir;
                if let Err(err) = session::migrate(data_dir, &old, &workspace_id) {
                    log::warn!("cannot move the window's state to the workspace: {err}");
                }
            }
        }
        registry.workspace_ids.set(&label, workspace_id);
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
    let paths = paths.into_iter().map(paths::spelled);
    // Folders and workspaces first, so files can land in their windows.
    let (folders, files): (Vec<_>, Vec<_>) =
        paths.partition(|p| p.is_dir() || is_workspace_file(p));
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

    if !path.is_dir() && !is_workspace_file(&path) {
        if let Some(label) = registry.folder_window_for(&key) {
            if let Some(window) = app.get_webview_window(&label) {
                remember(app, &describe(&path));
                send_files(app, &label, vec![key.to_string_lossy().into_owned()])?;
                return bring_to_front(&window);
            }
        }
    }

    let label = registry.next_label();
    let target = target_for(app, &path);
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
/// then `paths`. With nothing to open, an empty window. Windows with unsaved
/// changes always come back (SRS REL-1).
///
/// One of them shows the splash screen (SPL-8): the one in front, or with
/// `paths` the first window they open.
pub fn start<R: Runtime>(app: &AppHandle<R>, paths: Vec<PathBuf>) -> tauri::Result<()> {
    let app_paths = app.state::<AppPaths>().inner().clone();
    let mode = session::user_setting(&app_paths, "window.restoreWindows")
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_else(|| "all".to_owned());
    let registry = app.state::<WindowRegistry>();
    let splash = splash::enabled(&app_paths);
    let data_dir = &app_paths.data_dir;
    let (opened, last) = app.state::<StateStore>().windows();
    let windows = windows_to_restore(
        opened,
        last,
        &mode,
        !paths.is_empty(),
        session::empty_windows_with_backups(data_dir),
        |id| session::has_backups(data_dir, id),
        |path| Path::new(path).exists(),
    );
    let mut restored = 0;
    let front = windows.len().saturating_sub(1);
    registry.lock().starting = true;
    for (i, window) in windows.iter().enumerate() {
        registry.set_splash(splash && paths.is_empty() && i == front);
        match reopen(app, window, data_dir) {
            Ok(()) => restored += 1,
            Err(err) => log::error!("cannot reopen a window: {err}"),
        }
    }
    let result = if !paths.is_empty() {
        registry.set_splash(splash);
        open(app, paths)
    } else if restored == 0 {
        registry.set_splash(splash);
        open_empty(app)
    } else {
        Ok(())
    };
    // Windows opened from here on are not part of the launch.
    registry.set_splash(false);
    registry.lock().starting = false;
    persist_session(app);
    result
}

fn reopen<R: Runtime>(
    app: &AppHandle<R>,
    window: &WindowSession,
    data_dir: &Path,
) -> tauri::Result<()> {
    let frame = frame_on_screen(app, window);
    match &window.target {
        // Its folder is gone: what was not saved there is shown without it.
        Some(target) if target.kind != RecentKind::File && !Path::new(&target.path).exists() => {
            log::warn!("{} is gone, but has unsaved changes", target.path);
            let id = session::move_backups_to_empty(data_dir, &window.workspace_id)?;
            open_empty_with(app, id, frame)
        }
        Some(target) => open_path_with(app, PathBuf::from(&target.path), frame),
        None => open_empty_with(app, window.workspace_id.clone(), frame),
    }
}

/// The windows a launch reopens, the one in front last: those open at the end
/// of the last session (or the last one closed, if none was), filtered by the
/// mode and by what is still there. Whatever the mode, those with unsaved
/// changes are among them, also empty ones that no session has any more.
///
/// `named`: the launch names paths, to which all modes but "preserve" give way.
fn windows_to_restore(
    opened: Vec<WindowSession>,
    last: Option<WindowSession>,
    mode: &str,
    named: bool,
    empty_with_backups: Vec<String>,
    has_backups: impl Fn(&str) -> bool,
    exists: impl Fn(&str) -> bool,
) -> Vec<WindowSession> {
    let known = if opened.is_empty() {
        last.into_iter().collect()
    } else {
        opened
    };
    let mut windows: Vec<WindowSession> = empty_with_backups
        .into_iter()
        .filter(|id| !known.iter().any(|w| w.workspace_id == *id))
        .map(|workspace_id| WindowSession {
            workspace_id,
            target: None,
            bounds: None,
            maximized: false,
            fullscreen: false,
        })
        .collect();
    let front = known.len().saturating_sub(1);
    let wanted = |i: usize, window: &WindowSession| {
        let by_mode = match mode {
            "none" => false,
            "preserve" => true,
            _ if named => false,
            "one" => i == front,
            "folders" => window
                .target
                .as_ref()
                .is_some_and(|t| t.kind != RecentKind::File),
            _ => true,
        };
        // An empty window comes back only with unsaved work in it.
        let is_there = window.target.as_ref().is_some_and(|t| exists(&t.path));
        (by_mode && is_there) || has_backups(&window.workspace_id)
    };
    windows.extend(
        known
            .into_iter()
            .enumerate()
            .filter(|(i, window)| wanted(*i, window))
            .map(|(_, window)| window),
    );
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
    // An untitled workspace is the window's own; it has no place in the list.
    if !target.exists || target.untitled {
        return;
    }
    if let Some(store) = app.try_state::<StateStore>() {
        if store.add_recent(Path::new(&target.path), target.kind.recent()) {
            crate::menu::refresh(app);
        }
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

pub fn bring_to_front<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    window.unminimize()?;
    window.show()?;
    window.set_focus()
}

/// Where the system's buttons are in the title bar that the page draws. They
/// are in its middle: `TITLE_BAR_HEIGHT` in `layout.ts` is its height.
#[cfg(target_os = "macos")]
const WINDOW_BUTTONS: tauri::utils::config::LogicalPosition =
    tauri::utils::config::LogicalPosition { x: 12.0, y: 19.5 };

const ZOOM_SETTING: &str = "window.zoomLevel";
/// As far as the setting goes, in both directions. `layout.ts` has the same.
const MOST_ZOOM: f64 = 8.0;

/// The zoom of the web view for the setting: a fifth more for each level.
fn zoom_factor(setting: Option<serde_json::Value>) -> f64 {
    let level = setting.and_then(|value| value.as_f64()).unwrap_or(0.0);
    1.2f64.powf(level.clamp(-MOST_ZOOM, MOST_ZOOM))
}

fn build_window<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
    title: &str,
    frame: Frame,
) -> tauri::Result<()> {
    let splash = app.state::<WindowRegistry>().take_splash();
    let size = match frame.bounds {
        Some(WindowBounds { width, height, .. }) => {
            LogicalSize::new(width.max(640.0), height.max(400.0))
        }
        None => LogicalSize::new(1200.0, 800.0),
    };
    let page = WebviewUrl::App("index.html".into());
    #[cfg(not(target_os = "macos"))]
    let builder = WebviewWindowBuilder::new(app, label, page);
    // The page draws the title bar (TitleBar.tsx), around the system's buttons.
    // macOS puts those back to its own place whenever the title changes. Tauri
    // undoes that only for a position from a config, as the builder's
    // `traffic_light_position` does not reach the window itself.
    #[cfg(target_os = "macos")]
    let builder = WebviewWindowBuilder::from_config(
        app,
        &tauri::utils::config::WindowConfig {
            label: label.to_owned(),
            url: page,
            title_bar_style: tauri::TitleBarStyle::Overlay,
            hidden_title: true,
            traffic_light_position: Some(WINDOW_BUTTONS),
            ..Default::default()
        },
    )?;
    let mut builder = builder
        .initialization_script(splash::start_script(app, splash))
        .title(title)
        .inner_size(size.width, size.height)
        .min_inner_size(640.0, 400.0)
        // Tauri's handler takes every drag on macOS, so the page never saw a
        // tab or explorer drag. The workbench's own HTML5 drag and drop needs it off.
        .disable_drag_drop_handler()
        // F5, Ctrl+P and such belong to the workbench, not to WebView2.
        .browser_accelerator_keys(false)
        // A web view loads a file that is dropped on it in place of the
        // workbench. The page refuses that, and this holds if it fails to.
        .on_navigation(|url| url.scheme() != "file");
    let place = frame
        .bounds
        .filter(|bounds| bounds.x.is_finite() && bounds.y.is_finite());
    builder = match place {
        Some(WindowBounds { x, y, .. }) => builder.position(x, y),
        // A new one, or its place is no longer on a screen. Many laptops with
        // Windows have less than 800 points from top to bottom. The margin is
        // for the system, which does not put a window into the very corner,
        // and for the menu bar.
        None => builder.prevent_overflow_with_margin(LogicalSize::new(40.0, 40.0)),
    };
    let window = builder.build()?;
    #[cfg(windows)]
    match place {
        // The menu bar comes after the size above, and takes its height from
        // the page. A window would be lower by that with each start.
        Some(_) => window.set_size(size)?,
        None => keep_in_sight(&window)?,
    }
    #[cfg(target_os = "linux")]
    crate::menu::page_first(&window)?;
    #[cfg(not(target_os = "macos"))]
    {
        crate::pages::watch(&window)?;
        crate::platform::pasteboard::watch_drops(&window)?;
    }
    // The page sets it, too. Here it is for the first frame, the start screen.
    let zoom = zoom_factor(session::user_setting(
        app.state::<AppPaths>().inner(),
        ZOOM_SETTING,
    ));
    if let Err(err) = window.set_zoom(zoom) {
        log::warn!("cannot zoom the window: {err}");
    }
    if let Ok(theme) = window.theme() {
        appearance::paint(&window, theme);
    }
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

/// Windows puts a new window a little below the last one, also if its lower
/// end is then behind the taskbar.
#[cfg(windows)]
fn keep_in_sight<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let Some(screen) = window.current_monitor()? else {
        return Ok(());
    };
    let (room, at, size) = (
        screen.work_area(),
        window.outer_position()?,
        window.outer_size()?,
    );
    let to = tauri::PhysicalPosition::new(
        within(at.x, size.width, room.position.x, room.size.width),
        within(at.y, size.height, room.position.y, room.size.height),
    );
    if to != at {
        window.set_position(to)?;
    }
    Ok(())
}

/// Where something of `size` begins that should begin `at`, so that it ends
/// in the `room` that starts at `from`. If it is too large, its end is cut off.
#[cfg(any(windows, test))]
fn within(at: i32, size: u32, from: i32, room: u32) -> i32 {
    at.min(from + room as i32 - size as i32).max(from)
}

fn window_title<R: Runtime>(app: &AppHandle<R>, target: &Target) -> String {
    let product = &app.package_info().name;
    match target.kind {
        TargetKind::Workspace => t!("{0} (Workspace) — {1}", target.name, product),
        _ => format!("{} — {product}", target.name),
    }
}

/// What a window shows for `path`; untitled workspaces live in the app's
/// `Workspaces` folder.
fn target_for<R: Runtime>(app: &AppHandle<R>, path: &Path) -> Target {
    let mut target = describe(path);
    if target.kind == TargetKind::Workspace {
        let untitled_dir = app.state::<AppPaths>().data_dir.join(UNTITLED_WORKSPACES);
        if path.starts_with(&untitled_dir) || canonical(path).starts_with(canonical(&untitled_dir))
        {
            target.untitled = true;
            target.name = t!("Untitled");
        }
    }
    target
}

/// Where untitled workspaces are kept, under the data folder.
pub const UNTITLED_WORKSPACES: &str = "Workspaces";

fn canonical(path: &Path) -> PathBuf {
    paths::canonical(path).unwrap_or_else(|_| paths::as_on_disk(path))
}

fn describe(path: &Path) -> Target {
    let workspace = is_workspace_file(path);
    let name = if workspace {
        path.file_stem()
    } else {
        path.file_name()
    }
    .map(|n| n.to_string_lossy().into_owned())
    .unwrap_or_else(|| path.display().to_string());
    Target {
        path: path.display().to_string(),
        name,
        kind: if path.is_dir() {
            TargetKind::Folder
        } else if workspace {
            TargetKind::Workspace
        } else {
            TargetKind::File
        },
        exists: path.exists(),
        untitled: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_window_ends_within_the_screen() {
        assert_eq!(within(78, 600, 0, 720), 78);
        assert_eq!(within(78, 708, 0, 720), 12);
        assert_eq!(within(78, 800, 0, 720), 0);
        // On a second screen, to the left and with a bar at its top.
        assert_eq!(within(-900, 1000, -1024, 1024), -1000);
        assert_eq!(within(10, 500, 40, 728), 40);
    }

    #[test]
    fn the_zoom_has_limits() {
        let zoom = |json: &str| zoom_factor(serde_json::from_str(json).ok());
        assert_eq!(zoom_factor(None), 1.0);
        assert_eq!(zoom("2"), 1.2f64.powf(2.0));
        assert_eq!(zoom("-100"), 1.2f64.powf(-8.0));
        assert_eq!(zoom("1e300"), 1.2f64.powf(8.0));
        assert_eq!(zoom("\"large\""), 1.0);
    }

    fn saved(id: &str, kind: Option<RecentKind>) -> WindowSession {
        WindowSession {
            workspace_id: id.into(),
            target: kind.map(|kind| Recent {
                path: format!("/{id}"),
                kind,
            }),
            bounds: None,
            maximized: false,
            fullscreen: false,
        }
    }

    /// The ids of what comes back of a folder "a", a file "b" and two empty
    /// windows, "c" and "d", of which "d" was in front.
    fn restored(mode: &str, named: bool, unsaved: &[&str], gone: &[&str]) -> Vec<String> {
        let opened = vec![
            saved("a", Some(RecentKind::Folder)),
            saved("b", Some(RecentKind::File)),
            saved("c", None),
            saved("d", None),
        ];
        windows_to_restore(
            opened,
            None,
            mode,
            named,
            vec!["c".into(), "lost".into()]
                .into_iter()
                .filter(|id: &String| unsaved.contains(&id.as_str()))
                .collect(),
            |id| unsaved.contains(&id),
            |path| !gone.contains(&&path[1..]),
        )
        .into_iter()
        .map(|w| w.workspace_id)
        .collect()
    }

    // WB-16
    #[test]
    fn restore_modes_choose_windows() {
        assert_eq!(restored("all", false, &[], &[]), ["a", "b"]);
        assert_eq!(restored("all", false, &[], &["a"]), ["b"]);
        assert_eq!(restored("folders", false, &[], &[]), ["a"]);
        assert!(restored("none", false, &[], &[]).is_empty());
        // The last focused is last. It is an empty one, with nothing in it.
        assert!(restored("one", false, &[], &[]).is_empty());
        // Only one mode does not give way to what the launch names.
        assert!(restored("all", true, &[], &[]).is_empty());
        assert_eq!(restored("preserve", true, &[], &[]), ["a", "b"]);
        // With none open at the end, the last one closed.
        let last = Some(saved("z", Some(RecentKind::Folder)));
        let windows = windows_to_restore(vec![], last, "all", false, vec![], |_| false, |_| true);
        assert_eq!(windows[0].workspace_id, "z");
    }

    #[test]
    fn windows_with_unsaved_changes_always_come_back() {
        for mode in ["none", "one", "folders", "all", "preserve"] {
            for named in [false, true] {
                let back = restored(mode, named, &["b", "c"], &["b"]);
                assert!(back.ends_with(&["b".into(), "c".into()]), "{mode}");
                // Each only once.
                assert_eq!(back.iter().filter(|id| *id == "c").count(), 1);
            }
        }
        // One that the last session does not know is behind the others.
        assert_eq!(restored("all", false, &["lost"], &[]), ["lost", "a", "b"]);
        // So is one whose folder is gone.
        assert_eq!(restored("none", false, &["a"], &["a"]), ["a"]);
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
                        untitled: false,
                    },
                );
            }
        }
        registry
    }

    #[test]
    fn a_file_goes_to_a_workspace_window_with_its_folder() {
        let registry = registry_with(&[("/work", "w1")]);
        registry.lock().roots.insert(
            "w9".into(),
            vec![PathBuf::from("/work/app"), PathBuf::from("/lib")],
        );
        assert_eq!(
            registry.folder_window_for(Path::new("/work/app/main.rs")),
            Some("w9".into())
        );
        assert_eq!(
            registry.folder_window_for(Path::new("/lib/x.rs")),
            Some("w9".into())
        );
        assert_eq!(
            registry.folder_window_for(Path::new("/work/b.rs")),
            Some("w1".into())
        );
        registry.destroyed("w9");
        assert_eq!(registry.folder_window_for(Path::new("/lib/x.rs")), None);
    }

    #[test]
    fn one_window_takes_the_splash() {
        let registry = WindowRegistry::default();
        assert!(!registry.take_splash());
        registry.set_splash(true);
        assert!(registry.take_splash());
        assert!(!registry.take_splash());
    }

    #[test]
    fn workspace_files_are_workspaces() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("team.code-workspace");
        std::fs::write(&file, "{}").unwrap();
        let target = describe(&file);
        assert_eq!(target.kind, TargetKind::Workspace);
        assert_eq!(target.name, "team");
        assert!(is_workspace_file(&file));
        // A folder named like one is still a folder.
        let folder = dir.path().join("odd.code-workspace");
        std::fs::create_dir(&folder).unwrap();
        assert_eq!(describe(&folder).kind, TargetKind::Folder);
        assert!(!is_workspace_file(&folder));
        assert_eq!(describe(&dir.path().join("a.txt")).kind, TargetKind::File);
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
