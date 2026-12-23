# Architecture

The overview on one page (ARC-7 in [SRS.md](../SRS.md)). Checked for version 0.10.1.

Twominal Code is a [Tauri](https://tauri.app) app. Each window is a web view that runs the workbench, written in TypeScript with Preact and the Monaco editor. The Rust side does what needs the operating system. Extensions run in a Node.js process of their window, and each agent is a process of its own.

## Components

| Component | What it is for | Where | More |
| --- | --- | --- | --- |
| Workbench interface | All that you see, and the services behind it | `src/workbench/`; in `src-tauri/src/` the windows, menus and links | [workbench.md](workbench.md) |
| Editor core | Texts: it loads, changes, saves and backs them up | `src/editor-core/` | [editor-core.md](editor-core.md) |
| Agent host | Agents: their sessions, and what they may do | `src/agent-host/` | [agents.md](agents.md) |
| Extension host | VS Code extensions: it installs and runs them | `src/extension-host/` | [extensions.md](extensions.md) |
| Terminal service | Pseudo-terminals, for the terminal and for tasks | `src-tauri/src/terminal.rs` | [platform.md](platform.md) |
| Platform services | Files, search, Git, processes and the app's state | `src-tauri/src/platform/`, with its client `src/platform/ipc.ts` | [platform.md](platform.md) |

`src/base/` has what any of them may use, and uses none of them. `src/start.ts`, `src/main.tsx`, `src-tauri/src/main.rs` and `src-tauri/src/lib.rs` only put them together.

## What may use what

```mermaid
flowchart LR
  UI[Workbench interface] --> AG[Agent host]
  UI --> EX[Extension host]
  UI --> TS[Terminal service]
  UI --> EC[Editor core]
  AG --> EC
  EX --> EC
  EC --> PS[Platform services]
  TS --> PS
  AG -. ACP .-> AGENTS[(External agents)]
  EX -. extension API .-> EXTS[(VS Code extensions)]
```

A component may use those that its arrows lead to, directly or through others, and no more. What it needs from further up is handed to it: the workbench gives the agent host its `AgentServices`, and the extension host its `WindowServices`.

## Rules

- **One way to Rust.** Only `src/platform/ipc.ts` calls the commands of the Rust side. The workbench may also use Tauri's plugins for windows, menus, dialogs and the clipboard.
- **One way in for each kind of add-on** (ARC-3). Agents come only through ACP, and everything else by others only through the extension API. What differs between agents is data in `src/agent-host/profiles.ts`.
- **One way to change files** (ARC-4): `src/editor-core/workspaceEdit.ts`, for agents as for extensions. So both can be undone, and what is done for an agent is reviewed in its thread.
- **One session, two views** (ARC-5). What happens in a thread belongs in the agent host. The Agents view and the Harness draw it with the same `src/workbench/agents/ThreadBody.tsx`.
- **Local files** (ARC-6). Settings and state are files that people can read, and [README.md](../README.md) lists them. No account and no server of ours is needed.

`src/architecture.node.test.ts` checks this page and the code. If the architecture has to change, change the diagram in SRS.md first, and then this page.

[testing.md](testing.md) says how everything is tested and kept fast, [performance.md](performance.md) has the last results, [compatibility.md](compatibility.md) says which extensions work, and [acceptance.md](acceptance.md) what is open for 1.0.
