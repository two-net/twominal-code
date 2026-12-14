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

## When something ends unexpectedly

SRS 5.2, and `npm run crash` tries it (see [Tests](testing.md#tests)).

**Unsaved changes (REL-1).**

- **When a backup is written:** `ChangeTimers` (`base/changeTimers.ts`) waits for a second without a change, but never longer than five after the first one.
- **How:** `BackupFiles` (`editor-core/backupFiles.ts`) has one queue for each backup, so a later one is never overtaken by an earlier one. `backups.ts` uses it for texts, `workbench/editor/documents.ts` for what only an extension understands.
- **Saving:** first the backup, then the file, then the backup goes. `TextFile.doSave` waits for `TextFile.keepSafe`, because a save shortens the file before it writes. **Whatever else writes over a user's unsaved text has to call `backups.ensure(file)` first.**
- **Power loss:** `settle` (`platform/fs.rs`) has the disk keep the order of writes, so a file is never there by name with nothing in it. On macOS that is a barrier, which costs much less than waiting until the disk has written everything, so the very last backup can still be lost. `atomic_write` does it before the rename, and `WriteOptions.sync` asks for it when the user's own file is written in place.
- **Restoring:** a backup also has the version of the file it belongs to, its encoding and its line ends. So a file that changed on the disk meanwhile gives the usual question on saving. A text whose file cannot be read is shown all the same (`TextFile.restored`).
- **Windows:** `windows_to_restore` (`workspace_windows.rs`) adds every window that has backups to those that the settings name. A window whose folder is gone gives its backups to a new empty one.

**Processes (REL-2).** The extension host and each agent are processes of their own, and end alone. The page of a window is one, too: if it ends on macOS, `pages.rs` frees what belonged to it, as when a window closes, and loads it again. After three times in five minutes it asks first, since something in the page may end it each time. `WindowContext.recovered` tells the new page, which tells the user. Tauri reports this on macOS only.

**A panic** in Rust ends its thread or fails its command, not the app, and the log has it. So releases are built with `panic = "unwind"`, and `pages.rs` does not compile without it.

**No network (REL-3).** `workbench/network.ts` has the signal `offline`, for whoever shows an agent feature. `network_online` (`platform/network.rs`) asks the system whether it has a route to the internet, by connecting a UDP socket to an address that is reserved for documentation. **That sends nothing**, so no server hears of it (SEC-3). It asks only while such a feature is on the screen, and again and again only while there is no network or an agent works. Nothing is blocked by it: a route does not mean that a server answers, and an agent may use a model on this computer.

## Nothing is sent

The app has no telemetry (SEC-3), and sends no code and no prompts (SEC-4). There is one way to ask the web, `platform/download.rs`, and it can only get files. The window cannot reach another host at all, because of the content security policy. `src/privacy.node.test.ts` holds this: it names every module that opens a connection and every address. **If it fails, do not just add your file to its list.** Say in the README what is sent and when, as it does for the two registries. `extensions/host/telemetrySettings.ts` tells extensions that telemetry is off, whatever a settings file says, and the built-in extensions are put together without Microsoft's.

## Files on disk

All local and human-readable (ARC-6). The README lists them, under "Where Twominal Code keeps its files". Writes are atomic, apart from those to the user's own files, which are written in place so that links, rights and watchers keep working. JSONC files are changed with `jsonc-parser` edits, so their comments survive.
