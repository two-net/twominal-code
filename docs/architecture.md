# Architecture

Twominal Code is a [Tauri](https://tauri.app) app. Each window is a web view that runs the workbench, written in TypeScript with Preact and the Monaco editor. The Rust side does the work that needs the operating system: files, search, Git, terminals, debug adapters and app state. This page is the one-page overview that [SRS.md](../SRS.md) asks for (ARC-7). Keep it current as the code changes.

## Components

The SRS allows six components (ARC-1). Four exist so far:

| Component | Where | What it does |
| --- | --- | --- |
| Workbench interface | `src/workbench/` | Everything you see and the services behind it. It covers the layout, commands and context keys, key bindings, quick input, editor groups and tabs, the explorer, search, settings and the Keyboard Shortcuts editor. It also has the panels (terminal, Problems, Output, Debug Console), tasks, debugging and source control. |
| Editor core | `src/editor-core/` | Text files and their models. It loads them (decoding), saves them (save participants, conflict checks) and reverts them. It also handles untitled files, hot-exit backups and the Monaco setup. **`workspaceEdit.ts` is the one way to change files programmatically**: search and replace, the settings writers and the VS Code import all use it. Agents and extensions will use it too (ARC-4). |
| Terminal service | `src-tauri/src/terminal.rs` | Pseudo-terminal sessions for the integrated terminal and for tasks. |
| Platform services | `src-tauri/src/platform/` | `fs`, `watch`, `walk`, `file_index`, `search`, `git`, `env` (the login shell's environment), `dap` (debug adapter transport), `session` (per-workspace state and backups), `state` (`state.json`), `paths`, `dialog` and `vscode_import`. |

Not built yet:

- **Agent host** ([#8](https://github.com/two-net/twominal-code/issues/8)): AI coding agents over ACP.
- **Extension host** ([#11](https://github.com/two-net/twominal-code/issues/11)): runs VS Code extensions.

Both will plug into registries the workbench already has:

- commands, key bindings and context keys;
- the settings schema;
- Output channels, and Problems markers by owner;
- symbol providers;
- debug adapters.

Shared code that belongs to no component:

- `src/base/`: paths, globs, filters and events.
- `src/platform/ipc.ts`: a typed client for the Rust commands, with no logic of its own.

The Rust app shell sits outside the components:

- `lib.rs`: plugins, commands and window events.
- `workspace_windows.rs`: one window per folder or workspace.
- `menu.rs`, `launch.rs`, and the `twc` command (`bin/twc.rs`, `shell_command/`).

## Dependencies point one way

```mermaid
flowchart LR
  UI[Workbench interface] --> TS[Terminal service]
  UI --> EC[Editor core]
  EC --> PS[Platform services]
  TS --> PS
```

The workbench may use the editor core. The editor core never imports from the workbench. Both reach Rust only through `src/platform/ipc.ts`.

## Talking to Rust

Two ways:

- **A Tauri command** for a single request and answer, such as `fs_stat` or `git_status`.
- **A `tauri::ipc::Channel`** for anything that streams: file watching, search results, terminal output, debug adapter messages.

File contents travel as raw bytes, not JSON.

Programs the app starts get the login shell's environment (`platform/env.rs`), so they find the same tools as your terminal. This covers Git, terminals, tasks and debug adapters.

Each of these belongs to its window and ends when the window closes:

- pty sessions
- debug adapters
- watchers

## State in the web view

The workbench keeps state in `@preact/signals`. Services own signals, and views read them. **An effect never writes a signal it reads**: it reads with `peek()` instead.

Settings work as in VS Code:

- **Layers:** default < user < workspace < folder, plus `[language]` sections.
- **Change events:** a change event names the keys that changed, and `e.affects(key)` checks one.

## Files on disk

All local and human-readable (ARC-6). The README lists them, under "Where Twominal Code keeps its files". Writes are atomic. JSONC files are changed with `jsonc-parser` edits, so their comments survive.

## Tests

- **Front end:** vitest, next to the code (`*.test.ts`).
- **Rust:** unit tests in each module, run on temporary folders and repositories.

`npm run check`, `npm test`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` and `cargo test` must all pass before each commit.
