mod launch;
mod menu;
mod shell_command;
mod workspace_windows;

use tauri::{Manager, WindowEvent};

use workspace_windows::WindowRegistry;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // First, so a second launch hands its paths to the running app and
        // exits before anything else starts.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths = launch::parse(&argv, std::path::Path::new(&cwd));
            if let Err(err) = workspace_windows::open(app, paths) {
                eprintln!("twominal-code: cannot open forwarded paths: {err}");
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(WindowRegistry::default())
        .menu(menu::build)
        .on_menu_event(menu::handle_event)
        .on_window_event(|window, event| {
            let registry = window.state::<WindowRegistry>();
            match event {
                WindowEvent::Focused(true) => registry.focused(window.label()),
                WindowEvent::Destroyed => registry.destroyed(window.label()),
                _ => {}
            }
        })
        .setup(|app| {
            // Lossy, like the single-instance plugin: `args()` would panic on
            // a path that is not valid Unicode.
            let argv: Vec<String> = std::env::args_os()
                .map(|arg| arg.to_string_lossy().into_owned())
                .collect();
            let cwd = std::env::current_dir().unwrap_or_default();
            workspace_windows::open(app.handle(), launch::parse(&argv, &cwd))?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
