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
//! webview would have run the same command for anyway. The webview has every
//! key first: macOS and Windows do so themselves, and Linux by `page_first`.
//! What the page leaves goes to the menu, on Windows by `menu_open`.
//!
//! Predefined items are kept only where the webview needs the native
//! responder chain: cut, copy, paste and select all (without them WKWebView
//! ignores ⌘C and ⌘V), and the macOS application items. Linux has no such
//! chain, so there they tell the webview. The predefined Close Window is not
//! used: its ⌘W would take over VS Code's Close Editor.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::menu::{
    AboutMetadata, CheckMenuItem, IsMenuItem, Menu, MenuEvent, MenuItem, MenuItemKind,
    PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, State};
use tauri_plugin_dialog::DialogExt;

use crate::appearance::{Appearance, Mode};
use crate::platform::l10n;
use crate::platform::state::{Recent, RecentKind, StateStore};
use crate::quit;
use crate::shell_command;
use crate::t;
use crate::workspace_windows::{self, WindowRegistry};

const INSTALL_SHELL_COMMAND: &str = "shell-command.install";
const UNINSTALL_SHELL_COMMAND: &str = "shell-command.uninstall";
const COMMAND_PREFIX: &str = "wb:";
/// Followed by what WebKitGTK calls it.
#[cfg(target_os = "linux")]
const EDITING_PREFIX: &str = "edit:";
const RECENT_PREFIX: &str = "recent:";
const CLEAR_RECENT: &str = "recent.clear";
/// How many recent folders, and files, the menu lists (as in VS Code).
const MENU_RECENT: usize = 10;

const COPYRIGHT: &str = "© 2026 Two";
const AUTHOR: &str = "Two";
const WEBSITE: &str = "https://github.com/two-net/twominal-code";
/// From Cargo.toml, as the installers have it (LICENSE, SRS Q5).
const LICENSE: &str = env!("CARGO_PKG_LICENSE");

/// Commands that work with no window open: Rust handles them itself.
const NEW_WINDOW: &str = "workbench.action.newWindow";
const OPEN_FOLDER: &str = "workbench.action.files.openFolder";
const OPEN_WORKSPACE: &str = "workbench.action.openWorkspace";
const OPEN_FILE_FOLDER: &str = "workbench.action.files.openFileFolder";
/// Commands that set the appearance mode; the menu ticks the one in force.
const APPEARANCE_MODES: [(&str, Mode); 3] = [
    ("twominal.appearance.useSystem", Mode::System),
    ("twominal.appearance.useDark", Mode::Dark),
    ("twominal.appearance.useLight", Mode::Light),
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
        // Windows has no name for it.
        Some(rest) if !rest.as_os_str().is_empty() && !cfg!(windows) => {
            format!("~/{}", rest.display())
        }
        _ => path.to_owned(),
    }
}

/// A text with "&" in it, as it is. One alone would underline what follows.
fn literal(text: &str) -> String {
    text.replace('&', "&&")
}

