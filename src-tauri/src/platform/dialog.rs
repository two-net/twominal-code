//! The macOS Open… panel, which chooses files and folders together, as
//! VS Code's does. Elsewhere Open File… and Open Folder… stay separate, and
//! this falls back to choosing files.

use std::path::PathBuf;
use tauri::{AppHandle, Runtime};

/// Shows the panel and calls `done` with the chosen paths (none if
/// cancelled). Returns at once; `done` runs on the main thread.
#[cfg(target_os = "macos")]
pub fn pick_files_or_folders<R: Runtime>(
    app: &AppHandle<R>,
    done: impl FnOnce(Vec<PathBuf>) + Send + 'static,
) -> tauri::Result<()> {
    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponse, NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::NSString;
    use std::sync::Mutex;

    app.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let panel = NSOpenPanel::openPanel(mtm);
        panel.setCanChooseFiles(true);
        panel.setCanChooseDirectories(true);
        panel.setAllowsMultipleSelection(true);
        panel.setPrompt(Some(&NSString::from_str(&crate::t!("Open"))));
        let done = Mutex::new(Some(done));
        let chosen = panel.clone();
        let handler = RcBlock::new(move |response: NSModalResponse| {
            let paths = if response == NSModalResponseOK {
                chosen
                    .URLs()
                    .iter()
                    .filter_map(|url| url.to_file_path())
                    .collect()
            } else {
                Vec::new()
            };
            if let Some(done) = done.lock().ok().and_then(|mut d| d.take()) {
                done(paths);
            }
        });
        panel.beginWithCompletionHandler(&handler);
    })
}

#[cfg(not(target_os = "macos"))]
pub fn pick_files_or_folders<R: Runtime>(
    app: &AppHandle<R>,
    done: impl FnOnce(Vec<PathBuf>) + Send + 'static,
) -> tauri::Result<()> {
    use crate::platform::paths::as_on_disk;
    use tauri_plugin_dialog::DialogExt;
    app.dialog().file().pick_files(move |files| {
        done(
            files
                .unwrap_or_default()
                .into_iter()
                .filter_map(|f| Some(as_on_disk(&f.into_path().ok()?)))
                .collect(),
        )
    });
    Ok(())
}

/// Open… from the frontend: resolves with the chosen paths.
#[tauri::command]
pub async fn pick_open_paths<R: Runtime>(app: AppHandle<R>) -> Result<Vec<PathBuf>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    pick_files_or_folders(&app, move |paths| {
        let _ = tx.send(paths);
    })
    .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or_default())
        .await
        .map_err(|e| e.to_string())
}
