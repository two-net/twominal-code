# Twominal Code: Software Requirements Specification

| | |
|---|---|
| Document | SRS.md |
| Version | 0.1 (draft for review) |
| Date | 11 December 2026 |

## 1. Introduction

### 1.1 Purpose

This document states what Twominal Code must do and how well it must do it. It is the reference for design, implementation and acceptance testing.

### 1.2 Scope

Twominal Code is a desktop code editor in the style of Visual Studio Code. It has three defining traits:

- a familiar editing workbench that runs existing VS Code extensions,
- AI coding agents from several vendors, working side by side through one open protocol,
- a keyboard-first experience with Vim editing built in.

**This document specifies no technology stack.** It does not name programming languages, frameworks, runtimes or UI toolkits. It names protocols and formats only where the product must interoperate with something outside itself: the Agent Client Protocol, the VS Code extension format and API, and the extension registry. How the product is built is a design decision.

### 1.3 Definitions

| Term | Meaning |
|---|---|
| ACP | Agent Client Protocol. An open protocol through which an editor (the client) starts and drives a coding agent. |
| Agent | An external program that speaks ACP, such as Claude, Gemini, GPT (Codex) or Grok. |
| Session | One conversation with one agent on one project. It appears as a *thread* in the Agent Panel and as a *lane* in the Harness. |
| Agent Panel | A docked panel for working with one session beside the code, modeled on Zed. |
| Harness | A view that shows several sessions side by side with one prompt composer, modeled on Krypton. |
| Extension | A VS Code extension: a package with a VS Code manifest. |
| VSIX | The packaged file format of a VS Code extension. |
| Tool server | A program that offers tools to an agent through the Model Context Protocol (MCP). |
| Workbench | The main window: editors, side bar, panels and status bar. |

### 1.4 Conventions

- Requirements use "shall" and carry an ID such as `TH-2`.
- Priority: **M** = must have for 1.0, **S** = should have for 1.0 (may slip), **C** = could have later.
- Time limits and similar numbers are targets, to be confirmed on the reference hardware (Q2).

### 1.5 References

1. Agent Client Protocol: https://agentclientprotocol.com
2. ACP Registry: https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json
3. VS Code Extension API: https://code.visualstudio.com/api
4. VS Code extension manifest: https://code.visualstudio.com/api/references/extension-manifest
5. Open VSX Registry: https://open-vsx.org
6. Visual Studio Code: https://github.com/microsoft/vscode
7. Zed: https://github.com/zed-industries/zed (external agents: https://zed.dev/docs/ai/external-agents)
8. Krypton: https://github.com/wk-j/krypton

## 2. Overall description

### 2.1 Product perspective

Twominal Code is a standalone, local-first desktop application. It needs no account and no backend service of its own. It depends on two outside ecosystems that it does not control:

- **Agents.** AI comes from external agent programs that the user installs and signs in to. Twominal Code starts them and talks to them over ACP.
- **Extensions.** Language support and most add-on features come from VS Code extensions.

### 2.2 Users

| User | Needs |
|---|---|
| Developer moving from VS Code | Extensions, settings, keybindings and projects keep working. |
| Keyboard-first developer | Vim editing and full keyboard control, with no mouse required. |
| Developer delegating to AI | Several agents at once, clear permissions and easy review of their changes. |

### 2.3 Requested features and where they are specified

| Requested | Specified in |
|---|---|
| Application like Visual Studio Code | 3.2 Workbench |
| Named Twominal Code | 3.1 Product identity |
| AI like Krypton | 3.10 Harness |
| AI like Zed | 3.9 Agent Panel |
| Animation | 3.5 Animation |
| Auto-update | 3.12 Updates |
| Claude, Gemini, GPT and Grok over ACP | 3.8 Agents and ACP, 4.2 Agents |
| Dark / light / system, system as default | 3.3 Appearance |
| Font ligatures | 3.4 Typography |
| Simple architecture | 5.5 Architecture |
| Splash screen | 3.6 Splash screen |
| Vim | 3.7 Vim mode |
| VS Code extensions compatible | 3.11 Extension compatibility |

### 2.4 Assumptions

These fill gaps in the request. Each can change without restructuring the document.

| ID | Assumption |
|---|---|
| A1 | Twominal Code is a desktop application for macOS, Windows and Linux. |
| A2 | All AI features go through ACP agents. The product ships no model access of its own. |
| A3 | Vim mode is built in and on by default. First-run setup lets the user turn it off. |
| A4 | Font ligatures are on by default. |
| A5 | The Gemini profile defaults to Google Antigravity, because Gemini CLI stopped serving consumer Google sign-ins on 18 June 2026. |
| A6 | Extensions come from an Open VSX-compatible registry and from VSIX files. |

### 2.5 Constraints