/// "~/code/app", or "~/code/app (Workspace)" for `app.code-workspace`.
fn recent_label(recent: &Recent, home: Option<&Path>) -> String {
    let label = tildify(&recent.path, home);
    match recent.kind {
        RecentKind::Workspace => {
            let suffix = format!(".{}", workspace_windows::WORKSPACE_EXTENSION);
            t!(
                "{0} (Workspace)",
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
            literal(&recent_label(r, home.as_deref())),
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
        t!("More…"),
        true,
        None::<&str>,
    )?));
    items.push(Box::new(PredefinedMenuItem::separator(app)?));
    items.push(Box::new(MenuItem::with_id(
        app,
        CLEAR_RECENT,
        t!("Clear Recently Opened"),
        !recent.is_empty(),
        None::<&str>,
    )?));
    let refs: Vec<&dyn IsMenuItem<R>> = items.iter().map(|i| i.as_ref()).collect();
    Submenu::with_items(app, t!("Open Recent"), true, &refs)
}

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    let name = app.package_info().name.clone();
    let accelerators = app
        .try_state::<MenuAccelerators>()
        .map(|state| state.get())
        .unwrap_or_default();
    let item = |command: &str, label: String| -> tauri::Result<MenuItem<R>> {
        MenuItem::with_id(
            app,
            format!("{COMMAND_PREFIX}{command}"),
            label,
            true,
            accelerators.get(command).map(String::as_str),
        )
    };
    #[cfg(target_os = "linux")]
    let editing = |command: &str, label: String, key: &str| {
        MenuItem::with_id(
            app,
            format!("{EDITING_PREFIX}{command}"),
            label,
            true,
            Some(key),
        )
    };
    let separator = || PredefinedMenuItem::separator(app);
    // Those that the system knows have their English names already, with the keys of Windows in them.
    let own = |label: String| l10n::translated().then_some(label);
    let mode = app
        .try_state::<Appearance>()
        .map(|state| state.mode())
        .unwrap_or_default();
    let mode_item = |(command, value): (&str, Mode), label: String| {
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
        Some(&t!("About {0}", name)),
        Some(AboutMetadata {
            name: Some(name.clone()),
            version: Some(app.package_info().version.to_string()),
            copyright: Some(COPYRIGHT.into()),
            authors: Some(vec![AUTHOR.into()]),
            comments: Some(t!(
                "A local-first code editor with AI agents over ACP and built-in Vim."
            )),
            website: Some(WEBSITE.into()),
            website_label: Some(t!("Source code")),
            // Windows and Linux show the license; macOS shows only the credits.
            license: Some(LICENSE.into()),
            credits: Some(t!("Released under the {0} License.", LICENSE)),
            icon: app.default_window_icon().cloned(),
            ..Default::default()
        }),
    )?;
    let install = MenuItem::with_id(
        app,
        INSTALL_SHELL_COMMAND,
        t!("Install '{0}' Command in PATH", "twc"),
        true,
        None::<&str>,
    )?;
    let uninstall = MenuItem::with_id(
        app,
        UNINSTALL_SHELL_COMMAND,
        t!("Uninstall '{0}' Command from PATH", "twc"),
        true,
        None::<&str>,
    )?;
    let close_window = item("workbench.action.closeWindow", t!("Close Window"))?;
    let check_for_updates = item("update.checkForUpdate", t!("Check for Updates..."))?;

    // VS Code's Code › Settings (macOS) and File › Preferences (elsewhere).
    let preferences = Submenu::with_items(
        app,
        if cfg!(target_os = "macos") {
            t!("Settings")
        } else {
            t!("Preferences")
        },
        true,
        &[
            &item("workbench.action.openSettings", t!("Settings"))?,
            &item(
                "workbench.action.openGlobalKeybindings",
                t!("Keyboard Shortcuts"),
            )?,
            &item("workbench.action.selectTheme", t!("Color Theme"))?,
        ],
    )?;

    #[cfg(target_os = "macos")]
    let app_menu = Submenu::with_items(
        app,
        &name,
        true,
        &[
            &about,
            &check_for_updates,
            &separator()?,
            &preferences,
            &separator()?,
            &install,
            &uninstall,
            &separator()?,
            &PredefinedMenuItem::services(app, own(t!("Services")).as_deref())?,
            &separator()?,
            &PredefinedMenuItem::hide(app, own(t!("Hide {0}", name)).as_deref())?,
            &PredefinedMenuItem::hide_others(app, own(t!("Hide Others")).as_deref())?,
            &PredefinedMenuItem::show_all(app, own(t!("Show All")).as_deref())?,
            &separator()?,
            &MenuItem::with_id(app, QUIT, t!("Quit {0}", name), true, Some("Cmd+Q"))?,
        ],
    )?;

    let file_menu = Submenu::with_items(
        app,
        t!("File"),
        true,
        &[
            &item(
                "workbench.action.files.newUntitledFile",
                t!("New Text File"),
            )?,
            &item(NEW_WINDOW, t!("New Window"))?,
            &separator()?,
            #[cfg(target_os = "macos")]
            &item(OPEN_FILE_FOLDER, t!("Open…"))?,
            #[cfg(not(target_os = "macos"))]
            &item("workbench.action.files.openFile", t!("Open File…"))?,
            &item(OPEN_FOLDER, t!("Open Folder…"))?,
            &item(OPEN_WORKSPACE, t!("Open Workspace from File…"))?,
            &recent_menu(app)?,
            &separator()?,
            &item(
                "workbench.action.addRootFolder",
                t!("Add Folder to Workspace…"),
            )?,
            &item("workbench.action.saveWorkspaceAs", t!("Save Workspace As…"))?,
            &separator()?,
            &item("workbench.action.files.save", t!("Save"))?,
            &item("workbench.action.files.saveAs", t!("Save As…"))?,
            &item("workbench.action.files.saveAll", t!("Save All"))?,
            &separator()?,
            &item("workbench.action.toggleAutoSave", t!("Auto Save"))?,
            &separator()?,
            #[cfg(not(target_os = "macos"))]
            &preferences,
            #[cfg(not(target_os = "macos"))]
            &separator()?,
            &item("workbench.action.files.revert", t!("Revert File"))?,
            &item("workbench.action.closeActiveEditor", t!("Close Editor"))?,
            &item("workbench.action.closeFolder", t!("Close Folder"))?,
            &close_window,
            #[cfg(not(target_os = "macos"))]
            &separator()?,
            #[cfg(not(target_os = "macos"))]
            &MenuItem::with_id(app, QUIT, t!("Exit"), true, None::<&str>)?,
        ],
    )?;

    let edit_menu = Submenu::with_items(
        app,
        t!("Edit"),
        true,
        &[
            &item("undo", t!("Undo"))?,
            &item("redo", t!("Redo"))?,
            &separator()?,
            #[cfg(not(target_os = "linux"))]
            &PredefinedMenuItem::cut(app, own(t!("Cut")).as_deref())?,
            #[cfg(not(target_os = "linux"))]
            &PredefinedMenuItem::copy(app, own(t!("Copy")).as_deref())?,
            #[cfg(not(target_os = "linux"))]
            &PredefinedMenuItem::paste(app, own(t!("Paste")).as_deref())?,
            #[cfg(target_os = "linux")]
            &editing("Cut", t!("Cut"), "Ctrl+X")?,
            #[cfg(target_os = "linux")]
            &editing("Copy", t!("Copy"), "Ctrl+C")?,
            #[cfg(target_os = "linux")]
            &editing("Paste", t!("Paste"), "Ctrl+V")?,
            &separator()?,
            &item("actions.find", t!("Find"))?,
            &item("editor.action.startFindReplaceAction", t!("Replace"))?,
            &separator()?,
            &item("editor.action.commentLine", t!("Toggle Line Comment"))?,
            &item("editor.action.blockComment", t!("Toggle Block Comment"))?,
        ],
    )?;

    let selection_menu = Submenu::with_items(
        app,
        t!("Selection"),
        true,
        &[
            #[cfg(not(target_os = "linux"))]
            &PredefinedMenuItem::select_all(app, own(t!("Select All")).as_deref())?,
            #[cfg(target_os = "linux")]
            &editing("SelectAll", t!("Select All"), "Ctrl+A")?,
            &item("editor.action.smartSelect.expand", t!("Expand Selection"))?,
            &item("editor.action.smartSelect.shrink", t!("Shrink Selection"))?,
            &separator()?,
            &item("editor.action.copyLinesUpAction", t!("Copy Line Up"))?,
            &item("editor.action.copyLinesDownAction", t!("Copy Line Down"))?,
            &item("editor.action.moveLinesUpAction", t!("Move Line Up"))?,
            &item("editor.action.moveLinesDownAction", t!("Move Line Down"))?,
            &item(
                "editor.action.duplicateSelection",
                t!("Duplicate Selection"),
            )?,
            &separator()?,
            &item("editor.action.insertCursorAbove", t!("Add Cursor Above"))?,
            &item("editor.action.insertCursorBelow", t!("Add Cursor Below"))?,
            &item(
                "editor.action.insertCursorAtEndOfEachLineSelected",
                t!("Add Cursors to Line Ends"),
            )?,
            &item(
                "editor.action.addSelectionToNextFindMatch",
                t!("Add Next Occurrence"),
            )?,
            &item(
                "editor.action.addSelectionToPreviousFindMatch",
                t!("Add Previous Occurrence"),
            )?,
            &item(
                "editor.action.selectHighlights",
                t!("Select All Occurrences"),
            )?,
            &separator()?,
            &item(
                "editor.action.toggleColumnSelection",
                t!("Column Selection Mode"),
            )?,
        ],
    )?;

    let appearance = Submenu::with_items(
        app,
        t!("Appearance"),
        true,
        &[
            &mode_item(APPEARANCE_MODES[0], t!("System"))?,
            &mode_item(APPEARANCE_MODES[1], t!("Dark"))?,
            &mode_item(APPEARANCE_MODES[2], t!("Light"))?,
            &separator()?,
            &item("workbench.action.toggleFullScreen", t!("Full Screen"))?,
            &separator()?,
            &item(
                "workbench.action.toggleSidebarVisibility",
                t!("Primary Side Bar"),
            )?,
            &item(
                "workbench.action.toggleActivityBarVisibility",
                t!("Activity Bar"),
            )?,
            &item(
                "workbench.action.toggleStatusbarVisibility",
                t!("Status Bar"),
            )?,
            &item("workbench.action.togglePanel", t!("Panel"))?,
            &separator()?,
            &item(
                "workbench.action.toggleMaximizedPanel",
                t!("Maximize Panel"),
            )?,
            &item(
                "workbench.action.toggleSidebarPosition",
                t!("Move Primary Side Bar"),
            )?,
            &separator()?,
            &item("workbench.action.zoomIn", t!("Zoom In"))?,
            &item("workbench.action.zoomOut", t!("Zoom Out"))?,
            &item("workbench.action.zoomReset", t!("Reset Zoom"))?,
        ],
    )?;
    let editor_layout = Submenu::with_items(
        app,
        t!("Editor Layout"),
        true,
        &[
            &item("workbench.action.splitEditorUp", t!("Split Up"))?,
            &item("workbench.action.splitEditorDown", t!("Split Down"))?,
            &item("workbench.action.splitEditorLeft", t!("Split Left"))?,
            &item("workbench.action.splitEditorRight", t!("Split Right"))?,
            &separator()?,
            &item("workbench.action.editorLayoutSingle", t!("Single"))?,
            &item("workbench.action.editorLayoutTwoColumns", t!("Two Columns"))?,
            &item(
                "workbench.action.editorLayoutThreeColumns",
                t!("Three Columns"),
            )?,
            &item("workbench.action.editorLayoutTwoRows", t!("Two Rows"))?,
            &item(
                "workbench.action.editorLayoutTwoByTwoGrid",
                t!("Grid (2x2)"),
            )?,
        ],
    )?;
    let view_menu = Submenu::with_items(
        app,
        t!("View"),
        true,
        &[
            &item("workbench.action.showCommands", t!("Command Palette…"))?,
            &separator()?,
            &appearance,
            &editor_layout,
            &separator()?,
            &item("workbench.view.explorer", t!("Explorer"))?,
            &item("workbench.view.search", t!("Search"))?,
            &item("workbench.view.scm", t!("Source Control"))?,
            &item("workbench.view.debug", t!("Run"))?,
            &item("workbench.view.extensions", t!("Extensions"))?,
            &separator()?,
            &item("workbench.actions.view.problems", t!("Problems"))?,
            &item("workbench.action.output.toggleOutput", t!("Output"))?,
            &item("workbench.debug.action.toggleRepl", t!("Debug Console"))?,
            &item("workbench.action.terminal.toggleTerminal", t!("Terminal"))?,
            &separator()?,
            &item("editor.action.toggleWordWrap", t!("Word Wrap"))?,
            &item("editor.action.toggleMinimap", t!("Minimap"))?,
        ],
    )?;

    let go_menu = Submenu::with_items(
        app,
        t!("Go"),
        true,
        &[
            &item("workbench.action.navigateBack", t!("Back"))?,
            &item("workbench.action.navigateForward", t!("Forward"))?,
            &separator()?,
            &item("workbench.action.quickOpen", t!("Go to File..."))?,
            &item(
                "workbench.action.showAllSymbols",
                t!("Go to Symbol in Workspace..."),
            )?,
            &separator()?,
            &item(
                "workbench.action.gotoSymbol",
                t!("Go to Symbol in Editor..."),
            )?,
            &item("editor.action.revealDefinition", t!("Go to Definition"))?,
            &item("editor.action.goToReferences", t!("Go to References"))?,
            &separator()?,
            &item("workbench.action.gotoLine", t!("Go to Line/Column..."))?,
            &item("editor.action.jumpToBracket", t!("Go to Bracket"))?,
            &separator()?,
            &item("editor.action.marker.nextInFiles", t!("Next Problem"))?,
            &item("editor.action.marker.prevInFiles", t!("Previous Problem"))?,
        ],
    )?;

    let new_breakpoint = Submenu::with_items(
        app,
        t!("New Breakpoint"),
        true,
        &[
            &item(
                "editor.debug.action.conditionalBreakpoint",
                t!("Conditional Breakpoint..."),
            )?,
            &item(
                "editor.debug.action.toggleInlineBreakpoint",
                t!("Inline Breakpoint"),
            )?,
            &item(
                "workbench.debug.viewlet.action.addFunctionBreakpointAction",
                t!("Function Breakpoint..."),
            )?,
            &item("editor.debug.action.addLogPoint", t!("Logpoint..."))?,
        ],
    )?;
    let run_menu = Submenu::with_items(
        app,
        t!("Run"),
        true,
        &[
            &item("workbench.action.debug.start", t!("Start Debugging"))?,
            &item("workbench.action.debug.run", t!("Run Without Debugging"))?,
            &item("workbench.action.debug.stop", t!("Stop Debugging"))?,
            &item("workbench.action.debug.restart", t!("Restart Debugging"))?,
            &separator()?,
            &item(
                "workbench.action.debug.configure",
                t!("Open Configurations"),
            )?,
            &item("debug.addConfiguration", t!("Add Configuration..."))?,
            &separator()?,
            &item("workbench.action.debug.stepOver", t!("Step Over"))?,
            &item("workbench.action.debug.stepInto", t!("Step Into"))?,
            &item("workbench.action.debug.stepOut", t!("Step Out"))?,
            &item("workbench.action.debug.continue", t!("Continue"))?,
            &separator()?,
            &item(
                "editor.debug.action.toggleBreakpoint",
                t!("Toggle Breakpoint"),
            )?,
            &new_breakpoint,
            &separator()?,
            &item(
                "workbench.debug.viewlet.action.enableAllBreakpoints",
                t!("Enable All Breakpoints"),
            )?,
            &item(
                "workbench.debug.viewlet.action.disableAllBreakpoints",
                t!("Disable All Breakpoints"),
            )?,
            &item(
                "workbench.debug.viewlet.action.removeAllBreakpoints",
                t!("Remove All Breakpoints"),
            )?,
        ],
    )?;

    let terminal_menu = Submenu::with_items(
        app,
        t!("Terminal"),
        true,
        &[
            &item("workbench.action.terminal.new", t!("New Terminal"))?,
            &item("workbench.action.terminal.split", t!("Split Terminal"))?,
            &separator()?,
            &item("workbench.action.tasks.runTask", t!("Run Task..."))?,
            &item("workbench.action.tasks.build", t!("Run Build Task..."))?,
            &item(
                "workbench.action.terminal.runActiveFile",
                t!("Run Active File"),
            )?,
            &item(
                "workbench.action.terminal.runSelectedText",
                t!("Run Selected Text"),
            )?,
            &separator()?,
            &item(
                "workbench.action.tasks.showTasks",
                t!("Show Running Tasks..."),
            )?,
            &item(
                "workbench.action.tasks.restartTask",
                t!("Restart Running Task..."),
            )?,
            &item("workbench.action.tasks.terminate", t!("Terminate Task..."))?,
            &separator()?,
            &item(
                "workbench.action.tasks.configureTaskRunner",
                t!("Configure Tasks..."),
            )?,
            &item(
                "workbench.action.tasks.configureDefaultBuildTask",
                t!("Configure Default Build Task..."),
            )?,
        ],
    )?;

    let window_menu = Submenu::with_id_and_items(
        app,
        WINDOW_SUBMENU_ID,
        t!("Window"),
        true,
        &[
            &PredefinedMenuItem::minimize(app, own(t!("Minimize")).as_deref())?,
            &PredefinedMenuItem::maximize(app, own(t!("Zoom")).as_deref())?,
            &separator()?,
            &item(NEW_WINDOW, t!("New Window"))?,
        ],
    )?;

    let show_commands = item("workbench.action.showCommands", t!("Show All Commands"))?;
    #[cfg(target_os = "macos")]
    let help_menu =
        Submenu::with_id_and_items(app, HELP_SUBMENU_ID, t!("Help"), true, &[&show_commands])?;
    #[cfg(not(target_os = "macos"))]
    let help_menu = Submenu::with_id_and_items(
        app,
        HELP_SUBMENU_ID,
        t!("Help"),
        true,
        &[
            &show_commands,
            &separator()?,
            &install,
            &uninstall,
            &separator()?,
            &check_for_updates,
            &separator()?,
            &about,
        ],
    )?;

    let menu = Menu::with_items(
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
    )?;
    if cfg!(not(target_os = "macos")) {
        underline(menu.items()?)?;
    }
    Ok(menu)
}

