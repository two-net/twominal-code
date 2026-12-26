# Platform services and terminals

Part of the [architecture](architecture.md).

`src-tauri/src/platform/` has `fs`, `watch`, `walk`, `file_index`, `search`, `git`, `env` (the login shell's environment), `dap` (debug adapter transport), `git_snapshot` and `git_worktree`, `agent_process` (agents' processes), `agents/` and `extensions/` (their registries; installing and removing them), `download` and `archive` (shared by those two), `lane_tools` (the way from an agent to this app's own tools), `extension_host` (the process that runs extensions, and its messages), `secrets` (what extensions keep secret), `find_files` (finding files by name for them), `transcripts`, `handoffs`, `session` (per-workspace state and backups), `state` (`state.json`; its part `workbench` has what the workbench keeps for every window, through `workbench/session/appState.ts`), `paths`, `dialog` and `vscode_import`.

`src-tauri/src/terminal.rs` has the pseudo-terminal sessions for the integrated terminal and for tasks. `terminal/shell.rs` has shells say what they run.

`src/platform/ipc.ts` is the typed client for the Rust commands, with no logic of its own.

`src/base/` belongs to no component: paths, globs, filters, events, motion, the line diff and three-way merge (`lines.ts`), and how settings merge (`settingsModel.ts`), which the window and the extension host both use.

## Talking to Rust

Two ways:

- **A Tauri command** for a single request and answer, such as `fs_stat` or `git_status`.
- **A `tauri::ipc::Channel`** for anything that streams: file watching, search results, terminal output, the messages of debug adapters, agents and the extension host.

File contents travel as raw bytes, not JSON.

Programs the app starts get the login shell's environment (`platform/env.rs`), so they find the same tools as your terminal. This covers Git, terminals, tasks, debug adapters and agents.

Each of these belongs to its window and ends when the window closes:

- pty sessions
- debug adapters
- agents, and their connections to the lane tools
- watchers

## Three systems

The app is the same on macOS, Windows and Linux (SRS §5.6). `isMac()`, `isWindows()` and `os()` in `src/base/os.ts` are the only way to ask for the system in the window. **`src/platforms.node.test.ts` lists every file that asks, here and in Rust, with the reason.** If it fails, first look for a way that does not need the question.

- **A path is spelled in one way.** Windows takes `C:\x`, `c:\x` and `c:/x` for one file, but the app compares texts. So inside the app it is `c:\x`, as the editor and VS Code have it, and labels show a capital drive (`shown` in `workbench/ui/paths.ts`). What comes from outside goes through `spelled` (`platform/paths.rs`) or `resolvePath` (`src/base/paths.ts`). Join paths with `join`, and compare folders with `isEqualOrParent`.
- **Names that differ only in case** are one file on macOS and Windows, and two on Linux. A change of case alone must never replace another file.
- **What a program starts ends with it.** On Unix that is its process group, on Windows its job (`platform/child.rs`). Windows cannot ask a program without a window to end, so there it is ended at once.
- **A `.cmd` file is run by `cmd.exe`**, which reads its line in its own way. Rust's `Command` quotes for it, and Node does not. `src/base/shells.ts` knows how each shell quotes, for terminals, tasks and such programs.
- **A file that somebody has open** cannot be replaced on Windows, and a virus scanner has each new file open for a moment. `platform/fs.rs` and `extension-host/node/replace.ts` try again for a moment.
- **The page has each key first, and the menu bar what the page leaves.** macOS does that by itself. GTK would ask the menu first (`menu::page_first`), and WebView2 gives the window no key at all, so there the page asks for a menu when nothing wanted Alt with a letter (`workbench/ui/menuKeys.ts`).
- **A window is opened from the event loop.** Windows makes no web view while a page or another program waits for the main thread, and the app would stand still for good. So a command that opens one is `async`, and the work goes back to the main thread (`from_the_loop` in `workspace_windows.rs`).
- **The end of a terminal:** on Windows the output of a pseudo-terminal does not end with its shell. `terminal.rs` waits for the shell, and then closes it.

## When something ends unexpectedly

SRS 5.2, and `npm run crash` tries it (see [Tests](testing.md#tests)).

**Unsaved changes (REL-1).**

- **When a backup is written:** `ChangeTimers` (`base/changeTimers.ts`) waits for a second without a change, but never longer than five after the first one.
- **How:** `BackupFiles` (`editor-core/backupFiles.ts`) has one queue for each backup, so a later one is never overtaken by an earlier one. `backups.ts` uses it for texts, `workbench/editor/documents.ts` for what only an extension understands.
- **Saving:** first the backup, then the file, then the backup goes. `TextFile.doSave` waits for `TextFile.keepSafe`, because a save shortens the file before it writes. **Whatever else writes over a user's unsaved text has to call `backups.ensure(file)` first.**
- **Power loss:** `settle` (`platform/fs.rs`) has the disk keep the order of writes, so a file is never there by name with nothing in it. On macOS that is a barrier, which costs much less than waiting until the disk has written everything, so the very last backup can still be lost. `atomic_write` does it before the rename, and `WriteOptions.sync` asks for it when the user's own file is written in place.
- **Restoring:** a backup also has the version of the file it belongs to, its encoding and its line ends. So a file that changed on the disk meanwhile gives the usual question on saving. A text whose file cannot be read is shown all the same (`TextFile.restored`).
- **Windows:** `windows_to_restore` (`workspace_windows.rs`) adds every window that has backups to those that the settings name. A window whose folder is gone gives its backups to a new empty one.

**Processes (REL-2).** The extension host and each agent are processes of their own, and end alone. The page of a window is one, too: if it ends, `pages.rs` frees what belonged to it, as when a window closes, and loads it again. After three times in five minutes it asks first, since something in the page may end it each time. `WindowContext.recovered` tells the new page, which tells the user. On Windows all pages share one browser process. If that ends, no page can be loaded again, and the app offers to restart.

**A panic** in Rust ends its thread or fails its command, not the app, and the log has it. So releases are built with `panic = "unwind"`, and `pages.rs` does not compile without it.

**No network (REL-3).** `workbench/network.ts` has the signal `offline`, for whoever shows an agent feature. `network_online` (`platform/network.rs`) asks the system whether it has a route to the internet, by connecting a UDP socket to an address that is reserved for documentation. **That sends nothing**, so no server hears of it (SEC-3). It asks only while such a feature is on the screen, and again and again only while there is no network or an agent works. Nothing is blocked by it: a route does not mean that a server answers, and an agent may use a model on this computer.

## Nothing is sent

The app has no telemetry (SEC-3), and sends no code and no prompts (SEC-4). There is one way to ask the web, `platform/download.rs`, and it can only get files. Besides the two registries, only `platform/update.rs` uses it: for new versions of the app, from its own releases (UPD-1). The pictures in an extension's README are what the registries offer, too, but can be on any server (`extensions_picture`): over HTTPS only, and not on this computer. The window cannot reach another host at all, because of the content security policy. `src/privacy.node.test.ts` holds this: it names every module that opens a connection and every address. **If it fails, do not just add your file to its list.** Say in the README what is sent and when, as it does for the two registries. `extensions/host/telemetrySettings.ts` tells extensions that telemetry is off, whatever a settings file says, and the built-in extensions are put together without Microsoft's.

## Files on disk

All local and human-readable (ARC-6). The README lists them, under "Where Twominal Code keeps its files". Writes are atomic, apart from those to the user's own files, which are written in place so that links, rights and watchers keep working. JSONC files are changed with `jsonc-parser` edits, so their comments survive.