| ID | Constraint |
|---|---|
| C1 | The terms of Microsoft's Visual Studio Marketplace limit its use to Microsoft products. Twominal Code cannot use it as an extension source. |
| C2 | Some Microsoft-published extensions (for example C/C++ and Pylance) are licensed or built to run only in Microsoft products and cannot be supported. |
| C3 | "Visual Studio Code" is Microsoft's name. Twominal Code may state compatibility with it but needs its own name, icon and look. |
| C4 | Agent vendors set terms for third-party clients. A recurring rule is that account credentials stay inside the vendor's own agent (ACP-8). |
| C5 | VS Code extensions are programs written against the VS Code API, and they expect its runtime environment. Providing that environment is part of section 3.11, even though this document names no stack. |

## 3. Functional requirements

Which test is for which requirement is in [docs/acceptance.md](docs/acceptance.md).

### 3.1 Product identity

| ID | Requirement | P |
|---|---|---|
| ID-1 | The product shall be named "Twominal Code" in the window title, About dialog, splash screen, installer and documentation. | M |
| ID-2 | The product shall have its own icon and visual identity and shall not present Microsoft's product name or logo as its own. | M |
| ID-3 | The product shall provide a command-line launcher, `twc`, that opens files and folders (Q4). | S |

### 3.2 Workbench

| ID | Requirement | P |
|---|---|---|
| WB-1 | The main window shall provide an activity bar, side bar, editor area, bottom panel and status bar. Each shall be showable, hideable and resizable. | M |
| WB-2 | The user shall be able to open a folder as a workspace. | M |
| WB-3 | A workspace shall support several root folders. | S |
| WB-4 | The editor shall support tabs, side-by-side and stacked split groups, multiple cursors, find and replace with regular expressions, code folding, bracket matching, auto-indent and unlimited undo and redo. | M |
| WB-5 | The file explorer shall create, rename, move and delete files and folders, and shall reflect changes made outside the product. | M |
| WB-6 | Quick open shall find files by name, the command palette shall list every command, and go-to shall jump to a line or symbol. | M |
| WB-7 | Search shall find and replace across the workspace with include and exclude patterns, and shall respect ignore files. | M |
| WB-8 | The integrated terminal shall support several terminals, splits and the user's default shell. | M |
| WB-9 | The source control view shall show Git status and diffs, and shall stage, commit and switch branches. | M |
| WB-10 | Settings shall exist at user and workspace level, editable through a settings screen and as text. Changes shall apply without restart unless a setting states otherwise. | M |
| WB-11 | Default keybindings shall match VS Code's defaults, and the user shall be able to change any of them. | M |
| WB-12 | The product shall open an existing VS Code project unchanged and honor its `.vscode` settings, tasks, launch configurations and extension recommendations. | M |
| WB-13 | A run-and-debug view shall provide breakpoints, call stack, variables and a debug console, driven by debugger extensions. | S |
| WB-14 | Problems and Output panels shall collect diagnostics and logs. | S |
| WB-15 | First-run setup shall offer to import settings, keybindings and snippets from an installed VS Code. | S |
| WB-16 | On restart the product shall restore windows, open editors and unsaved changes. | M |
| WB-17 | PDF files shall open in a viewer with find, an outline and small pictures of the pages. The user shall be able to fill in and save their forms, and to give a selected passage to an agent. The product shall not run scripts that are in a PDF. | S |
| WB-18 | Video files that the system can play shall open in a player: MP4, QuickTime and WebM. It shall play them without reading the whole file into memory, go from picture to picture, and follow the file when it changes. The user shall be able to give a picture to an agent, with its time. | S |

### 3.3 Appearance

| ID | Requirement | P |
|---|---|---|
| TH-1 | The product shall offer three appearance modes: Dark, Light and System. | M |
| TH-2 | System shall be the default on first launch. | M |
| TH-3 | In System mode the product shall follow the operating system's appearance and shall switch within one second of a change, without restart. | M |
| TH-4 | The active mode shall apply to every surface: workbench, editor, terminal, Agent Panel, Harness, dialogs, splash screen and views contributed by extensions. | M |
| TH-5 | The product shall ship one dark and one light theme. Body text in both shall meet a contrast ratio of at least 4.5:1. | M |
| TH-6 | The user shall be able to choose which installed theme is used for Dark and which for Light, including themes from extensions. | S |
| TH-7 | The chosen mode and themes shall persist across restarts. | M |

### 3.4 Typography

| ID | Requirement | P |
|---|---|---|
| FNT-1 | The editor shall render programming ligatures when the selected font provides them. | M |
| FNT-2 | Ligatures shall also render in the terminal and in code shown in agent transcripts and diffs. | M |
| FNT-3 | Ligatures shall be switchable separately for the editor and the terminal, and shall be on by default. | M |
| FNT-4 | Ligatures shall not change column alignment, cursor movement or selection. Every source character shall stay individually addressable. | M |
| FNT-5 | The product shall ship a default monospaced font that includes ligatures. | S |
| FNT-6 | The user shall be able to turn individual font features (such as stylistic sets) on or off per font. | S |

### 3.5 Animation