/// Gives every item a letter that chooses it, as menus have on Windows and
/// Linux: Alt with that of a menu, and then that of an item.
fn underline<R: Runtime>(items: Vec<MenuItemKind<R>>) -> tauri::Result<()> {
    let mut used = HashSet::new();
    for item in items {
        // Recent files may all begin with the same letters.
        if item.id().as_ref().starts_with(RECENT_PREFIX) {
            continue;
        }
        match item {
            MenuItemKind::Submenu(menu) => {
                if let Some(text) = underlined(&menu.text()?, &mut used) {
                    menu.set_text(text)?;
                }
                underline(menu.items()?)?;
            }
            MenuItemKind::MenuItem(item) => {
                if let Some(text) = underlined(&item.text()?, &mut used) {
                    item.set_text(text)?;
                }
            }
            MenuItemKind::Check(item) => {
                if let Some(text) = underlined(&item.text()?, &mut used) {
                    item.set_text(text)?;
                }
            }
            MenuItemKind::Predefined(item) => {
                if let Some(text) = underlined(&item.text()?, &mut used) {
                    item.set_text(text)?;
                }
            }
            MenuItemKind::Icon(_) => {}
        }
    }
    Ok(())
}

/// `label` with "&" before a letter that none of `used` is, the first of a
/// word if there is one. None if it has one already, or none is left.
fn underlined(label: &str, used: &mut HashSet<char>) -> Option<String> {
    let plain = label.replace("&&", "  ");
    if let Some(at) = plain.find('&') {
        used.extend(
            plain[at + 1..]
                .chars()
                .next()
                .map(|c| c.to_ascii_lowercase()),
        );
        return None;
    }
    let letters = || {
        plain
            .char_indices()
            .filter(|(_, c)| c.is_ascii_alphanumeric())
    };
    let begins = |at: usize| !plain[..at].ends_with(|c: char| c.is_alphanumeric() || c == '\'');
    let (at, letter) = letters()
        .filter(|(at, _)| begins(*at))
        .chain(letters())
        .find(|(_, c)| !used.contains(&c.to_ascii_lowercase()))?;
    used.insert(letter.to_ascii_lowercase());
    Some(format!("{}&{}", &label[..at], &label[at..]))
}

