# Twominal Code

<img src="branding/app-icon.svg" alt="" width="96" height="96" align="right" />

Twominal Code is a local-first desktop code editor. It runs VS Code extensions, works with AI coding agents from several vendors through the Agent Client Protocol (ACP), and has Vim editing built in.

**Status:** early development. The workbench is being built ([#2](https://github.com/two-net/twominal-code/issues/2)). So far it has:

- the window layout, the command palette, and the editor with split editor groups and tabs
- the file explorer, and Quick Open with go to file, line and symbol
- search and replace across the folder
- the Settings and Keyboard Shortcuts editors, with `settings.json` and `keybindings.json`
- session restore with hot exit: windows, editors and unsaved changes come back after a quit or a crash
- the integrated terminal: your login shell, several terminals and side-by-side splits, and terminal profiles from `terminal.integrated.*` settings
- Git source control: stage, commit and switch branches from the Source Control view, with Git colours in the explorer and change bars in the editor (it uses your installed `git`)
- multi-root workspaces: several folders in one window, opened from or saved to a VS Code `.code-workspace` file, with search, Quick Open, Git and terminals covering each folder, and settings per folder
- tasks from `.vscode/tasks.json`, run in the terminal; their problem matchers (such as `$tsc`) fill the Problems panel
- Run and Debug from `.vscode/launch.json`: breakpoints (with conditions, hit counts and logpoints, plus function and exception breakpoints), stepping, variables, watch expressions, the call stack and the Debug Console, with `preLaunchTask` and `postDebugTask`. It uses lldb-dap (C, C++, Rust, Swift), debugpy (Python) or Delve (Go) when they are installed, and any other debug adapter you add to the `twominal.debug.adapters` setting
- snippets from your snippet files and `.vscode/*.code-snippets`, and a list of the extensions a workspace recommends (extensions cannot be installed yet)

See [SRS.md](SRS.md) for what it will do, and the issues for progress.

## The `twc` command

`twc` opens files and folders in Twominal Code from a terminal, and starts the app if it isn't running:

```sh
twc .                     # open the current folder
twc ~/src/project         # open a folder
twc notes.md              # open a file (it may not exist yet)
twc team.code-workspace   # open a multi-root workspace
twc                       # bring Twominal Code to the front
twc --help
```

Each folder or workspace opens in its own window; opening it again brings that window to the front. A file opens in the window whose folder (or one of whose workspace folders) contains it, or else in a window of its own. A file that does not exist yet opens empty, and saving creates it.

### Putting `twc` on your PATH

`twc` ships with every installer, next to the app.

- **macOS:** in the app menu, choose **Twominal Code › Install 'twc' Command in PATH**. This links `/usr/local/bin/twc` to the app and asks for your password if that folder needs it.
- **Linux:** the .deb and .rpm packages install `/usr/bin/twc`. For other installs, choose **Help › Install 'twc' Command in PATH**, which links `~/.local/bin/twc`. AppImage is not supported, because it is mounted at a new place on every start.
- **Windows:** choose **Help › Install 'twc' Command in PATH**. This adds the install folder to your user PATH. Open a new terminal afterwards.

The **Uninstall 'twc' Command from PATH** item next to it undoes this.

## Develop

Requires Rust and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

```sh
cargo tauri dev
```

From `src-tauri/`:

```sh
cargo test                              # unit tests
cargo clippy --all-targets -- -D warnings
```

## Build

```sh
cargo tauri build
```

The app's icons are generated from [`branding/app-icon.svg`](branding/app-icon.svg). See the [brand guide](branding/README.md).

## Trademarks

Visual Studio Code is a trademark of Microsoft Corporation. Twominal Code is not affiliated with or endorsed by Microsoft.