| ID | Requirement | P |
|---|---|---|
| ANI-1 | State changes shall be animated: opening and closing the side bar and panels, switching and reordering tabs, creating and closing splits, opening palettes, showing notifications and switching appearance mode. | M |
| ANI-2 | Caret movement and scrolling shall have smooth variants, each switchable. | S |
| ANI-3 | Agent activity shall be animated. Streamed text shall appear progressively, and the busy, waiting and needs-permission states shall each have a distinct indicator that does not rely on color alone. | M |
| ANI-4 | A motion setting shall offer Full, Reduced and Off. Its default shall follow the operating system's reduced-motion preference. | M |
| ANI-5 | Animation shall never delay input. Keystrokes and commands shall take effect while an animation runs, and any animation shall be interruptible. | M |
| ANI-6 | Interface transitions shall last at most 200 ms. | M |
| ANI-7 | Nothing shall flash more than three times per second. | M |
| ANI-8 | No animation shall run continuously while the product is idle. | S |

### 3.6 Splash screen

| ID | Requirement | P |
|---|---|---|
| SPL-1 | A splash screen shall appear within 500 ms of launch and stay until the workbench accepts input. | M |
| SPL-2 | It shall show the product name, logo and version. | M |
| SPL-3 | It shall match the active appearance mode, so that a dark setup never shows a light flash. | M |
| SPL-4 | It shall show the current startup stage, such as restoring the session or loading extensions. | S |
| SPL-5 | It shall never lengthen startup. It shall close as soon as the workbench is ready, with an exit transition of at most 200 ms. | M |
| SPL-6 | It shall be animated under the Full motion setting and static under Reduced and Off. | M |
| SPL-7 | If startup takes longer than 15 seconds or fails, it shall name the stage involved and offer to open the logs or restart in safe mode (EXT-14). | M |
| SPL-8 | It shall appear only when the application starts, not for additional windows. | M |
| SPL-9 | A setting shall turn it off. | S |

### 3.7 Vim mode

| ID | Requirement | P |
|---|---|---|
| VIM-1 | Vim mode shall be built in and shall need no extension. A setting and a command shall turn it on and off. | M |
| VIM-2 | It shall provide Normal, Insert, Replace, Visual (character, line and block), Operator-pending and Command-line modes. | M |
| VIM-3 | It shall support counts and the standard motions: character, word, line, paragraph, screen, matching bracket, find-in-line and search (`/`, `?`, `n`, `N`, `*`, `#`). | M |
| VIM-4 | It shall support the operators delete, change, yank, put, indent, format and case change, combined with motions and text objects (word, quotes, brackets, tag, paragraph), and repeat with `.`. | M |
| VIM-5 | It shall support registers (unnamed, named and system clipboard), marks and macros. | M |
| VIM-6 | The command line shall support at least `:w`, `:q`, `:wq`, `:x`, `:e`, `:{line}`, `:s` with ranges and flags, `:noh`, `:sp`, `:vs`, `:bn` and `:bp`. | M |
| VIM-7 | The status bar and the cursor shape shall show the current mode, and pending keys shall be visible. | M |
| VIM-8 | Editor features from extensions (completion, code actions, rename, go to definition, hover) shall work in Vim mode and have default Vim-style keys. | M |
| VIM-9 | The user shall be able to define key mappings per mode and a leader key in settings. | S |
| VIM-10 | Lists, the file explorer, palettes, agent transcripts and the Harness shall accept Vim-style navigation keys. | S |
| VIM-11 | When a third-party Vim extension is enabled, built-in Vim mode shall switch off and say so. | S |
| VIM-12 | Comment and surround operators shall be available. | C |

### 3.8 Agents and ACP

| ID | Requirement | P |
|---|---|---|
| ACP-1 | The product shall act as an ACP client. Every AI feature shall reach its agent through ACP and through no vendor-specific protocol. | M |
| ACP-2 | The product shall implement ACP protocol version 1: capability negotiation, authentication, session creation, prompt turns with streamed updates (messages, thoughts, tool calls, plans, usage), cancellation, permission requests, client-side file access and terminal output. | M |
| ACP-3 | It shall load and resume earlier sessions with agents that support it. | M |
| ACP-4 | Protocol handling shall be separated so that ACP version 2 (in Preview as of December 2026) can be added without changing the features built on top, and so that agents on either version can run side by side. | S |
| ACP-5 | Four agent profiles shall be ready to use: Claude, Gemini, GPT and Grok (routes in 4.2). | M |
| ACP-6 | Agents shall be installed, updated and removed through the public ACP Registry. The four profiles shall be registry entries, not fixed commands. | M |
| ACP-7 | The user shall be able to add any ACP agent by giving a name, launch command, arguments and environment variables. | M |
| ACP-8 | The product shall not collect, store, proxy or share agent account credentials. Sign-in shall happen in the agent's own flow. The product may start that flow and pass environment variables the user has set. | M |
| ACP-9 | Each agent shall run as a separate process started in the project folder. If it exits or crashes, its session shall report it, and other sessions and the editor shall be unaffected. | M |
| ACP-10 | When an agent is missing, outdated or signed out, the session shall say what to install or run. | M |
| ACP-11 | Model and reasoning-effort choices shall be exactly those the agent advertises. The product shall keep no model list of its own. | M |
| ACP-12 | A permission request shall show the operation, its target and, for edits, a diff. The user shall be able to allow once, allow for the rest of the turn, or reject. | M |
| ACP-13 | Each session shall have a permission mode: Ask (default), Accept edits, or Bypass. A session shall keep its mode after a restart, and a new session shall start in the mode the user picked last in the workspace. Any mode other than Ask shall be visibly marked. | M |
| ACP-14 | Agent file access shall be limited to the workspace. Access outside it shall ask in Ask and Accept edits. Bypass shall ask for nothing, outside the workspace included. | M |
| ACP-15 | Tool servers the user has configured shall be passed to agents that accept them. | S |
| ACP-16 | Token, context and cost figures shall be shown when the agent reports them. | S |
| ACP-17 | Transcripts shall be stored locally and stay readable after restart, including for agents that cannot resume. | M |
| ACP-18 | Unknown vendor extensions to the protocol shall be ignored without breaking the session. | M |

