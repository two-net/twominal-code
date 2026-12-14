//! The splash screen's native side (SRS SPL-1 to SPL-9). The page draws it
//! (`src/splash.ts`), in the window that is starting: a window of its own
//! would need a second web view, and so lengthen the start it covers.
//!
//! What it shows has to be known before the page can ask for anything, so a
//! script that runs ahead of the page hands it over.

use std::collections::BTreeMap;
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_opener::OpenerExt;

use crate::platform::l10n;
use crate::platform::paths::AppPaths;
use crate::platform::session;

const ENABLED_SETTING: &str = "twominal.splash.enabled";
const MOTION_SETTING: &str = "twominal.motion.level";
/// VS Code's own, which the motion level goes by when it is "system".
const REDUCE_MOTION_SETTING: &str = "workbench.reduceMotion";

/// The app log, without its extension.
pub const LOG_FILE: &str = "main";

static LAUNCHED_AT: OnceLock<u64> = OnceLock::new();

/// Milliseconds since 1970, as the page's `Date.now()`.
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or_default()
}

/// Notes when the app was launched; the first thing it does.
pub fn launched() {
    LAUNCHED_AT.get_or_init(now);
}

/// Whether the user wants a splash screen (SPL-9).
pub fn enabled(paths: &AppPaths) -> bool {
    session::user_setting(paths, ENABLED_SETTING) != Some(Value::Bool(false))
}

/// What a page knows before it runs (`StartInfo` in `src/splash.ts`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StartInfo {
    /// This window shows the splash screen of this launch.
    splash: bool,
    product_name: String,
    version: String,
    launched_at: u64,
    /// The motion settings as they are written; the page works out the level.
    motion_level: Option<Value>,
    reduce_motion: Option<Value>,
    language: &'static str,
    /// All that there are besides English.
    languages: Vec<&'static str>,
    /// Nothing for English, which the page has in it.
    texts: Option<&'static BTreeMap<String, Value>>,
}

impl StartInfo {
    fn script(&self) -> String {
        // Plain data, so it always serializes; without it the page still starts.
        let info = serde_json::to_string(self).unwrap_or_else(|_| "undefined".to_owned());
        format!("window.__TWOMINAL_START__ = {info};")
    }
}

/// The script a window runs before its page.
pub fn start_script<R: Runtime>(app: &AppHandle<R>, splash: bool) -> String {
    let paths = app.state::<AppPaths>();
    let package = app.package_info();
    let language = l10n::language();
    StartInfo {
        splash,
        product_name: package.name.clone(),
        version: package.version.to_string(),
        launched_at: *LAUNCHED_AT.get_or_init(now),
        motion_level: session::user_setting(&paths, MOTION_SETTING),
        reduce_motion: session::user_setting(&paths, REDUCE_MOTION_SETTING),
        language: &language.tag,
        languages: l10n::languages(),
        texts: Some(&language.texts).filter(|texts| !texts.is_empty()),
    }
    .script()
}

/// Shows the app log in the file manager.
#[tauri::command]
pub async fn open_logs<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let dir = app.state::<AppPaths>().log_dir.clone();
    let log = dir.join(format!("{LOG_FILE}.log"));
    let shown = if log.exists() {
        app.opener().reveal_item_in_dir(log)
    } else {
        app.opener().open_path(dir.to_string_lossy(), None::<&str>)
    };
    shown.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn enabled_with(settings: &str) -> bool {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("settings.json"), settings).unwrap();
        enabled(&AppPaths {
            user_dir: dir.path().to_path_buf(),
            data_dir: dir.path().to_path_buf(),
            log_dir: dir.path().to_path_buf(),
            home_dir: None,
        })
    }

    #[test]
    fn it_is_on_unless_turned_off() {
        assert!(enabled_with("{}"));
        assert!(enabled_with("{ not json"));
        assert!(enabled_with(r#"{ "twominal.splash.enabled": "no" }"#));
        assert!(!enabled_with(
            "{\n  // no logo\n  \"twominal.splash.enabled\": false,\n}"
        ));
    }

    #[test]
    fn the_page_gets_its_start_as_data() {
        let script = StartInfo {
            splash: true,
            product_name: "Twominal \"Code\"".into(),
            version: "1.2.3".into(),
            launched_at: 1_700_000_000_123,
            motion_level: Some(json!("off")),
            reduce_motion: None,
            language: "en",
            languages: vec!["de"],
            texts: None,
        }
        .script();
        let json = script
            .strip_prefix("window.__TWOMINAL_START__ = ")
            .and_then(|s| s.strip_suffix(';'))
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(json).unwrap(),
            json!({
                "splash": true,
                "productName": "Twominal \"Code\"",
                "version": "1.2.3",
                "launchedAt": 1_700_000_000_123_u64,
                "motionLevel": "off",
                "reduceMotion": null,
                "language": "en",
                "languages": ["de"],
                "texts": null,
            })
        );
    }
}