/// GTK gives a key to the menu first, and only what that leaves to the page.
/// Here it is the other way round, as on the other systems: F5 in a page may
/// be something else than in the menu, and so may Alt+F in a terminal.
#[cfg(target_os = "linux")]
pub fn page_first<R: Runtime>(window: &tauri::WebviewWindow<R>) -> tauri::Result<()> {
    use gtk::glib::Propagation;
    use gtk::prelude::*;
    window.with_webview(|webview| {
        let top = webview.inner().toplevel();
        let Some(window) = top.and_then(|top| top.downcast::<gtk::Window>().ok()) else {
            return;
        };
        window.connect_key_press_event(|window, event| {
            // WebKit takes a key at once, and gives it back if the page does not want it.
            if !window.propagate_key_event(event) {
                window.activate_key(event);
            }
            Propagation::Stop
        });
    })
}

/// Opens the menu with this letter, or goes to the menu bar without one, as
/// Alt does. The page asks for it: WebView2 gives no key to the window.
#[cfg(windows)]
#[tauri::command]
pub fn menu_open<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    letter: Option<char>,
) -> Result<(), String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, SC_KEYMENU, WM_SYSCOMMAND};
    let handle = window.hwnd().map_err(|err| err.to_string())?;
    // SAFETY: a message with two numbers, to a window of this app.
    let sent = unsafe {
        PostMessageW(
            handle.0,
            WM_SYSCOMMAND,
            SC_KEYMENU as usize,
            letter.map_or(0, |letter| letter as isize),
        )
    };
    match sent {
        0 => Err(std::io::Error::last_os_error().to_string()),
        _ => Ok(()),
    }
}