### 3.9 Agent Panel

The Agent Panel is the place to work with one session beside the code. It is modeled on Zed.

| ID | Requirement | P |
|---|---|---|
| AP-1 | A dockable panel shall hold a conversation with one session at a time, with a list of threads to switch between, rename and delete. | M |
| AP-2 | A new thread shall start with any installed agent. Several threads, including threads of different agents, shall be able to run at once. | M |
| AP-3 | The user shall be able to add context by mention, attachment or drag: files, folders, selections, symbols, terminal output and images. | M |
| AP-4 | Changes made by an agent shall appear in the editor as diffs that the user accepts or rejects per hunk, per file or all at once, with one view that lists every changed file. | M |
| AP-5 | All file changes of one agent turn shall be reversible as a unit. | S |
| AP-6 | Follow mode shall move the editor to the file and position the agent is working on. The user shall be able to leave and rejoin it. | S |
| AP-7 | A thread shall run either in the current working copy or in its own Git worktree, which the user can merge back or discard. | S |
| AP-8 | Inline assist shall take an instruction for the selection or cursor position and show the result as an inline diff to accept or reject. It shall be served by an ACP agent the user chooses. | M |
| AP-9 | Plans and to-do lists reported by an agent shall be shown and updated live. Tool calls shall be collapsible and show their output. | M |
| AP-10 | Commands that an agent advertises shall be available in the composer. | S |
| AP-11 | The product shall notify the user when a background thread finishes or needs permission. | S |

### 3.10 Harness

The Harness shows several sessions of one project side by side. It is modeled on Krypton's ACP Harness.

| ID | Requirement | P |
|---|---|---|
| HAR-1 | A dedicated view shall show several sessions (lanes) of the same project side by side, each with live status and transcript. | M |
| HAR-2 | The Harness shall start empty. A lane picker shall add a lane for any installed agent, more than one lane per agent shall be allowed, and each lane shall get a unique name such as Claude-1. | M |
| HAR-3 | There shall be one composer. A prompt shall go to exactly one lane, the active one. | M |
| HAR-4 | Each lane shall always show one status: starting, idle, busy, needs permission, waiting for another lane, error or stopped. | M |
| HAR-5 | Everything in the Harness shall be operable from the keyboard: switching lanes, sending, cancelling, answering permissions, adding and closing lanes, scrolling transcripts and opening pickers. | M |
| HAR-6 | A prompt sent to a busy lane shall steer the running turn if the agent supports that, and shall otherwise wait in a visible queue that the user can edit. | M |
| HAR-7 | Lanes and Agent Panel threads shall be the same sessions. Any lane shall open as a thread and any thread as a lane. | M |
| HAR-8 | An agent shall be able to list the other lanes and send a message to one. The message shall arrive as a prompt marked with its sender, the sending lane shall show that it is waiting, and the user shall be able to cancel the wait. | S |
| HAR-9 | The user shall be able to ask one lane to review another lane's uncommitted changes and get the findings back in the requesting lane. | S |
| HAR-10 | A lane shall be able to save a handoff summary, and any lane of any agent shall be able to resume from it. | S |
| HAR-11 | The Harness shall warn when more than one lane can write to the same working copy, and shall mark a permission request that touches a file another lane has changed. | S |
| HAR-12 | Each lane shall show elapsed time, tool-call count and context usage. | S |

### 3.11 Extension compatibility

