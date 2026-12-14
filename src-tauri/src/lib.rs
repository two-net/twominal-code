mod appearance;
mod launch;
mod menu;
mod platform;
mod shell_command;
mod splash;
mod terminal;
mod workspace_windows;

use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;

use platform::file_index::FileIndexes;
use platform::paths::AppPaths;
use platform::search::Searches;
use platform::session::Quit;
use platform::state::StateStore;
use platform::watch::Watchers;
use terminal::Terminals;
use workspace_windows::WindowRegistry;

pub use platform::lane_tools::{relay as lane_tools_relay, RELAY_ARG as LANE_TOOLS_ARG};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    splash::launched();
    tauri::Builder::default()
        // First, so a second launch hands its paths to the running app and
        // exits before anything else starts.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            // Links have been handed to their plugin, which tells of them below.
            if launch::is_link(&argv) {
                return;
            }
            let paths = launch::parse(&argv, std::path::Path::new(&cwd));
            if let Err(err) = workspace_windows::open(app, paths) {
                log::error!("cannot open forwarded paths: {err}");
            }
        }))
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .targets([
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Stderr),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some(splash::LOG_FILE.into()),
                    }),
                    tauri_plugin_log::Target::new(tauri_plugin_log::TargetKind::Webview),
                ])
                .build(),
        )
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .manage(WindowRegistry::default())
        .manage(Watchers::default())
        .manage(FileIndexes::default())
        .manage(Searches::default())
        .manage(menu::MenuAccelerators::default())
        .manage(appearance::Appearance::default())
        .manage(Quit::default())
        .manage(Terminals::default())
        .manage(platform::dap::DebugAdapters::default())
        .manage(platform::agent_process::AgentProcesses::default())
        .manage(platform::lane_tools::LaneTools::default())
        .manage(platform::agents::Agents::default())
        .manage(platform::extensions::Extensions::default())
        .manage(platform::extension_host::ExtensionHosts::default())
        .manage(platform::trust::Trust::default())
        .manage(platform::secrets::Secrets::default())
        .manage(platform::links::Links::default())
        .menu(menu::build)
        .on_menu_event(menu::handle_event)
        .on_window_event(|window, event| {
            let registry = window.state::<WindowRegistry>();
            match event {
                WindowEvent::Focused(true) => {
                    registry.focused(window.label());
                    workspace_windows::persist_session_soon(window.app_handle());
                }
                WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                    workspace_windows::frame_changed(window)
                }
                WindowEvent::ThemeChanged(theme) => {
                    if let Some(window) = window.get_webview_window(window.label()) {
                        appearance::paint(&window, *theme);
                    }
                }
                WindowEvent::Destroyed => {
                    workspace_windows::window_destroyed(window.app_handle(), window.label());
                    window.state::<Watchers>().window_destroyed(window.label());
                    window
                        .state::<FileIndexes>()
                        .window_destroyed(window.label());
                    window.state::<Searches>().window_destroyed(window.label());
                    window.state::<Terminals>().window_destroyed(window.label());
                    window
                        .state::<platform::dap::DebugAdapters>()
                        .window_destroyed(window.label());
                    window
                        .state::<platform::agent_process::AgentProcesses>()
                        .window_destroyed(window.label());
                    window
                        .state::<platform::lane_tools::LaneTools>()
                        .window_destroyed(window.label());
                    window
                        .state::<platform::extensions::Extensions>()
                        .window_destroyed(window.label());
                    window
                        .state::<platform::extension_host::ExtensionHosts>()
                        .window_destroyed(window.label());
                    window
                        .state::<platform::webview_server::WebviewServer>()
                        .window_destroyed(window.label());
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            workspace_windows::window_context,
            workspace_windows::open_paths,
            workspace_windows::new_window,
            workspace_windows::close_window,
            workspace_windows::window_set_roots,
            workspace_windows::set_window_folder,
            platform::dialog::pick_open_paths,
            platform::key_repeat::key_repeat_set,
            platform::file_index::file_index_open,
            platform::file_index::file_index_close,
            platform::file_index::file_index_changes,
            platform::file_index::file_index_query,
            platform::find_files::find_files,
            platform::search::search_text_start,
            platform::search::search_text_cancel,
            menu::menu_set_accelerators,
            appearance::appearance_set_mode,
            splash::open_logs,
            platform::fs::fs_stat,
            platform::fs::fs_read,
            platform::fs::fs_write,
            platform::fs::fs_list,
            platform::fs::fs_mkdir,
            platform::fs::fs_rename,
            platform::fs::fs_copy,
            platform::fs::fs_delete,
            platform::fs::fs_realpath,
            platform::fs::text_encode,
            platform::watch::watch_start,
            platform::watch::watch_stop,
            platform::state::recent_list,
            platform::state::recent_add,
            platform::state::recent_remove,
            platform::state::recent_clear,
            platform::session::workspace_state_read,
            platform::session::workspace_state_write,
            platform::session::backup_write,
            platform::session::backup_delete,
            platform::session::backup_list,
            platform::session::app_quit,
            shell_command::shell_command_install,
            shell_command::shell_command_uninstall,
            platform::session::restart_safe_mode,
            platform::session::quit_ack,
            platform::session::quit_reply,
            platform::git::git_find,
            platform::git::git_root,
            platform::git::git_init,
            platform::git::git_status,
            platform::git::git_show,
            platform::git::git_stage,
            platform::git::git_unstage,
            platform::git::git_discard,
            platform::git::git_commit,
            platform::git::git_undo_commit,
            platform::git::git_refs,
            platform::git::git_file_history,
            platform::git::git_checkout,
            platform::git::git_create_branch,
            platform::git_snapshot::git_snapshot,
            platform::git_snapshot::git_snapshot_changes,
            platform::git_snapshot::git_snapshot_show,
            platform::git_snapshot::git_snapshot_drop,
            platform::git_worktree::git_worktree_add,
            platform::git_worktree::git_worktree_remove,
            platform::git_worktree::git_merge,
            platform::git_worktree::git_ahead,
            platform::git_worktree::git_merge_abort,
            terminal::terminal_spawn,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_kill,
            terminal::terminal_process,
            terminal::terminal_kill_window,
            terminal::terminal_which,
            terminal::terminal_default_shell,
            platform::env::env_login,
            platform::state::first_run_claim,
            platform::state::first_run_complete,
            platform::vscode_import::vscode_import_sources,
            platform::dap::dap_start,
            platform::dap::dap_send,
            platform::dap::dap_stop,
            platform::dap::dap_kill_window,
            platform::dap::debug_find_adapter,
            platform::agent_process::agent_start,
            platform::agent_process::agent_send,
            platform::agent_process::agent_stop,
            platform::agent_process::agent_kill_window,
            platform::lane_tools::lane_tools_open,
            platform::lane_tools::lane_tools_send,
            platform::lane_tools::lane_tools_close,
            platform::agents::agents_registry,
            platform::agents::agents_installed,
            platform::agents::agents_install,
            platform::agents::agents_remove,
            platform::webview_server::webview_port,
            platform::webview_server::webview_set,
            platform::webview_server::webview_remove,
            platform::extension_host::extension_host_start,
            platform::extension_host::extension_host_send,
            platform::extension_host::extension_host_stop,
            platform::extensions::extensions_search,
            platform::extensions::extensions_versions,
            platform::extensions::extensions_details,
            platform::extensions::extensions_asset,
            platform::extensions::extensions_installed,
            platform::extensions::extensions_install,
            platform::extensions::extensions_read_vsix,
            platform::extensions::extensions_install_vsix,
            platform::extensions::extensions_remove,
            platform::extensions::extensions_disable,
            platform::transcripts::transcript_list,
            platform::links::links_take,
            platform::fonts::fonts_list,
            platform::accessibility::screen_reader_on,
            platform::pasteboard::clipboard_files,
            platform::pasteboard::clipboard_set_files,
            platform::pasteboard::dropped_files,
            platform::trust::trust_list,
            platform::trust::trust_change,
            platform::secrets::secret_get,
            platform::secrets::secret_set,
            platform::secrets::secret_keys,
            platform::transcripts::transcript_write_meta,
            platform::transcripts::transcript_append,
            platform::transcripts::transcript_read,
            platform::transcripts::transcript_delete,
            platform::handoffs::handoff_list,
            platform::handoffs::handoff_write,
            platform::handoffs::handoff_delete,
        ])
        .setup(|app| {
            // Terminals (and git, tasks) need it; it takes a moment.
            platform::env::start();
            let paths = AppPaths::resolve(app.handle())?;
            app.manage(StateStore::load(paths.data_dir.join("state.json")));
            app.manage(platform::webview_server::WebviewServer::new(
                paths.data_dir.join("webview-ports.json"),
            ));
            app.manage(paths);
            platform::git_snapshot::clear(app.handle());
            // Before any window exists, so none opens in the wrong colours.
            appearance::init(app.handle());
            // Lossy, like the single-instance plugin: `args()` would panic on
            // a path that is not valid Unicode.
            let argv: Vec<String> = std::env::args_os()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect();
            let cwd = std::env::current_dir().unwrap_or_default();
            app.manage(launch::SafeMode(launch::safe_mode(&argv)));
            // macOS says by an event what to open, which comes before this.
            let opened = app.deep_link().get_current().ok().flatten();
            let (files, links) = launch::files_and_links(opened.unwrap_or_default());
            let mut paths = launch::parse(&argv, &cwd);
            paths.extend(files);
            workspace_windows::start(app.handle(), paths)?;
            // The menu was built before the recent list and the mode were
            // loaded. The window, and so the splash screen, comes first.
            menu::refresh(app.handle());
            platform::links::arrived(app.handle(), &links);
            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                let (app, urls) = (handle.clone(), event.urls());
                // Not here: a new window asks the plugins, which wait for this
                // to return.
                tauri::async_runtime::spawn(async move {
                    let main = app.clone();
                    let _ = main.run_on_main_thread(move || open_urls(&app, urls));
                });
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            // macOS keeps running with no window open, as VS Code does.
            RunEvent::ExitRequested {
                code: None, api, ..
            } if cfg!(target_os = "macos") => api.prevent_exit(),
            // A click on the Dock icon.
            #[cfg(target_os = "macos")]
            RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => {
                if let Err(err) = workspace_windows::open(app, Vec::new()) {
                    log::error!("cannot show a window: {err}");
                }
            }
            // Windows closing from here on are part of quitting, not of the session.
            RunEvent::ExitRequested { .. } => app.state::<Quit>().set_exiting(),
            RunEvent::Exit => {
                app.state::<Quit>().set_exiting();
                app.state::<platform::agent_process::AgentProcesses>()
                    .end_all();
            }
            _ => {}
        });
}

/// The system asks for these: files, as from "Open With" in Finder, or links.
fn open_urls(app: &tauri::AppHandle, urls: Vec<tauri::Url>) {
    let (files, links) = launch::files_and_links(urls);
    platform::links::arrived(app, &links);
    if files.is_empty() {
        return;
    }
    if let Err(err) = workspace_windows::open(app, files) {
        log::error!("cannot open what the system names: {err}");
    }
}
