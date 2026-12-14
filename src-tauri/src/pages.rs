//! What a window's page has outside of it: processes, watches and the like.
//! They go with the window, and when the page ends by itself (SRS REL-2).
//!
//! The system runs each page in a process of its own. If that crashes, or the
//! system ends it to get memory back, the page is loaded again and finds its
//! unsaved changes in the backups. Only macOS tells of it here.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Runtime};

use crate::platform;

/// After this many times within this time, the user decides whether it is
/// loaded again: it may not get far enough to do anything else.
const MAX_CRASHES: usize = 3;
const CRASH_TIME: Duration = Duration::from_secs(5 * 60);

/// When the pages of the windows ended by themselves, by the labels of the windows.
#[derive(Default)]
pub struct PageCrashes(Mutex<HashMap<String, Vec<Instant>>>);

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl PageCrashes {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Vec<Instant>>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Notes one, and says whether the page is loaded again without a question.
    fn add(&self, label: &str, now: Instant) -> bool {
        let mut crashes = self.lock();
        let times = crashes.entry(label.to_owned()).or_default();
        times.retain(|at| now.duration_since(*at) < CRASH_TIME);
        times.push(now);
        times.len() < MAX_CRASHES
    }

    /// The window closed, or the user wants to try again.
    pub fn forget(&self, label: &str) {
        self.lock().remove(label);
    }
}

/// Ends all that a window's page has started: nobody is there for it any more.
pub fn release<R: Runtime>(app: &AppHandle<R>, label: &str) {
    app.state::<platform::watch::Watchers>()
        .window_destroyed(label);
    app.state::<platform::file_index::FileIndexes>()
        .window_destroyed(label);
    app.state::<platform::search::Searches>()
        .window_destroyed(label);
    app.state::<crate::terminal::Terminals>()
        .window_destroyed(label);
    app.state::<platform::dap::DebugAdapters>()
        .window_destroyed(label);
    app.state::<platform::agent_process::AgentProcesses>()
        .window_destroyed(label);
    app.state::<platform::lane_tools::LaneTools>()
        .window_destroyed(label);
    app.state::<platform::extensions::Extensions>()
        .window_destroyed(label);
    app.state::<platform::extension_host::ExtensionHosts>()
        .window_destroyed(label);
    app.state::<platform::webview_server::WebviewServer>()
        .window_destroyed(label);
}

/// The process of a window's page ended. The window stays.
#[cfg(target_os = "macos")]
pub fn ended<R: Runtime>(webview: &tauri::Webview<R>) {
    use crate::platform::session::Quit;
    use crate::t;
    use crate::workspace_windows::WindowRegistry;
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

    let app = webview.app_handle().clone();
    let label = webview.window().label().to_owned();
    log::error!("the page of the window {label} ended unexpectedly");
    release(&app, &label);
    app.state::<WindowRegistry>().page_ended(&label);
    app.state::<Quit>().page_ended(&label);
    if app
        .state::<PageCrashes>()
        .add(&label, std::time::Instant::now())
    {
        if let Err(err) = webview.reload() {
            log::error!("cannot load the page of the window {label} again: {err}");
        }
        return;
    }
    let name = app.package_info().name.clone();
    let webview = webview.clone();
    app.dialog()
        .message(t!("It did so three times within five minutes. Changes that were not saved are kept, and come back with the window."))
        .title(t!("A window of {0} ended unexpectedly.", name))
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::OkCancelCustom(
            t!("Reload"),
            t!("Close Window"),
        ))
        .show(move |again| {
            let done = if again {
                app.state::<PageCrashes>().forget(&label);
                webview.reload()
            } else {
                // Closing would ask the page, which cannot answer.
                webview.window().destroy()
            };
            if let Err(err) = done {
                log::error!("cannot reload or close the window {label}: {err}");
            }
        });
}

/// Has the app log say where a thread panicked. Only that thread ends.
pub fn log_panics() {
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic| {
        let thread = std::thread::current();
        log::error!(
            "the thread {} ended unexpectedly: {panic}",
            thread.name().unwrap_or("without a name")
        );
        before(panic);
    }));
}

// With "abort", the one thread would take all windows along.
#[cfg(not(panic = "unwind"))]
compile_error!("a panic has to end its thread only (SRS REL-2): set panic = \"unwind\"");

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_ends_too_often_is_not_loaded_again() {
        let crashes = PageCrashes::default();
        let start = Instant::now();
        let after = |seconds| start + Duration::from_secs(seconds);
        assert!(crashes.add("w1", start));
        assert!(crashes.add("w1", after(1)));
        // Another window has its own count.
        assert!(crashes.add("w2", after(1)));
        assert!(!crashes.add("w1", after(2)));
        // The user wants to try again.
        crashes.forget("w1");
        assert!(crashes.add("w1", after(3)));
        assert!(crashes.add("w1", after(4)));
        // Only those of the last five minutes count.
        assert!(crashes.add("w1", after(400)));
    }
}