| ID | Requirement | P |
|---|---|---|
| EXT-1 | VS Code extensions shall install and run without changes by their authors. | M |
| EXT-2 | Extensions shall install from a VSIX file and from an Open VSX-compatible registry whose address is configurable. The product shall search, install, update, enable, disable (globally and per workspace) and uninstall them. | M |
| EXT-3 | The product shall not use Microsoft's Visual Studio Marketplace as a source (C1). | M |
| EXT-4 | The product shall declare the VS Code API version it is compatible with and check each extension's declared engine version against it. An incompatible extension shall be refused with an explanation. | M |
| EXT-5 | Declarative contributions shall work: color, file-icon and product-icon themes, grammars, snippets, language configuration, keybindings, commands, menus, settings, views and view containers, tasks, debuggers and problem matchers. | M |
| EXT-6 | The stable programmatic API shall work: commands, window (editors, messages, pickers, status bar, terminals, tree views), workspace (files, configuration, virtual file systems, events), language features (completion, hover, diagnostics, navigation, rename, formatting, code actions, semantic highlighting, inlay hints), debugging, tasks, source control, testing, authentication and environment. | M |
| EXT-7 | Activation events, lazy activation, extension dependencies and extension packs shall work. | M |
| EXT-8 | Extensions shall run isolated from the interface. A slow or crashed extension shall not block typing, the extension environment shall restart by itself, and the user shall be able to see which extension is slow. | M |
| EXT-9 | Webview panels and custom editors shall work. | S |
| EXT-10 | An untrusted folder shall open in a restricted mode that disables extensions which do not declare support for it. | M |
| EXT-11 | Themes from extensions shall be usable in the Dark and Light slots (TH-6). | S |
| EXT-12 | Proposed (unstable) APIs and extensions restricted to Microsoft products (C2) are not supported. The product documentation shall list known incompatible extensions. | M |
| EXT-13 | Each release shall publish a compatibility result: the 100 most-downloaded extensions on Open VSX are installed, activated and smoke-tested. The 1.0 target is 95 passing. | M |
| EXT-14 | A safe mode shall start the product with every extension disabled. | M |
| EXT-15 | Notebook support and the AI-related extension APIs (chat participants, language-model access, tool contributions) shall work. | C |

### 3.12 Updates

| ID | Requirement | P |
|---|---|---|
| UPD-1 | The product shall look for a newer version of itself in its own releases, download it, verify it against the signature of the release key, and install it when the user restarts, as VS Code does. A setting shall say when it looks, or that it never does. Where the product cannot replace itself, it shall say that there is a newer version and offer its page. | S |
| UPD-2 | The product shall look once a day for newer versions of the installed agents in the ACP Registry, and install those that it can verify (SEC-5). Sessions that run shall keep their version. A version that cannot be verified shall wait for the user. A setting shall turn this off. | S |

## 4. External interfaces

### 4.1 User interface

Every command shall be reachable from the command palette and assignable to a key. No feature shall require a mouse.

### 4.2 Agents

All four profiles use ACP. The table records the route each takes as of December 2026. These routes changed several times during 2026, so the ACP Registry is the source of truth (ACP-6) and this table is informative.

| Profile | Agent behind it | How it speaks ACP | Registry ID | Sign-in handled by |
|---|---|---|---|---|
| Claude | Claude Agent (Anthropic) | Adapter over the vendor's agent toolkit | `claude-acp` | The agent: Claude account or API key |
| Gemini | Google Antigravity by default, Gemini CLI as an alternative | Natively | `antigravity-acp`, `gemini` | The agent: Google account or API key |
| GPT | Codex (OpenAI) | Adapter over the vendor's own agent interface | `codex-acp` | The agent: ChatGPT account or API key |
| Grok | Grok Build (xAI) | Natively | `grok-build` | The agent: xAI account or API key |

Usage is billed by each vendor to the user's own account. Twominal Code adds no charge and sees no billing data beyond what an agent reports (ACP-16).

### 4.3 Extensions

- Package format: VSIX.
- Manifest and API: as documented by VS Code (references 3 and 4).
- Registry: any service compatible with Open VSX (reference 5).

### 4.4 Operating system

The product shall use these operating system services where they exist: appearance (dark or light), reduced-motion preference, installed fonts, clipboard, default shell, notifications and file associations.

### 4.5 Project files

The product shall read and write standard project files without converting them: the `.vscode` folder, Git repositories and ignore files.

## 5. Quality requirements

### 5.1 Performance

| ID | Requirement | P |
|---|---|---|
| PERF-1 | A cold start shall reach an interactive workbench within 2 seconds with no extensions, and within 4 seconds with 20 common extensions installed. | M |
| PERF-2 | Typing latency in a 10,000-line file shall be at most 16 ms at the median and 50 ms at the 99th percentile. | M |
| PERF-3 | Scrolling and animations shall hold 60 frames per second. | M |
| PERF-4 | Idle processor use shall stay below 1% with one window open and no agent busy. | M |
| PERF-5 | With four busy lanes streaming at once, the interface shall stay above 30 frames per second, and a transcript of 10,000 items shall stay scrollable. | M |
| PERF-6 | A 50 MB text file shall open within 3 seconds and stay editable. | S |

How each is measured, with `npm run perf`, which runs the app as it is released. The results are in [docs/performance.md](docs/performance.md).

