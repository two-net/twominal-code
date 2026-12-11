//! Where Twominal Code keeps its files (SRS ARC-6). Everything is plain,
//! human-readable local files; the README documents the layout.
//!
//! - `user_dir`: the user's `settings.json`, `keybindings.json` and
//!   `snippets/`, in the app's config folder.
//! - `data_dir`: app and workspace state, hot-exit backups and untitled
//!   multi-root workspaces.
//! - `log_dir`: logs.

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPaths {
    pub user_dir: PathBuf,
    pub data_dir: PathBuf,
    pub log_dir: PathBuf,
    pub home_dir: Option<PathBuf>,
}

impl AppPaths {
    /// Resolves the folders and creates the ones the app writes to.
    pub fn resolve<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Self> {
        let path = app.path();
        let paths = Self {
            user_dir: path.app_config_dir()?.join("User"),
            data_dir: path.app_data_dir()?,
            log_dir: path.app_log_dir()?,
            home_dir: path.home_dir().ok(),
        };
        for dir in [&paths.user_dir, &paths.data_dir, &paths.log_dir] {
            std::fs::create_dir_all(dir)?;
        }
        Ok(paths)
    }
}
