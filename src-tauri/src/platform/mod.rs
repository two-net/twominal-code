//! Platform services (SRS ARC-1): the operating-system facing work the
//! workbench and the editor core build on. Every command here is a thin,
//! testable function behind a `#[tauri::command]` wrapper.

pub mod dap;
pub mod dialog;
pub mod env;
pub mod error;
pub mod file_index;
pub mod fs;
pub mod git;
pub mod globs;
pub mod key_repeat;
pub mod paths;
pub mod search;
pub mod session;
pub mod state;
pub mod vscode_import;
pub mod walk;
pub mod watch;
