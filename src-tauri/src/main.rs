// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::process::ExitCode;

fn main() -> ExitCode {
    // An agent started this to reach the app's own tools. Before anything of
    // the app, which would hand over to the one that runs.
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == twominal_code_lib::LANE_TOOLS_ARG)
    {
        return twominal_code_lib::lane_tools_relay();
    }
    twominal_code_lib::run();
    ExitCode::SUCCESS
}
