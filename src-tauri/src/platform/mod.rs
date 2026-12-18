//! Platform services (SRS ARC-1): the operating-system facing work the
//! workbench and the editor core build on. Every command here is a thin,
//! testable function behind a `#[tauri::command]` wrapper.

pub mod accessibility;
pub mod agent_process;
pub mod agents;
pub mod archive;
pub mod busy;
pub mod child;
pub mod dap;
pub mod dialog;
pub mod download;
pub mod env;
pub mod error;
pub mod extension_host;
pub mod extensions;
pub mod file_index;
pub mod find_files;
pub mod fonts;
pub mod fs;
pub mod git;
pub mod git_graph;
pub mod git_remote;
pub mod git_snapshot;
pub mod git_worktree;
pub mod globs;
pub mod handoffs;
pub mod key_repeat;
pub mod l10n;
pub mod lane_tools;
pub mod network;
pub mod pasteboard;
pub mod paths;
pub mod search;
pub mod secrets;
pub mod session;
pub mod state;
pub mod transcripts;
pub mod trust;
pub mod update;
pub mod vscode_import;
pub mod walk;
pub mod watch;
pub mod webview_server;
