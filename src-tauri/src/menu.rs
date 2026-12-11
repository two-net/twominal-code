//! The application menu.
//!
//! Every workbench item has the id `wb:<command id>`. Choosing it sends a
//! `menu-command` event with the command id to the focused window, whose
//! workbench runs the command like a keybinding would. The webview's
//! keybinding service stays the only place keys are resolved, so menu items
//! carry no accelerators of their own.
//!
//! Predefined items are kept only where the webview needs the native
//! responder chain: cut, copy, paste and select all (without them WKWebView
//! ignores ⌘C and ⌘V), and the macOS application items. The predefined Close
//! Window is not used: its ⌘W would take over VS Code's Close Editor.

use tauri::menu::{
    AboutMetadata, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID,
    WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime};
use tauri_plugin_dialog::DialogExt;

use crate::shell_command;
use crate::workspace_windows::{self, WindowRegistry};

const INSTALL_SHELL_COMMAND: &str = "shell-command.install";
const UNINSTALL_SHELL_COMMAND: &str = "shell-command.uninstall";
const COMMAND_PREFIX: &str = "wb:";

const COPYRIGHT: &str = "© 2026 Two";
const AUTHOR: &str = "Two";
const WEBSITE: &str = "https://github.com/two-net/twominal-code";
const DESCRIPTION: &str = "A local-first code editor with AI agents over ACP and built-in Vim.";

/// Commands that work with no window open: Rust handles them itself.
const NEW_WINDOW: &str = "workbench.action.newWindow";
const OPEN_FOLDER: &str = "workbench.action.files.openFolder";

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let name = app.package_info().name.clone();
    let item = |command: &str, label: &str| -> tauri::Result<MenuItem<R>> {
        MenuItem::with_id(
            app,
            format!("{COMMAND_PREFIX}{command}"),
            label,
            true,
            None::<&str>,
        )
    };
    let separator = || PredefinedMenuItem::separator(app);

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
    let close_window = item("workbench.action.closeWindow", "Close Window")?;

    #[cfg(target_os = "macos")]
    let app_menu = Submenu::with_items(
        app,
        &name,
        true,
        &[
            &about,
            &separator()?,
            &install,
            &uninstall,
            &separator()?,
            &PredefinedMenuItem::services(app, None)?,
            &separator()?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &separator()?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;

    let file_menu = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &item(NEW_WINDOW, "New Window")?,
            &separator()?,
            &item(OPEN_FOLDER, "Open Folder…")?,
            &separator()?,
            &close_window,
            #[cfg(not(target_os = "macos"))]
            &separator()?,
            #[cfg(not(target_os = "macos"))]
            &PredefinedMenuItem::quit(app, Some("Exit"))?,
        ],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &item("undo", "Undo")?,
            &item("redo", "Redo")?,
            &separator()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
        ],
    )?;

    let selection_menu = Submenu::with_items(
        app,
        "Selection",
        true,
        &[&PredefinedMenuItem::select_all(app, None)?],
    )?;

    let appearance = Submenu::with_items(
        app,
        "Appearance",
        true,
        &[
            &item("workbench.action.toggleFullScreen", "Full Screen")?,
            &separator()?,
            &item(
                "workbench.action.toggleSidebarVisibility",
                "Primary Side Bar",
            )?,
            &item(
                "workbench.action.toggleActivityBarVisibility",
                "Activity Bar",
            )?,
            &item("workbench.action.toggleStatusbarVisibility", "Status Bar")?,
            &item("workbench.action.togglePanel", "Panel")?,
            &separator()?,
            &item("workbench.action.toggleMaximizedPanel", "Maximize Panel")?,
            &item(
                "workbench.action.toggleSidebarPosition",
                "Move Primary Side Bar",
            )?,
            &separator()?,
            &item("workbench.action.zoomIn", "Zoom In")?,
            &item("workbench.action.zoomOut", "Zoom Out")?,
            &item("workbench.action.zoomReset", "Reset Zoom")?,
        ],
    )?;
    let view_menu = Submenu::with_items(
        app,
        "View",
        true,
        &[
            &item("workbench.action.showCommands", "Command Palette…")?,
            &separator()?,
            &appearance,
            &separator()?,
            &item("workbench.view.explorer", "Explorer")?,
            &item("workbench.view.search", "Search")?,
            &item("workbench.view.scm", "Source Control")?,
            &item("workbench.view.debug", "Run")?,
            &item("workbench.view.extensions", "Extensions")?,
            &separator()?,
            &item("workbench.actions.view.problems", "Problems")?,
            &item("workbench.action.output.toggleOutput", "Output")?,
            &item("workbench.debug.action.toggleRepl", "Debug Console")?,
            &item("workbench.action.terminal.toggleTerminal", "Terminal")?,
        ],
    )?;

    let window_menu = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &separator()?,
            &item(NEW_WINDOW, "New Window")?,
        ],
    )?;

    let show_commands = item("workbench.action.showCommands", "Show All Commands")?;
    #[cfg(target_os = "macos")]
    let help_menu =
        Submenu::with_id_and_items(app, HELP_SUBMENU_ID, "Help", true, &[&show_commands])?;
    #[cfg(not(target_os = "macos"))]
    let help_menu = Submenu::with_id_and_items(
        app,
        HELP_SUBMENU_ID,
        "Help",
        true,
        &[
            &show_commands,
            &separator()?,
            &install,
            &uninstall,
            &separator()?,
            &about,
        ],
    )?;

    Menu::with_items(
        app,
        &[
            #[cfg(target_os = "macos")]
            &app_menu,
            &file_menu,
            &edit_menu,
            &selection_menu,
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
        id => {
            if let Some(command) = id.strip_prefix(COMMAND_PREFIX) {
                dispatch(app, command);
            }
        }
    }
}

/// Sends a command to the focused window, or runs it here if no window can.
fn dispatch<R: Runtime>(app: &AppHandle<R>, command: &str) {
    let label = app
        .webview_windows()
        .into_iter()
        .find(|(_, w)| w.is_focused().unwrap_or(false))
        .map(|(label, _)| label)
        .or_else(|| app.state::<WindowRegistry>().last_focused())
        .filter(|label| app.get_webview_window(label).is_some());

    let result = match label {
        Some(label) => app.emit_to(EventTarget::webview_window(label), "menu-command", command),
        // macOS keeps running with no window open.
        None if command == OPEN_FOLDER => {
            let handle = app.clone();
            app.dialog().file().pick_folder(move |folder| {
                let Some(path) = folder.and_then(|f| f.into_path().ok()) else {
                    return;
                };
                if let Err(err) = workspace_windows::open(&handle, vec![path]) {
                    log::error!("cannot open folder: {err}");
                }
            });
            Ok(())
        }
        None => workspace_windows::open_empty(app),
    };
    if let Err(err) = result {
        log::error!("menu command {command} failed: {err}");
    }
}
