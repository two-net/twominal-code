//! Quitting, and starting over in safe mode: the handshake that lets every
//! window save first (SRS WB-16). Each one is asked, and any of them can say
//! that the user wants to stay.

use std::collections::HashSet;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager, Runtime, State, WebviewWindow};

use crate::launch;
use crate::platform::update;
use crate::workspace_windows::{self, WindowRegistry};

/// The event that asks a window to save before the app quits.
const BEFORE_QUIT_EVENT: &str = "before-quit";
/// How long a window has to answer that it got the event; one that answers
/// may take as long as it needs (it may be asking about unsaved files).
const QUIT_ACK_TIMEOUT: Duration = Duration::from_secs(3);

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
        workspace_windows::persist_session(&app);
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

/// Installs the update that is ready (SRS UPD-1) once every window has saved,
/// and starts the new version. If it cannot be installed, this one starts
/// again, and the log says why.
#[tauri::command]
pub fn update_restart<R: Runtime>(app: AppHandle<R>) -> Result<(), crate::platform::error::Error> {
    if !update::ready(&app) {
        return Err(crate::platform::error::Error::new(
            "ENOENT",
            "there is no update to install",
        ));
    }
    log::info!("restarting to update");
    leave(&app, None, |app| {
        let then = update::install(app).unwrap_or_else(|err| {
            log::error!("cannot install the update: {err}");
            update::Then::Restart
        });
        let handle = app.clone();
        let restarting = app.run_on_main_thread(move || match then {
            update::Then::Restart => launch::restart(&handle, &[]),
            update::Then::Exit => {
                handle.cleanup_before_exit();
                std::process::exit(0)
            }
        });
        if let Err(err) = restarting {
            log::error!("cannot restart to update: {err}");
        }
    });
    Ok(())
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
