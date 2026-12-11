//! The application menu: the About dialog (SRS ID-1) and the commands that put
//! the `twc` launcher on PATH (SRS ID-3).
//!
//! It follows Tauri's default menu, which macOS gets without asking, and adds
//! a Help menu with About on Windows and Linux, where Tauri sets no menu.

use tauri::menu::{
    AboutMetadata, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID,
    WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Runtime};

use crate::shell_command;

const INSTALL_SHELL_COMMAND: &str = "shell-command.install";
const UNINSTALL_SHELL_COMMAND: &str = "shell-command.uninstall";

const COPYRIGHT: &str = "© 2026 Two";
const AUTHOR: &str = "Two";
const WEBSITE: &str = "https://github.com/two-net/twominal-code";
const DESCRIPTION: &str = "A local-first code editor with AI agents over ACP and built-in Vim.";

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let name = app.package_info().name.clone();
    let about = PredefinedMenuItem::about(
        app,
        Some(&format!("About {name}")),
        Some(AboutMetadata {
            name: Some(name.clone()),
            version: Some(app.package_info().version.to_string()),
            copyright: Some(COPYRIGHT.into()),
            authors: Some(vec![AUTHOR.into()]),
            comments: Some(DESCRIPTION.into()),
            website: Some(WEBSITE.into()),
            website_label: Some("Source code".into()),
            icon: app.default_window_icon().cloned(),
            ..Default::default()
        }),
    )?;
    let install = MenuItem::with_id(
        app,
        INSTALL_SHELL_COMMAND,
        "Install 'twc' Command in PATH",
        true,
        None::<&str>,
    )?;
    let uninstall = MenuItem::with_id(
        app,
        UNINSTALL_SHELL_COMMAND,
        "Uninstall 'twc' Command from PATH",
        true,
        None::<&str>,
    )?;

    #[cfg(target_os = "macos")]
    let app_menu = Submenu::with_items(
        app,
        &name,
        true,
        &[
            &about,
            &PredefinedMenuItem::separator(app)?,
            &install,
            &uninstall,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;

    #[cfg(not(target_os = "macos"))]
    let file_menu = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &PredefinedMenuItem::close_window(app, None)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;

    #[cfg(target_os = "macos")]
    let view_menu = Submenu::with_items(
        app,
        "View",
        true,
        &[&PredefinedMenuItem::fullscreen(app, None)?],
    )?;

    let window_menu = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            #[cfg(target_os = "macos")]
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::close_window(app, None)?,
        ],
    )?;

    #[cfg(target_os = "macos")]
    let help_menu = Submenu::with_id_and_items(app, HELP_SUBMENU_ID, "Help", true, &[])?;

    #[cfg(not(target_os = "macos"))]
    let help_menu = Submenu::with_id_and_items(
        app,
        HELP_SUBMENU_ID,
        "Help",
        true,
        &[
            &install,
            &uninstall,
            &PredefinedMenuItem::separator(app)?,
            &about,
        ],
    )?;

    Menu::with_items(
        app,
        &[
            #[cfg(target_os = "macos")]
            &app_menu,
            #[cfg(not(target_os = "macos"))]
            &file_menu,
            &edit_menu,
            #[cfg(target_os = "macos")]
            &view_menu,
            &window_menu,
            &help_menu,
        ],
    )
}

pub fn handle_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    match event.id().as_ref() {
        INSTALL_SHELL_COMMAND => shell_command::install(app.clone()),
        UNINSTALL_SHELL_COMMAND => shell_command::uninstall(app.clone()),
        _ => {}
    }
}