| ID | Measured as | Met if |
|---|---|---|
| PERF-1 | From launching the app, which is not running, until its window takes input and has drawn its first frame after that. It restores a session with two files. The median of 10 starts. | 2 s with the extensions that come with the app, 4 s with 20 of the most-downloaded ones as well |
| PERF-2 | From the key until the end of the frame that shows it, in a TypeScript file in a Git repository, with its language features. A key that comes while the window is busy counts from when it came. | 16 ms at the median and 50 ms at the 99th percentile |
| PERF-3 | The time between two frames, while the editor, the Explorer, the terminal and a transcript scroll, and while parts of the window come and go. | At least 59 frames a second on average, and at most 1% of them late by half a frame or more |
| PERF-4 | The processor time of the app and of all processes that belong to it, for one minute, after half a minute of rest. A folder, a file and a terminal are open. | Less than 1% of one processor core |
| PERF-5 | Frames, while four agents send text, code and tool calls at some 150 tokens a second each, and the transcript of one, with 10,000 items, scrolls. | More than 30 frames in every second |
| PERF-6 | From the command to open the file until its text is on the screen. Then keys as for PERF-2. | 3 s, and the limits of PERF-2 |

The reference hardware is in Q2. What the screen itself takes to show a frame is not part of these times.

### 5.2 Reliability

| ID | Requirement | P |
|---|---|---|
| REL-1 | Unsaved changes shall survive a crash or power loss and be restored on the next start. | M |
| REL-2 | A crash of the extension environment or of any agent shall never close a window. Each shall be restartable in place. | M |
| REL-3 | Editing, terminal, Git and installed extensions shall work without a network. Agent features shall show a clear offline state. | S |

How each is checked. `npm run crash` does it in the real app, where the table says so.

| ID | Checked as | Met if |
|---|---|---|
| REL-1 | `npm run crash` ends the app while somebody types without a pause, and while a text of 50 MB is saved, and starts it again. A power loss cannot be tried: the code has the disk keep the order of writes, and the run makes half a file by hand. | At most the last 5 seconds of typing are missing after a crash, a text that was being saved is whole in its file or in its backup, and each window with unsaved changes is back |
| REL-2 | `npm run crash` ends the extension host three times, one of two agents, and the page of the window. | The window stays, whatever else runs goes on, and what ended can be started again where it was |
| REL-3 | `npm run crash` starts the app so that the system lets it, and all that it starts, reach no other computer. | Editing, terminals, Git and installed extensions work, and each place for agents says that there is no network |

### 5.3 Security and privacy

| ID | Requirement | P |
|---|---|---|
| SEC-1 | Agents shall act only within the permissions of ACP-12 to ACP-14. | M |
| SEC-2 | In an untrusted workspace (EXT-10), sessions shall start in Ask mode and Bypass shall be unavailable. | M |
| SEC-3 | The product shall send no telemetry unless the user opts in, and shall work fully with telemetry off. | M |
| SEC-4 | The product itself shall never send code or prompts anywhere. Only agents and extensions that the user installed may do so. | M |
| SEC-5 | Extension and agent downloads shall be verified against the checksum or signature that the registry publishes, and the product shall warn when none exists. | M |
| SEC-6 | Every action an agent takes shall be recorded in its transcript. | M |

How each is checked. An agent is a program of its own that runs with the user's rights. So these hold for what it does through the product and for what it tells of. The README names the limits, under "What an agent may do".

| ID | Checked as | Met if |
|---|---|---|
| SEC-1 | Tests with a scripted agent that asks, and one that does not: for files, commands and the product's own tools, inside and outside the workspace, in each mode. Extensions, tasks and links try to run the commands that answer a request. | What the mode does not allow is asked for before it happens, and only the user can answer |
| SEC-2 | Tests for the modes, for each way to start an agent, and for trust that ends. Claude, Codex and Gemini CLI, as they are installed, open a session in a folder whose settings start programs. | Sessions are in Ask, Bypass is refused, none of the folder's programs runs, and any other agent starts only after a question |
| SEC-3 | `src/privacy.node.test.ts` reads the source for every way to reach the network. The built-in extensions are searched for addresses of telemetry. An extension asks for the telemetry settings while a settings file turns them on. | There is no telemetry, so nothing depends on it, and extensions are told that it is off |
| SEC-4 | The same test, which names every module that opens a connection, and the content security policy. | The product only gets files: from the two registries and the addresses they name, the pictures that an extension's README shows while its page is open, and new versions of itself from its own releases (UPD-1) |
| SEC-5 | Tests with archives that have a wrong checksum or none, and with npm packages that have none. Real agents are installed from the registry, and npm is given a wrong checksum by hand. | A wrong checksum ends the installation, and a missing one asks first |
| SEC-6 | A scripted agent does one of each, and the log on the disk is read back without closing the app. Writing fails for a while. | No action is missing, and their order is right. What is done where there is no thread is in a record of its own |

### 5.4 Usability and accessibility

| ID | Requirement | P |
|---|---|---|
| ACC-1 | Every feature shall be operable by keyboard alone. | M |
| ACC-2 | Status shall never be conveyed by color alone. | M |
| ACC-3 | The editor, lists and dialogs shall work with screen readers. | S |
| ACC-4 | Interface zoom and font sizes shall be adjustable. | S |
| ACC-5 | The interface shall be ready for translation. English is the only language required for 1.0. | S |

