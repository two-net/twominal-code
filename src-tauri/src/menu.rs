//! The application menu.
//!
//! Every workbench item has the id `wb:<command id>`. Choosing it sends a
//! `menu-command` event (`{ command, args }`) to the focused window, whose
//! workbench runs the command like a keybinding would. Open Recent lists
//! the state store's entries and is rebuilt whenever they change.
//!
//! The webview's keybinding service resolves keys. Items show the keys the
//! workbench sends (`menu_set_accelerators`): only single keys bound with
//! no `when` and used by nothing else, so a key the menu answers is one the
//! webview would have run the same command for anyway.
//!
//! Predefined items are kept only where the webview needs the native
//! responder chain: cut, copy, paste and select all (without them WKWebView
//! ignores ⌘C and ⌘V), and the macOS application items. The predefined Close
//! Window is not used: its ⌘W would take over VS Code's Close Editor.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::menu::{
    AboutMetadata, CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem,
    Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, State};
use tauri_plugin_dialog::DialogExt;

use crate::appearance::{Appearance, Mode};
use crate::platform::state::{Recent, RecentKind, StateStore};
use crate::shell_command;
use crate::workspace_windows::{self, WindowRegistry};

const INSTALL_SHELL_COMMAND: &str = "shell-command.install";
const UNINSTALL_SHELL_COMMAND: &str = "shell-command.uninstall";
const COMMAND_PREFIX: &str = "wb:";
const RECENT_PREFIX: &str = "recent:";
const CLEAR_RECENT: &str = "recent.clear";
/// How many recent folders, and files, the menu lists (as in VS Code).
const MENU_RECENT: usize = 10;

const COPYRIGHT: &str = "© 2026 Two";
const AUTHOR: &str = "Two";
const WEBSITE: &str = "https://github.com/two-net/twominal-code";
const DESCRIPTION: &str = "A local-first code editor with AI agents over ACP and built-in Vim.";

/// Commands that work with no window open: Rust handles them itself.
const NEW_WINDOW: &str = "workbench.action.newWindow";
const OPEN_FOLDER: &str = "workbench.action.files.openFolder";
const OPEN_WORKSPACE: &str = "workbench.action.openWorkspace";
const OPEN_FILE_FOLDER: &str = "workbench.action.files.openFileFolder";
/// Commands that set the appearance mode; the menu ticks the one in force.
const APPEARANCE_MODES: [(&str, &str, Mode); 3] = [
    ("twominal.appearance.useSystem", "System", Mode::System),
    ("twominal.appearance.useDark", "Dark", Mode::Dark),
    ("twominal.appearance.useLight", "Light", Mode::Light),
];
/// Quit: every window saves first (the predefined item would exit at once).
const QUIT: &str = "app:quit";
/// The workbench command that opens a recent entry in the focused window.
const OPEN_RECENT_ENTRY: &str = "_workbench.openRecent";

/// Keys to show next to menu items, by command, in Electron's accelerator
/// syntax ("Shift+Cmd+P").
#[derive(Default)]
pub struct MenuAccelerators(Mutex<HashMap<String, String>>);

impl MenuAccelerators {
    fn get(&self) -> HashMap<String, String> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

/// The workbench's keys for menu items changed (keybindings were loaded or edited).
#[tauri::command]
pub fn menu_set_accelerators<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, MenuAccelerators>,
    accelerators: HashMap<String, String>,
) {
    {
        let mut current = state.0.lock().unwrap_or_else(|e| e.into_inner());
        if *current == accelerators {
            return;
        }
        *current = accelerators;
    }
    refresh(&app);
}

#[derive(Clone, Serialize)]
struct MenuCommand {
    command: String,
    args: Vec<Value>,
}

/// Rebuilds the menu, for example after the recent list changed.
pub fn refresh<R: Runtime>(app: &AppHandle<R>) {
    match build(app) {
        Ok(menu) => {
            if let Err(err) = app.set_menu(menu) {
                log::error!("cannot update the menu: {err}");
            }
        }
        Err(err) => log::error!("cannot build the menu: {err}"),
    }
}

/// "~/code/app" for a path in the home folder.
fn tildify(path: &str, home: Option<&Path>) -> String {
    match home.and_then(|home| Path::new(path).strip_prefix(home).ok()) {
        Some(rest) if !rest.as_os_str().is_empty() => format!("~/{}", rest.display()),
        _ => path.to_owned(),
    }
}