// ---- The recent list, which the menu shows ----

#[tauri::command]
pub fn recent_add<R: Runtime>(
    app: AppHandle<R>,
    store: State<'_, StateStore>,
    path: PathBuf,
    kind: RecentKind,
) {
    store.add_recent(&path, kind);
    refresh(&app);
}

#[tauri::command]
pub fn recent_remove<R: Runtime>(app: AppHandle<R>, store: State<'_, StateStore>, path: String) {
    store.remove_recent(&path);
    refresh(&app);
}

#[tauri::command]
pub fn recent_clear<R: Runtime>(app: AppHandle<R>, store: State<'_, StateStore>) {
    store.clear_recent();
    refresh(&app);
}

pub fn handle_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    match event.id().as_ref() {
        QUIT => quit::request_quit(app),
        INSTALL_SHELL_COMMAND => shell_command::install(app.clone()),
        UNINSTALL_SHELL_COMMAND => shell_command::uninstall(app.clone()),
        CLEAR_RECENT => {
            if let Some(store) = app.try_state::<StateStore>() {
                store.clear_recent();
            }
            refresh(app);
        }
        id => {
            #[cfg(target_os = "linux")]
            if let Some(command) = id.strip_prefix(EDITING_PREFIX) {
                edit(app, command);
            }
            if let Some(command) = id.strip_prefix(COMMAND_PREFIX) {
                dispatch(app, command, Vec::new());
                // Choosing a checked item unticks it, even when the mode stays.
                if APPEARANCE_MODES.iter().any(|(c, _)| *c == command) {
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

/// The window that the user is in.
fn focused<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    app.webview_windows()
        .into_iter()
        .find(|(_, w)| w.is_focused().unwrap_or(false))
        .map(|(label, _)| label)
        .or_else(|| app.state::<WindowRegistry>().last_focused())
        .filter(|label| app.get_webview_window(label).is_some())
}

/// Has the page cut, copy, paste or select all, wherever the cursor is in it.
#[cfg(target_os = "linux")]
fn edit<R: Runtime>(app: &AppHandle<R>, command: &str) {
    use webkit2gtk::WebViewExt;
    let Some(window) = focused(app).and_then(|label| app.get_webview_window(&label)) else {
        return;
    };
    let command = command.to_owned();
    let result = window.with_webview(move |webview| {
        webview.inner().execute_editing_command(&command);
    });
    if let Err(err) = result {
        log::warn!("cannot edit in the page: {err}");
    }
}

/// Sends a command to the focused window, or runs it here if no window can.
fn dispatch<R: Runtime>(app: &AppHandle<R>, command: &str, args: Vec<Value>) {
    let result = match focused(app) {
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
                    .add_filter(
                        t!("Code Workspace"),
                        &[workspace_windows::WORKSPACE_EXTENSION],
                    )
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
    fn items_have_letters_of_their_own() {
        let mut used = HashSet::new();
        let mut next = |label: &str| underlined(label, &mut used);
        assert_eq!(next("New Text File").as_deref(), Some("&New Text File"));
        assert_eq!(next("New Window").as_deref(), Some("New &Window"));
        assert_eq!(next("Cu&t"), None);
        assert_eq!(next("Öffnen Now").as_deref(), Some("Ö&ffnen Now"));
        assert_eq!(next("Tf && x").as_deref(), Some("Tf && &x"));
        assert_eq!(next("文件"), None);
        assert_eq!(next("nw"), None);
        assert_eq!(literal("a & b"), "a && b");
    }

    #[cfg(not(windows))]
    #[test]
    fn paths_in_the_home_folder_use_a_tilde() {
        let home = Path::new("/Users/me");
        assert_eq!(tildify("/Users/me/code/app", Some(home)), "~/code/app");
        assert_eq!(tildify("/Users/me", Some(home)), "/Users/me");
        assert_eq!(tildify("/opt/x", Some(home)), "/opt/x");
        assert_eq!(tildify("/Users/meow/x", Some(home)), "/Users/meow/x");
    }

    #[cfg(not(windows))]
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