How each is checked. `npm run access` opens each view in the real app and looks at it in the ways named below. It is run by hand. How the interface sounds cannot be measured: for ACC-3, a person has to listen.

| ID | Checked as | Met if |
|---|---|---|
| ACC-1 | `npm run access -- keys`: Tab and the arrow keys in each view, F6 around the window, and parts that close while they have the focus. `commandReach.test.tsx` starts the workbench and lists its commands. | Every control is reached, one can always see where the focus is, and it is never lost. The palette has every command, or the test has the reason why not |
| ACC-2 | Tests for how each state is drawn and named: breakpoints, changes, coverage, Git, tests, problems, settings. | Each has a shape, a letter or a word besides its color |
| ACC-3 | `npm run access -- dark light`: the rules of axe-core for names, roles and contrast, in each view and in both appearances. Tests for what a row says of itself and for what is announced. A person listens, with VoiceOver at least. | No rule is broken without a reason in the script, and the person finds their way |
| ACC-4 | `npm run access -- zoom`: each view at zoom 3 and 5. Tests for the limits. | Nothing is out of sight that does not scroll, and the editor keeps its smallest size until the side bars are at theirs |
| ACC-5 | `src/translated.node.test.ts` reads the source for texts that are not looked up. `npm run access -- texts` runs the app with every text marked, and longer than in English. | What is left is in a list with the reason, and no text is cut off without a sign |

### 5.5 Architecture

"Simple architecture" is treated as a requirement that can be checked.

| ID | Requirement | P |
|---|---|---|
| ARC-1 | The product shall consist of at most six top-level components, each with one stated responsibility: workbench interface, editor core, agent host, extension host, terminal service and platform services. | M |
| ARC-2 | Dependencies between components shall point one way, as in the diagram below, with no cycles. | M |
| ARC-3 | There shall be one integration path per kind of add-on: agents only through ACP, third-party features only through the extension API. Vendor differences shall live in agent profile data, not in separate code paths. | M |
| ARC-4 | Agent edits and extension edits shall reach files through the same editor-core interface, so that undo, review and permissions behave alike. | M |
| ARC-5 | The Agent Panel and the Harness shall be two views of one session model (HAR-7). | M |
| ARC-6 | The product shall be local-first: no required account, no required backend, and settings and state kept in documented, human-readable local files. | M |
| ARC-7 | The architecture overview shall fit on one page and be kept current with each release. | S |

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

A component may use those that its arrows lead to, directly or through others, and no more. The part of the Rust side that has the windows and menus belongs to the workbench interface.

How each is checked. `src/architecture.node.test.ts` is part of `npm test`. It reads the source, TypeScript and Rust, and the documents.

| ID | Checked as | Met if |
|---|---|---|
| ARC-1 | Each source file is sorted into a component. | Each is in exactly one of the six, or in the short list of what is in none, with the reason |
| ARC-2 | The diagram above is read, and every import compared with it. | The diagram has no circle, and no file uses what its component may not |
| ARC-3 | Who starts agents and the extension host, who knows the protocol, and where the code names a vendor. | One place each, and vendors only in `profiles.ts` |
| ARC-4 | Who writes files and who edits texts. Tests for undoing the edits of agents and extensions, and for reviewing what a tool or a chat participant of an extension edits for an agent (`ai.node.test.ts`). | All go through `workspaceEdit.ts`, or are in a list with the reason |
| ARC-5 | Who makes sessions, and who draws the parts of a thread. | Only the agent host makes them, and both views draw the same `ThreadBody` |
| ARC-6 | Every name that the code puts into the data folder is looked for in README.md. No account and no address of ours: `src/privacy.node.test.ts`. | README.md has each, and nothing is kept in the web view |
| ARC-7 | `docs/architecture.md`: its size, its diagram, its paths and links, and the version it was looked at for. | At most 60 lines and 600 words, the same as here and in the code, and looked at for this version |

Two limits. What an extension writes with `workspace.fs` or with its own Node.js code goes to the disk directly, as in VS Code: it cannot be undone in an editor, and a thread finds it only in a Git repository. And a tool of an extension is allowed as a whole, as a command is: the user is not asked about each file that it edits.

### 5.6 Portability

| ID | Requirement | P |
|---|---|---|
| PORT-1 | The product shall run on current versions of macOS, Windows and Linux (A1). | M |
| PORT-2 | Features, settings and file formats shall be the same on every platform. | M |

How each is checked. `.github/workflows/check.yml` runs before each release. It checks the native part and the installed app on a computer with each system, where a program plays the user, and the window once.

| ID | Checked as | Met if |
|---|---|---|
| PORT-1 | `npm run check` and `npm test` once, on Windows, and the checks and tests in Rust on each system. There the installer is also built and run, and `npm run crash` uses the app that it has installed. `npm run features` and `npm run access` are run by hand. `npm run crash -- day` opens a folder with `twc`, edits and saves, runs a command in a terminal, commits, installs an extension, asks an agent, quits with unsaved text and starts again. | All pass, and those for each system do so on macOS, Windows and Linux. Only `npm run crash -- offline` is left out on Windows, which cannot take the network from one app |
| PORT-2 | `src/platforms.node.test.ts` reads the source: who asks for the system, default keys, settings, paths, and the types of files in "Open with". The same tests in Rust, and the same runs of the installed app, are made on each system, and use the same files. | Whoever asks for the system is in a list with the reason. Settings differ only in their defaults and texts, and a command has a key on each system unless VS Code has none there |

