//! The appearance mode (SRS TH-1 to TH-3): Dark, Light, or whatever the
//! operating system shows.
//!
//! The mode is applied to the whole app natively, so title bars and dialogs
//! follow it, and so does `prefers-color-scheme` in every web view. Nothing
//! in a page needs to know the mode to be in the right colours. On macOS the
//! menu bar's menus keep the system's appearance.
//!
//! It is the user's `twominal.appearance.mode` setting. It is read here
//! before the first window is built, so that a dark setup never shows a light
//! flash; after that the workbench reports changes.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::window::Color;
use tauri::{AppHandle, Manager, Runtime, Theme, WebviewWindow};

use crate::platform::paths::AppPaths;
use crate::platform::session;

const MODE_SETTING: &str = "twominal.appearance.mode";
/// The page's background before a theme colours it: `index.html` has the same two.
const PAPER: Color = Color(0xff, 0xff, 0xff, 0xff);
const INK: Color = Color(0x12, 0x13, 0x14, 0xff);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    System,
    Dark,
    Light,
}

impl Mode {
    /// The mode a setting's value names; anything else is the default.
    fn from_setting(value: Option<Value>) -> Self {
        value
            .and_then(|value| serde_json::from_value(value).ok())
            .unwrap_or_default()
    }

    /// What to force on the app; nothing to follow the system.
    fn theme(self) -> Option<Theme> {
        match self {
            Mode::System => None,
            Mode::Dark => Some(Theme::Dark),
            Mode::Light => Some(Theme::Light),
        }
    }
}

/// The mode in force.
#[derive(Default)]
pub struct Appearance(Mutex<Mode>);

impl Appearance {
    pub fn mode(&self) -> Mode {
        *self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Returns whether the mode changed.
    fn set(&self, mode: Mode) -> bool {
        let mut current = self.0.lock().unwrap_or_else(|e| e.into_inner());
        std::mem::replace(&mut *current, mode) != mode
    }
}

/// Applies the user's mode; before any window is built.
pub fn init<R: Runtime>(app: &AppHandle<R>) {
    let mode = Mode::from_setting(session::user_setting(
        app.state::<AppPaths>().inner(),
        MODE_SETTING,
    ));
    if app.state::<Appearance>().set(mode) {
        app.set_theme(mode.theme());
    }
}

/// Colours a window as its page will be, so that it is not white until the
/// page has drawn (SPL-3).
pub fn paint<R: Runtime>(window: &WebviewWindow<R>, theme: Theme) {
    let (back, _letters) = if theme == Theme::Dark {
        (INK, PAPER)
    } else {
        (PAPER, INK)
    };
    if let Err(err) = window.set_background_color(Some(back)) {
        log::warn!("cannot set the window's background: {err}");
    }
    #[cfg(target_os = "linux")]
    let _ = window.run_on_main_thread(move || paint_menu_bars(back, _letters));
}

/// The menu bar lies on the window's background. The system's theme colours
/// its letters, and may have none for a dark window.
#[cfg(target_os = "linux")]
fn paint_menu_bars(back: Color, letters: Color) {
    use gtk::prelude::CssProviderExt;
    thread_local! {
        static STYLE: gtk::CssProvider = {
            let style = gtk::CssProvider::new();
            if let Some(screen) = gtk::gdk::Screen::default() {
                gtk::StyleContext::add_provider_for_screen(&screen, &style, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
            }
            style
        };
    }
    let css = |Color(red, green, blue, _)| format!("rgb({red}, {green}, {blue})");
    let rules = format!(
        "menubar {{ background-color: {}; }}
         menubar > menuitem {{ color: {}; }}
         menubar > menuitem:hover {{ background-color: alpha(currentColor, 0.15); }}",
        css(back),
        css(letters)
    );
    if let Err(err) = STYLE.with(|style| style.load_from_data(rules.as_bytes())) {
        log::warn!("cannot colour the menu bar: {err}");
    }
}

/// The setting changed. Every window reports it, and the first one counts.
#[tauri::command]
pub fn appearance_set_mode<R: Runtime>(app: AppHandle<R>, mode: Mode) {
    if app.state::<Appearance>().set(mode) {
        app.set_theme(mode.theme());
        // Linux and Windows tell each window of this change (ThemeChanged);
        // macOS tells them only when the system's appearance changes. What
        // shows before a page has drawn is the window's background, so without
        // this it would keep the old mode until the window is opened again.
        // This command runs on the main thread, where the theme is set at once.
        #[cfg(target_os = "macos")]
        for window in app.webview_windows().values() {
            if let Ok(theme) = window.theme() {
                paint(window, theme);
            }
        }
        crate::menu::refresh(&app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn mode_in(settings: &str) -> Mode {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("settings.json"), settings).unwrap();
        let paths = AppPaths {
            user_dir: dir.path().to_path_buf(),
            data_dir: dir.path().to_path_buf(),
            log_dir: dir.path().to_path_buf(),
            home_dir: None,
        };
        Mode::from_setting(session::user_setting(&paths, MODE_SETTING))
    }

    // TH-2
    #[test]
    fn the_default_follows_the_system() {
        assert_eq!(Mode::from_setting(None), Mode::System);
        assert_eq!(mode_in("{}"), Mode::System);
        assert_eq!(Mode::System.theme(), None);
    }

    #[test]
    fn unknown_values_follow_the_system() {
        for value in [json!("Dark"), json!("sepia"), json!(true), json!(null)] {
            assert_eq!(Mode::from_setting(Some(value)), Mode::System);
        }
        assert_eq!(mode_in("{ not json"), Mode::System);
    }

    // TH-7
    #[test]
    fn reads_the_mode_from_the_settings_file() {
        assert_eq!(
            mode_in("{\n  // at night\n  \"twominal.appearance.mode\": \"dark\",\n}"),
            Mode::Dark
        );
        assert_eq!(
            mode_in(r#"{ "twominal": { "appearance": { "mode": "light" } } }"#),
            Mode::Light
        );
    }

    #[test]
    fn windows_have_the_background_of_the_page() {
        let page = include_str!("../../index.html");
        for Color(r, g, b, _) in [PAPER, INK] {
            let color = format!("background: #{r:02x}{g:02x}{b:02x};");
            assert!(page.contains(&color), "{color}");
        }
    }

    #[test]
    fn only_a_change_counts() {
        let appearance = Appearance::default();
        assert!(!appearance.set(Mode::System));
        assert!(appearance.set(Mode::Dark));
        assert!(!appearance.set(Mode::Dark));
        assert_eq!(appearance.mode(), Mode::Dark);
    }
}
