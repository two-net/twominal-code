//! Platform services (SRS ARC-1): the operating-system facing work the
//! workbench and the editor core build on. Every command here is a thin,
//! testable function behind a `#[tauri::command]` wrapper.

pub mod error;
pub mod fs;
pub mod paths;