Three limits. What only a person can tell, such as input methods, screens with scaling, graphics cards and how a screen reader sounds, has been looked at on macOS only. The speed (5.1) is measured on macOS only, until Q2 is answered for the others. And processors are ARM on macOS and x64 on Windows and Linux.

## 6. Out of scope for 1.0

- Remote development over SSH, in containers or in virtual machines.
- A browser or mobile version.
- Real-time collaborative editing.
- Accounts and settings sync.
- Built-in model hosting, model access or billing (A2).
- AI completion as you type, other than through an installed extension.
- Controlling the Harness from outside the application (command line, web or chat).
- Extensions restricted to Microsoft products (C2).

## 7. Acceptance

Version 1.0 is accepted when all of the following hold on every platform in A1:

1. Every **M** requirement passes its test, and a traceability matrix shows no **M** requirement without a test.
2. The extension compatibility result meets the EXT-13 target.
3. Each of the four agent profiles completes this scenario: install from the registry, sign in, send a prompt, approve an edit, review it and accept it.
4. Two lanes of different agents run at once in the Harness and exchange one message (HAR-8), if HAR-8 is in the release.
5. The performance targets in 5.1 are met on the reference hardware.

How each is checked. A result counts only for the version it was made with. [docs/acceptance.md](docs/acceptance.md) has the matrix, and says what is open.

| | How | Passes if |
|---|---|---|
| 1 | `npm test` reads the requirements in this document, and which tests, checks and runs name them (`scripts/acceptance/matrix.mjs`). Before each release `npm test` runs once, on Windows, and the others on each system, but for the runs in 2 to 5, and for `npm run features` and `npm run access`, which are run by hand. | No **M** requirement is without a test, and all pass |
| 2 | `npm run compat`, as EXT-13 says. It runs in containers, so once for all systems. | 95 of 100 extensions pass |
| 3 | `npm run agents` on each system, with the real agents. A person signs in. The app allows only the edit that it asked for. | Each agent has done every step |
| 4 | The same run, with lanes of two of these agents. Before each release, `npm run agents -- scripted` does it with agents that are no model. | One lane asks, waits and gets the answer |
| 5 | `npm run perf -- --times 3` on the reference hardware of each system, as 5.1 says. | Every target is met in the worst of three runs |

`.github/workflows/release.yml` makes a release from a tag. From version 1.0.0 on it refuses while anything is open.

## 8. Risks and open questions

### 8.1 Risks

| ID | Risk | Response |
|---|---|---|
| R1 | Extension compatibility is by far the largest requirement and pulls against a simple architecture. The VS Code API is broad and moves monthly. | Keep it behind one component (ARC-3), measure it with EXT-13 and settle Q1 before design starts. |
| R2 | The agent ecosystem changes quickly. Packages were renamed, one agent was retired for consumers and a new protocol version entered Preview during 2026. | Resolve agents from the registry (ACP-6) and keep vendor details in profile data (ARC-3). |
| R3 | Vendors may tighten their terms for third-party clients. | Never handle credentials (ACP-8) and use only each vendor's official agent. |
| R4 | Two AI surfaces could turn into two implementations. | One session model for both (ARC-5). |

### 8.2 Open questions

| ID | Question |
|---|---|
| Q1 | Will extension compatibility be reached by building on the open-source VS Code codebase, as other compatible editors do, or by an independent implementation of its API? This document is neutral, but the answer decides how realistic section 3.11 and section 5.5 are together. **Answered:** an independent implementation. The workbench is the product's own, built around the Monaco editor, and the extension host (ARC-3) implements the VS Code API ([#20](https://github.com/two-net/twominal-code/issues/20)). |
| Q2 | What is the reference hardware for the targets in 5.1? **Answered** for macOS: a MacBook Pro 14" of 2023 with an M2 Pro and 32 GB, and its own display. **Open** for Windows and Linux, where `npm run perf` runs as well ([#21](https://github.com/two-net/twominal-code/issues/21)). |
| Q3 | Do all three platforms in A1 ship together, or one first? **Answered:** all three together ([#22](https://github.com/two-net/twominal-code/issues/22)). |
| Q4 | What is the command-line launcher called? **Answered:** `twc` ([#23](https://github.com/two-net/twominal-code/issues/23)). |
| Q5 | Is the product open source, and under which license? **Answered:** open source, under the MIT License ([#24](https://github.com/two-net/twominal-code/issues/24)). The name and the mark are not covered by it (branding/README.md). |
| Q6 | Should Vim mode be on by default (A3), given the keyboard-first goal? **Answered:** on by default, for the keyboard-first goal. The first-run setup lets the user turn it off ([#25](https://github.com/two-net/twominal-code/issues/25)). |