/// "~/code/app", or "~/code/app (Workspace)" for `app.code-workspace`.
fn recent_label(recent: &Recent, home: Option<&Path>) -> String {
    let label = tildify(&recent.path, home);
    match recent.kind {
        RecentKind::Workspace => {
            let suffix = format!(".{}", workspace_windows::WORKSPACE_EXTENSION);
            format!(
                "{} (Workspace)",
                label.strip_suffix(&suffix).unwrap_or(&label)
            )
        }
        _ => label,
    }
}

fn recent_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Submenu<R>> {
    let recent: Vec<Recent> = app
        .try_state::<StateStore>()
        .map(|store| store.recent())
        .unwrap_or_default();
    let home = app.path().home_dir().ok();
    let entry = |r: &Recent| {
        MenuItem::with_id(
            app,
            format!("{RECENT_PREFIX}{}", r.path),
            recent_label(r, home.as_deref()),
            true,
            None::<&str>,
        )
    };
    let mut items: Vec<Box<dyn IsMenuItem<R>>> = Vec::new();
    // Folders and workspaces together, then files, as in VS Code.
    for kinds in [
        &[RecentKind::Folder, RecentKind::Workspace][..],
        &[RecentKind::File][..],
    ] {
        let group: Vec<_> = recent
            .iter()
            .filter(|r| kinds.contains(&r.kind))
            .take(MENU_RECENT)
            .collect();
        if group.is_empty() {
            continue;
        }
        if !items.is_empty() {
            items.push(Box::new(PredefinedMenuItem::separator(app)?));
        }
        for r in group {
            items.push(Box::new(entry(r)?));
        }
    }
    if !items.is_empty() {
        items.push(Box::new(PredefinedMenuItem::separator(app)?));
    }
    items.push(Box::new(MenuItem::with_id(
        app,
        format!("{COMMAND_PREFIX}workbench.action.openRecent"),
        "More…",
        true,
        None::<&str>,
    )?));
    items.push(Box::new(PredefinedMenuItem::separator(app)?));
    items.push(Box::new(MenuItem::with_id(
        app,
        CLEAR_RECENT,
        "Clear Recently Opened",
        !recent.is_empty(),
        None::<&str>,
    )?));
    let refs: Vec<&dyn IsMenuItem<R>> = items.iter().map(|i| i.as_ref()).collect();
    Submenu::with_items(app, "Open Recent", true, &refs)
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let name = app.package_info().name.clone();
    let accelerators = app
        .try_state::<MenuAccelerators>()
        .map(|state| state.get())
        .unwrap_or_default();
    let item = |command: &str, label: &str| -> tauri::Result<MenuItem<R>> {
        MenuItem::with_id(
            app,
            format!("{COMMAND_PREFIX}{command}"),
            label,
            true,
            accelerators.get(command).map(String::as_str),
        )
    };
    let separator = || PredefinedMenuItem::separator(app);
    let mode = app
        .try_state::<Appearance>()
        .map(|state| state.mode())
        .unwrap_or_default();
    let mode_item = |(command, label, value): (&str, &str, Mode)| {
        CheckMenuItem::with_id(
            app,
            format!("{COMMAND_PREFIX}{command}"),
            label,
            true,
            value == mode,
            accelerators.get(command).map(String::as_str),
        )
    };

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

    // VS Code's Code › Settings (macOS) and File › Preferences (elsewhere).
    let preferences = Submenu::with_items(
        app,
        if cfg!(target_os = "macos") {
            "Settings"
        } else {
            "Preferences"
        },
        true,
        &[
            &item("workbench.action.openSettings", "Settings")?,
            &item(
                "workbench.action.openGlobalKeybindings",
                "Keyboard Shortcuts",
            )?,
            &item("workbench.action.selectTheme", "Color Theme")?,
        ],
    )?;

    #[cfg(target_os = "macos")]
    let app_menu = Submenu::with_items(
        app,
        &name,
        true,
        &[
            &about,
            &separator()?,
            &preferences,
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
            &MenuItem::with_id(app, QUIT, format!("Quit {name}"), true, Some("Cmd+Q"))?,
        ],
    )?;

    let file_menu = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &item("workbench.action.files.newUntitledFile", "New Text File")?,
            &item(NEW_WINDOW, "New Window")?,
            &separator()?,
            #[cfg(target_os = "macos")]
            &item(OPEN_FILE_FOLDER, "Open…")?,
            #[cfg(not(target_os = "macos"))]
            &item("workbench.action.files.openFile", "Open File…")?,
            &item(OPEN_FOLDER, "Open Folder…")?,
            &item(OPEN_WORKSPACE, "Open Workspace from File…")?,
            &recent_menu(app)?,
            &separator()?,
            &item("workbench.action.addRootFolder", "Add Folder to Workspace…")?,
            &item("workbench.action.saveWorkspaceAs", "Save Workspace As…")?,
            &separator()?,
            &item("workbench.action.files.save", "Save")?,
            &item("workbench.action.files.saveAs", "Save As…")?,
            &item("workbench.action.files.saveAll", "Save All")?,
            &separator()?,
            &item("workbench.action.toggleAutoSave", "Auto Save")?,
            &separator()?,
            #[cfg(not(target_os = "macos"))]
            &preferences,
            #[cfg(not(target_os = "macos"))]
            &separator()?,
            &item("workbench.action.files.revert", "Revert File")?,
            &item("workbench.action.closeActiveEditor", "Close Editor")?,
            &item("workbench.action.closeFolder", "Close Folder")?,
            &close_window,
            #[cfg(not(target_os = "macos"))]
            &separator()?,
            #[cfg(not(target_os = "macos"))]
            &MenuItem::with_id(app, QUIT, "Exit", true, None::<&str>)?,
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
            &separator()?,
            &item("actions.find", "Find")?,
            &item("editor.action.startFindReplaceAction", "Replace")?,
            &separator()?,
            &item("editor.action.commentLine", "Toggle Line Comment")?,
            &item("editor.action.blockComment", "Toggle Block Comment")?,
        ],
    )?;

    let selection_menu = Submenu::with_items(
        app,
        "Selection",
        true,
        &[
            &PredefinedMenuItem::select_all(app, None)?,
            &item("editor.action.smartSelect.expand", "Expand Selection")?,
            &item("editor.action.smartSelect.shrink", "Shrink Selection")?,
            &separator()?,
            &item("editor.action.copyLinesUpAction", "Copy Line Up")?,
            &item("editor.action.copyLinesDownAction", "Copy Line Down")?,
            &item("editor.action.moveLinesUpAction", "Move Line Up")?,
            &item("editor.action.moveLinesDownAction", "Move Line Down")?,
            &item("editor.action.duplicateSelection", "Duplicate Selection")?,
            &separator()?,
            &item("editor.action.insertCursorAbove", "Add Cursor Above")?,
            &item("editor.action.insertCursorBelow", "Add Cursor Below")?,
            &item(
                "editor.action.insertCursorAtEndOfEachLineSelected",
                "Add Cursors to Line Ends",
            )?,
            &item(
                "editor.action.addSelectionToNextFindMatch",
                "Add Next Occurrence",
            )?,
            &item(
                "editor.action.addSelectionToPreviousFindMatch",
                "Add Previous Occurrence",
            )?,
            &item("editor.action.selectHighlights", "Select All Occurrences")?,
            &separator()?,
            &item(
                "editor.action.toggleColumnSelection",
                "Column Selection Mode",
            )?,
        ],
    )?;

    let appearance = Submenu::with_items(
        app,
        "Appearance",
        true,
        &[
            &mode_item(APPEARANCE_MODES[0])?,
            &mode_item(APPEARANCE_MODES[1])?,
            &mode_item(APPEARANCE_MODES[2])?,
            &separator()?,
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
    let editor_layout = Submenu::with_items(
        app,
        "Editor Layout",
        true,
        &[
            &item("workbench.action.splitEditorUp", "Split Up")?,
            &item("workbench.action.splitEditorDown", "Split Down")?,
            &item("workbench.action.splitEditorLeft", "Split Left")?,
            &item("workbench.action.splitEditorRight", "Split Right")?,
            &separator()?,
            &item("workbench.action.editorLayoutSingle", "Single")?,
            &item("workbench.action.editorLayoutTwoColumns", "Two Columns")?,
            &item("workbench.action.editorLayoutThreeColumns", "Three Columns")?,
            &item("workbench.action.editorLayoutTwoRows", "Two Rows")?,
            &item("workbench.action.editorLayoutTwoByTwoGrid", "Grid (2x2)")?,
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
            &editor_layout,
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
            &separator()?,
            &item("editor.action.toggleWordWrap", "Word Wrap")?,
            &item("editor.action.toggleMinimap", "Minimap")?,
        ],
    )?;

    let go_menu = Submenu::with_items(
        app,
        "Go",
        true,
        &[
            &item("workbench.action.navigateBack", "Back")?,
            &item("workbench.action.navigateForward", "Forward")?,
            &separator()?,
            &item("workbench.action.quickOpen", "Go to File...")?,
            &item(
                "workbench.action.showAllSymbols",
                "Go to Symbol in Workspace...",
            )?,
            &separator()?,
            &item("workbench.action.gotoSymbol", "Go to Symbol in Editor...")?,
            &item("editor.action.revealDefinition", "Go to Definition")?,
            &item("editor.action.goToReferences", "Go to References")?,
            &separator()?,
            &item("workbench.action.gotoLine", "Go to Line/Column...")?,
            &item("editor.action.jumpToBracket", "Go to Bracket")?,
            &separator()?,
            &item("editor.action.marker.nextInFiles", "Next Problem")?,
            &item("editor.action.marker.prevInFiles", "Previous Problem")?,
        ],
    )?;

    let new_breakpoint = Submenu::with_items(
        app,
        "New Breakpoint",
        true,
        &[
            &item(
                "editor.debug.action.conditionalBreakpoint",
                "Conditional Breakpoint...",
            )?,
            &item(
                "editor.debug.action.toggleInlineBreakpoint",
                "Inline Breakpoint",
            )?,
            &item(
                "workbench.debug.viewlet.action.addFunctionBreakpointAction",
                "Function Breakpoint...",
            )?,
            &item("editor.debug.action.addLogPoint", "Logpoint...")?,
        ],
    )?;
    let run_menu = Submenu::with_items(
        app,
        "Run",
        true,
        &[
            &item("workbench.action.debug.start", "Start Debugging")?,
            &item("workbench.action.debug.run", "Run Without Debugging")?,
            &item("workbench.action.debug.stop", "Stop Debugging")?,
            &item("workbench.action.debug.restart", "Restart Debugging")?,
            &separator()?,
            &item("workbench.action.debug.configure", "Open Configurations")?,
            &item("debug.addConfiguration", "Add Configuration...")?,
            &separator()?,
            &item("workbench.action.debug.stepOver", "Step Over")?,
            &item("workbench.action.debug.stepInto", "Step Into")?,
            &item("workbench.action.debug.stepOut", "Step Out")?,
            &item("workbench.action.debug.continue", "Continue")?,
            &separator()?,
            &item("editor.debug.action.toggleBreakpoint", "Toggle Breakpoint")?,
            &new_breakpoint,
            &separator()?,
            &item(
                "workbench.debug.viewlet.action.enableAllBreakpoints",
                "Enable All Breakpoints",
            )?,
            &item(
                "workbench.debug.viewlet.action.disableAllBreakpoints",
                "Disable All Breakpoints",
            )?,
            &item(
                "workbench.debug.viewlet.action.removeAllBreakpoints",
                "Remove All Breakpoints",
            )?,
        ],
    )?;

    let terminal_menu = Submenu::with_items(
        app,
        "Terminal",
        true,
        &[
            &item("workbench.action.terminal.new", "New Terminal")?,
            &item("workbench.action.terminal.split", "Split Terminal")?,
            &separator()?,
            &item("workbench.action.tasks.runTask", "Run Task...")?,
            &item("workbench.action.tasks.build", "Run Build Task...")?,
            &item("workbench.action.terminal.runActiveFile", "Run Active File")?,
            &item(
                "workbench.action.terminal.runSelectedText",
                "Run Selected Text",
            )?,
            &separator()?,
            &item("workbench.action.tasks.showTasks", "Show Running Tasks...")?,
            &item(
                "workbench.action.tasks.restartTask",
                "Restart Running Task...",
            )?,
            &item("workbench.action.tasks.terminate", "Terminate Task...")?,
            &separator()?,
            &item(
                "workbench.action.tasks.configureTaskRunner",
                "Configure Tasks...",
            )?,
            &item(
                "workbench.action.tasks.configureDefaultBuildTask",
                "Configure Default Build Task...",
            )?,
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
            &go_menu,
            &run_menu,
            &terminal_menu,
            &window_menu,
            &help_menu,
        ],
    )
}

pub fn handle_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    match event.id().as_ref() {
        QUIT => crate::platform::session::request_quit(app),
        INSTALL_SHELL_COMMAND => shell_command::install(app.clone()),
        UNINSTALL_SHELL_COMMAND => shell_command::uninstall(app.clone()),
        CLEAR_RECENT => {
            if let Some(store) = app.try_state::<StateStore>() {
                store.clear_recent();
            }
            refresh(app);
        }
        id => {
            if let Some(command) = id.strip_prefix(COMMAND_PREFIX) {
                dispatch(app, command, Vec::new());
                // Choosing a checked item unticks it, even when the mode stays.
                if APPEARANCE_MODES.iter().any(|(c, ..)| *c == command) {
                    refresh(app);
                }
            } else if let Some(path) = id.strip_prefix(RECENT_PREFIX) {
                let kind = app
                    .try_state::<StateStore>()
                    .and_then(|store| store.recent().into_iter().find(|r| r.path == path))
                    .map(|r| r.kind)
                    .unwrap_or(RecentKind::Folder);
                dispatch(
                    app,
                    OPEN_RECENT_ENTRY,
                    vec![json!({ "path": path, "kind": kind })],
                );
            }
        }
    }
}

/// Sends a command to the focused window, or runs it here if no window can.
fn dispatch<R: Runtime>(app: &AppHandle<R>, command: &str, args: Vec<Value>) {
    let label = app
        .webview_windows()
        .into_iter()
        .find(|(_, w)| w.is_focused().unwrap_or(false))
        .map(|(label, _)| label)
        .or_else(|| app.state::<WindowRegistry>().last_focused())
        .filter(|label| app.get_webview_window(label).is_some());

    let result = match label {
        Some(label) => app.emit_to(
            EventTarget::webview_window(label),
            "menu-command",
            MenuCommand {
                command: command.to_owned(),
                args,
            },
        ),
        // macOS keeps running with no window open.
        None if command == OPEN_FOLDER
            || command == OPEN_FILE_FOLDER
            || command == OPEN_WORKSPACE =>
        {
            let handle = app.clone();
            let open = move |paths: Vec<PathBuf>| {
                if paths.is_empty() {
                    return;
                }
                if let Err(err) = workspace_windows::open(&handle, paths) {
                    log::error!("cannot open {err}");
                }
            };
            if command == OPEN_FOLDER {
                app.dialog().file().pick_folder(move |f| {
                    open(f.and_then(|f| f.into_path().ok()).into_iter().collect())
                });
                Ok(())
            } else if command == OPEN_WORKSPACE {
                app.dialog()
                    .file()
                    .add_filter("Code Workspace", &[workspace_windows::WORKSPACE_EXTENSION])
                    .pick_file(move |f| {
                        open(f.and_then(|f| f.into_path().ok()).into_iter().collect())
                    });
                Ok(())
            } else {
                crate::platform::dialog::pick_files_or_folders(app, open)
            }
        }
        None if command == OPEN_RECENT_ENTRY => {
            let path = args
                .first()
                .and_then(|a| a["path"].as_str())
                .map(PathBuf::from);
            workspace_windows::open(app, path.into_iter().collect())
        }
        None => workspace_windows::open_empty(app),
    };
    if let Err(err) = result {
        log::error!("menu command {command} failed: {err}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_in_the_home_folder_use_a_tilde() {
        let home = Path::new("/Users/me");
        assert_eq!(tildify("/Users/me/code/app", Some(home)), "~/code/app");
        assert_eq!(tildify("/Users/me", Some(home)), "/Users/me");
        assert_eq!(tildify("/opt/x", Some(home)), "/opt/x");
        assert_eq!(tildify("/Users/meow/x", Some(home)), "/Users/meow/x");
    }

    #[test]
    fn workspaces_are_labelled() {
        let home = Path::new("/Users/me");
        let recent = |path: &str, kind| Recent {
            path: path.into(),
            kind,
        };
        assert_eq!(
            recent_label(
                &recent("/Users/me/code/app.code-workspace", RecentKind::Workspace),
                Some(home)
            ),
            "~/code/app (Workspace)"
        );
        assert_eq!(
            recent_label(
                &recent("/Users/me/code/app", RecentKind::Folder),
                Some(home)
            ),
            "~/code/app"
        );
    }
}
