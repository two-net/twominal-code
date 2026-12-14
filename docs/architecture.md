# Architecture

Twominal Code is a [Tauri](https://tauri.app) app. Each window is a web view that runs the workbench, written in TypeScript with Preact and the Monaco editor. The Rust side does the work that needs the operating system: files, search, Git, terminals, debug adapters, AI agents' processes and app state. This page is the one-page overview that [SRS.md](../SRS.md) asks for (ARC-7). Keep it current as the code changes.

## Components

The six components of the SRS (ARC-1):

| Component | Where | What it does |
| --- | --- | --- |
| Workbench interface | `src/workbench/` | Everything you see and the services behind it. It covers the layout, commands and context keys, key bindings, quick input, editor groups and tabs, the explorer, search, settings and the Keyboard Shortcuts editor. It also has the panels (terminal, Problems, Output, Debug Console), tasks, debugging and source control. |
| Editor core | `src/editor-core/` | Text files and their models. It loads them (decoding), saves them (save participants, conflict checks) and reverts them. It also handles untitled files, hot-exit backups and the Monaco setup. **`workspaceEdit.ts` is the one way to change files programmatically** (ARC-4): agents, extensions, Monaco's own refactorings, search and replace, the settings writers and the VS Code import all use it. An extension's edit stays unsaved, as in VS Code; an agent's is saved and can be reviewed. `resources.ts` says where a text comes from: the disk, or an extension that provides files under a scheme of its own. |
| Agent host | `src/agent-host/` | AI coding agents over ACP: the registry and the installed agents, sessions, transcripts, and what an agent may do. It draws nothing; see [Agents](#agents). |
| Extension host | `src/extension-host/` | VS Code extensions: their manifests, whether they fit and may run, installing them, and the program that runs them, which is a Node.js process of its own. It draws nothing; see [Extensions](#extensions). |
| Terminal service | `src-tauri/src/terminal.rs` | Pseudo-terminal sessions for the integrated terminal and for tasks. `terminal/shell.rs` has shells say what they run. |
| Platform services | `src-tauri/src/platform/` | `fs`, `watch`, `walk`, `file_index`, `search`, `git`, `env` (the login shell's environment), `dap` (debug adapter transport), `git_snapshot` and `git_worktree`, `agent_process` (agents' processes), `agents/` and `extensions/` (their registries; installing and removing them), `download` and `archive` (shared by those two), `lane_tools` (the way from an agent to this app's own tools), `extension_host` (the process that runs extensions, and its messages), `secrets` (what extensions keep secret), `find_files` (finding files by name for them), `transcripts`, `handoffs`, `session` (per-workspace state and backups), `state` (`state.json`; its part `workbench` has what the workbench keeps for every window, through `workbench/session/appState.ts`), `paths`, `dialog` and `vscode_import`. |

Extensions plug into registries that the workbench has for itself, too:

- commands, key bindings and context keys;
- the settings schema;
- Output channels, and Problems markers by owner;
- language features: completions, hovers, diagnostics and the others, in Monaco's registries (`editor-core/languageFeatures.ts`);
- symbol providers;
- debug adapters.

Shared code that belongs to no component:

- `src/base/`: paths, globs, filters, events, motion, the line diff and three-way merge (`lines.ts`), and how settings merge (`settingsModel.ts`), which the window and the extension host both use.
- `src/start.ts` and `src/splash.ts`: the page's entry and the splash screen.
- `src/platform/ipc.ts`: a typed client for the Rust commands, with no logic of its own.

The Rust app shell sits outside the components:

- `lib.rs`: plugins, commands and window events.
- `workspace_windows.rs`: one window per folder or workspace.
- `splash.rs`: what a page knows before it runs; see [Starting](#starting).
- `quit.rs`: has every window save before the app ends, or starts over in safe mode.
- `links.rs`: links to the app, which wait there for a window.
- `menu.rs`, `launch.rs`, and the `twc` command (`bin/twc.rs`, `shell_command/`).

## Starting

1. **Rust** reads the settings it needs (appearance, motion, splash screen, which windows to reopen) and builds the windows. A script that runs ahead of each page hands over what the page cannot wait for, as `window.__TWOMINAL_START__`. One window of a launch is told to show the splash screen: the one in front.
2. **`src/start.ts`** is the page's entry. It shows the splash screen (`src/splash.ts`), waits until that is drawn, and loads the workbench. **Keep it and what it imports small: no Monaco, no Preact, nothing of the workbench.** That is what puts something on screen while several megabytes of script load, and what can still explain itself if they do not.
3. **`src/main.tsx`** starts the workbench and names each stage with `splash.stage()`. `splash.ready()` is called as soon as the window takes input. What the window can be used without comes after it, in `afterStart`.

Nothing waits for the splash screen but one frame, and the workbench's script is fetched meanwhile (`preloadWorkbench` in `vite.config.ts`). It is drawn inside the window that starts, because a window of its own would need a second web view.

If a stage throws, or 15 seconds pass, the same screen names the stage and offers the logs and safe mode. This works in every window. It is part of the page, so it cannot appear while a script blocks the page, or when Rust hangs before there is a window.

**What the system opens.** On Windows and Linux, the files come as arguments. On macOS they come in an event, together with the app's links: before `setup` at a launch, and later through the deep-link plugin. `launch::files_and_links` parts them. While that plugin tells of the event, all plugins are locked, and a new window asks them. So whatever can open a window has to wait until the event is over, as `lib.rs` does, or the app hangs. macOS may also write an "ü" in a path as a "u" and its dots; `paths::as_on_disk` gives the name that the folder lists. The types of files are in `tauri.macos.conf.json` and only there, because the installer for Windows would make the app the one that opens them. An entry with content types is matched by these alone, so its extensions would not count.

**Safe mode** is the app started with `--disable-extensions`. `product.safeMode` is then set, and `ExtensionCatalog` says of every extension that it is off. Loading extensions is a stage of its own, which safe mode skips: the list is read once the window is up.

## Dependencies point one way

```mermaid
flowchart LR
  UI[Workbench interface] --> TS[Terminal service]
  UI --> AH[Agent host]
  UI --> XH[Extension host]
  UI --> EC[Editor core]
  AH --> EC
  AH --> PS
  XH --> EC
  XH --> PS
  EC --> PS[Platform services]
  TS --> PS
```

The workbench may use the editor core. The editor core never imports from the workbench, and neither do the two hosts: the workbench hands the agent host what it needs as `AgentServices` (terminals, tool servers, questions to the user), and the extension host gets `WindowServices`. `src/architecture.node.test.ts` checks this against the diagram in the SRS, on the Rust side too. All of them reach Rust only through `src/platform/ipc.ts`.

## Keys and the focus

Whatever the mouse can do, the keyboard can (ACC-1). These parts see to it:

- **Lists handle the usual keys themselves**, and carry `data-vim-keys`. The `list.*` commands press those keys in the list that has the focus (`ui/listCommands.ts`, `sendKey`), and so does Vim mode with its letters. The dispatcher does not look at keys that a command sends, or a key would run its own command for ever.
- **A list that draws only some of its rows** keeps the focus itself and names its row with `aria-activedescendant`. `drawnRows` always draws that one: `focusedRow()` finds it, and menus and hovers open at it.
- **Context menus** come from the event `contextmenu`. The command for it sends that event to the focused row, so a view needs nothing else for it. `showContextMenu` opens at the row if a key was pressed last, and at the pointer after a click. The system counts places from the top of the window, so the height of the title bar is added.
- **The focus stays in a list** when its row goes, such as a file that is staged: the next row gets it (`startRowFocus` in `ui/rowKeys.ts`). This works for rows that take the focus themselves, in a list with `data-vim-keys`.
- **Every action is a command.** An item of a context menu names its command, so it shows its key, and the palette has it as well. `choice` is only for items that stand for data, such as one branch of many, and then a command asks for the same. `commandReach.test.tsx` starts the workbench and fails if the palette lacks a command without a reason.
- **Commands take what they are about** as an argument if a menu gives it, and otherwise look at the focus. `rowKind` says what the rows of a view are, gives a context key for them and finds the focused one. `focusedPaths()` has the files of the focused row in any view, and `editorOf(args)` the editor that a tab's menu means.
- **Going to a view** is `focusIn` (`views/views.ts`). It takes what has `data-autofocus`, else the first thing in the content that can have the focus. Give that attribute to the box or list that people go to the view for.
- **Monaco has commands too**, and of two with one name the last one counts. Its hover service adds `workbench.action.showHover` when it is first used, so `startHovers` uses it before it adds ours.
- **The focus is never lost.** When what has it goes away, `ui/keepFocus.ts` gives it to what is nearby, or to the editor. A view that knows a better place moves it there itself, at once.
- **Tab stops once in a list and once in a row of tabs.** `moveBetweenRows` (`ui/rowKeys.ts`) and `moveBetweenTabs` (`ui/tabStrip.ts`) do the rest. Spread `tabProps` and `tabContentProps` over tabs and what they show: they have the roles and tie the two together.
- **Where the focus is has to show.** Do not write `outline: none` without another sign beside it.
- **Dividers** are always a `Sash`. The commands for sizes move the one that is nearest to the focus.
- **The palette takes the focus**, so it remembers the context keys about the focus from before, and asks with them which commands to list. It gives the focus back before it runs one. Some commands of Monaco, such as Paste, Undo and "Go to Definition", are no actions of an editor. `monacoCommands` in `menus.ts` finds them in Monaco's own palette menu, for the palette and for the Keyboard Shortcuts editor.

## Screen readers and colours

- **A row says itself what one sees of it**: its name, then its state, in `aria-label`. `stateText` in the test views and `spokenCell` in notebooks are examples. In a list that draws only some of its rows, each needs `placeOf` (which one of how many) and `rowId`, which is an id without spaces.
- **What happens where the focus is not** goes through `announce` (`accessibility/announce.ts`), or `useAnnounced` for a text that a view shows. `about` names the thing, so that only its newest text is said. `urgent` is for what waits for the user. **What streams is not announced**; its end is.
- **What is only drawn**, on a canvas or between lines, gets a `registerReadable`, so "Open Accessible View" can show it as text.
- `screenReaderActive` says whether a screen reader runs, or is to be expected. Monaco and xterm follow it, so do not ask the system elsewhere.
- **No state by colour alone** (ACC-2): a shape, a letter or a word goes with it. An icon that says something has an `aria-label`.

`npm run access` looks at all of this in the real app (`src/perf/access.ts`). A new view belongs into its list.

## Texts and languages

- **Every text that people read is looked up**, with the English text as the key (`base/l10n.ts`): `t("Cannot open {0}: {1}", name, why)`, `plural(count, "1 file", "{0} files")`, `tParts` for elements inside a sentence, `list` for "a, b and c", and `tIn` with a context for a word that has two meanings. The text has to stand there as it is, for `npm run l10n` to find it.
- **Write whole sentences.** Other languages have another order, so a sentence cannot be put together from a verb and an ending.
- **Never compare a shown text with its English wording.** Tell things apart by an id. The buttons of a dialog are the exception, as the system answers with their label: compare with `t("Replace")`.
- **English stays** what agents, protocols and logs have, what extension authors see, and names. `src/translated.node.test.ts` reads the source, fails for what is forgotten, and has the exceptions with their reasons.
- **The texts are there before any module runs.** Rust picks the language (`src-tauri/src/platform/l10n.rs`), builds the files of `src/locales/` in, and hands the texts over in `__TWOMINAL_START__`. So `t()` may be used for constants, and another language needs a new start. Rust's own texts are in `t!("...")` and in the same file.

## The clipboard and dropped files

- **The keys of the menu bar** (⌘C, ⌘V) are the web view's. Commands from the palette or from other keys come too late for what a page may do, so `workbench/clipboard.ts` does it with the app's own access. Monaco gets its `clipboardService` from there. Do not use `navigator.clipboard`: on macOS it asks the user each time.
- **Files** go through `platform/pasteboard.rs`. The Explorer remembers what it cut. It moves those files only while the clipboard still has the same ones, and copies all others.
- **Reading the clipboard may be shown to the user** by macOS. Read it when the user pastes, and not to find out whether a menu item makes sense.
- **A drop from another program** names files without their folders. `pathsOfDrop` (`ui/systemDrop.ts`) reads the pasteboard that macOS keeps for drags, and takes only the files that this drop names. `main.tsx` refuses files where no view takes them, or the web view would open them in place of the workbench.

## Telling the user who is elsewhere

`notifyOutside` (`notifications/systemNotifications.ts`) shows a notification of the system, unless the window has the focus, and runs something when the user clicks it. The plugin tells every window of every click, so each notification has a number, and a window acts only on its own.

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

## State in the web view

The workbench keeps state in `@preact/signals`. Services own signals, and views read them. **An effect never writes a signal it reads**: it reads with `peek()` instead.

Settings work as in VS Code:

- **Layers:** default < user < workspace < folder, plus `[language]` sections.
- **Change events:** a change event names the keys whose values changed, and `e.affects(key)` checks one. `onDidChangeLayers` also tells of a change that another layer hides.
- **Trying a value:** `configuration.preview(key, value)` has the window show what a value would do while the user chooses one, such as a font. It is saved nowhere, and is over without a value.

## Appearance and themes

The mode (`twominal.appearance.mode`: System, Dark or Light) is applied natively, to the whole app, by `appearance.rs`. Title bars, dialogs and `prefers-color-scheme` in every web view then follow it. On macOS the menu bar and its menus do not: the system draws them in its own appearance. **A page never reads the mode to pick its colours.** Rust reads the setting before it builds the first window, so a dark setup does not flash light.

A theme is data, keyed by VS Code's colour ids (`src/workbench/themes/`). The dark and the light appearance each use one, named by `workbench.preferredDarkColorTheme` and `workbench.preferredLightColorTheme`. A theme reaches the screen in three ways:

- **CSS** uses the `--wb-*` variables. `workbenchColors.ts` maps each one to a colour id and writes both themes to one stylesheet, so switching needs no script.
- **Monaco** gets the theme from `setEditorTheme`. Decorations name a colour id instead of a colour.
- **Everything else**, such as the terminal, reads the `activeTheme` signal.

To add a colour, give it an id in both shipped themes. `themes.test.ts` checks that every `--wb-*` variable is defined, and that text has a contrast of at least 4.5:1.

An extension's theme is read when it is first used (`ThemeEntry.load`). `loadChosenThemes()` reads the chosen ones before the first frame.

Draw the icon of a file or folder with `<FileIcon path=… />`, never with a codicon of your choice: the file icon theme decides (`themes/fileIcons.ts`). The app's own icons are codicons. `themes/productIcons.ts` writes a rule of CSS for each one that an extension adds or changes, so `<Codicon name=… />` and Monaco show those without knowing of it.

## Languages

`src/editor-core/languages.ts` says which language a file is in. Languages that extensions contribute, VS Code's own included, come first. Monaco's are what is left: for safe mode, and for files that no extension knows. Ask this module, not `monaco.languages.getLanguages()`.

`textmate.ts` colours text with the grammars of extensions. Monaco keeps a theme's colours in a table, and a token holds the number of a row. Both the grammar engine and Monaco need the same numbers, so the engine makes the table and Monaco's theme starts with it (`setEditorTheme`). Monaco keeps only `#rrggbb` apart: any other form of colour in a theme would shift every number after it. `themeFile.ts` sees to that.

Colours by meaning (semantic tokens) come from extensions as types and modifiers, such as a `variable` that is `readonly`. `themes/semanticColors.ts` finds the style for them: the theme's own rule that says the most about the token, or else the colour of the TextMate scope that stands for it.

**Formatting and saving.** `workbench/editor/formatting.ts` decides which extension formats a language. `saveFlow.ts` in the editor core calls what is to happen before a save, and `workbench/editor/saveActions.ts` is that: fixes, then formatting, each with a limit.

For JSON, CSS, HTML and TypeScript, VS Code's extensions that come with the app know more than Monaco. `monacoServices.ts` has Monaco's own services for the time without them: safe mode, an extension that the user has disabled, or a host that does not start any more. `hostService.ts` decides which are on, so that never both answer.

## Motion

`twominal.motion.level` (System, Full, Reduced or Off) becomes the `motionLevel` signal in `src/base/motion.ts`, and `data-motion` on `<html>` for the style sheet. System follows `prefers-reduced-motion`.

| Level | Movement | Fades | Smooth caret and scrolling | Spinners, progress bars | Caret blinks |
| --- | --- | --- | --- | --- | --- |
| Full | 160 ms | 120 ms | as set | move | as set |
| Reduced | none | 120 ms | off | still | as set |
| Off | none | none | off | still | no |

**An animation only decorates a change that has already happened.** State, layout and focus are final before its first frame, and nothing waits for its end:

- **Lay out once.** Never animate a width or a height: Monaco would lay out, and the shell would be told a new size, on every frame. Animate `translate`, `scale` and `opacity`.
- **Never move an editor that stays open.** A transform around Monaco displaces its suggestions and hovers. Parts that come and go slide over it instead.
- **What leaves is out of reach at once.** `usePresence` keeps it drawn for a moment, but `inert` and out of the layout. If it comes back on its way out, it turns around.
- **Use `animate()` in `base/motion.ts`**, never `Element.animate`. It applies the level. The hooks in `src/workbench/ui/motion.ts` cover coming and going, changing places, the active tab's line and splits.
- **At most 200 ms**, in CSS too. Anything that runs for as long as something is busy needs a still form under `:root:not([data-motion="full"])`. `motionContribution.test.ts` checks both for `workbench.css`, but not for Monaco's and xterm's styles: `workbench.css` shortens what they have over 200 ms, so look for new ones when you upgrade them.
- **Nothing moves while nobody uses the window.** Carets stop blinking 10 seconds after the last input (`caretBlinks`).
- **Nothing flashes more than three times a second.**

Agent views ([#9](https://github.com/two-net/twominal-code/issues/9), [#10](https://github.com/two-net/twominal-code/issues/10)) follow the same rules, and these:

- Text appears as it arrives, at every level. Full may fade it in, but never holds it back.
- Busy, waiting and needs-permission differ in shape and label, not only in colour or movement, so they can be told apart when still.

## Fonts

`src/editor-core/fonts.ts` says which font code is shown in, and with which features: the ligature setting, plus what `twominal.font.features` has for the font in use. The ligature setting wins over the features. `main.tsx` loads the bundled font before the first render, because Monaco and xterm measure a font once.

- **Monaco** gets the features from `editorOptions()`, as its `fontLigatures` option.
- **CSS** uses `--tc-font-code` and `--tc-code-features`, which follow the editor's settings. **Every new view that shows code uses both**, agent transcripts included.
- **The terminal** draws cell by cell, so it has to be told which characters to draw together. `terminalLigatures.ts` finds them by drawing a run joined and one character at a time, and comparing the cells. That works with any font and without reading its file.

WebKit gives installed fonts and font features only to a canvas that is in the page. `fontProbe.ts` therefore measures on a hidden one. xterm would use canvases outside the page, so `terminalInstance.ts` and `terminalGlyphs.ts` work around it. Terminals with the same options share one glyph atlas: **never clear it for one terminal alone**, or the others draw the wrong glyphs.

Cascadia Code is a reserved font name, so the files in `src/assets/fonts/` stay exactly as Microsoft releases them: no subsetting and no conversion.

## Vim mode

The engine is `@replit/codemirror-vim-core`: it knows Vim, and drives an editor through CodeMirror 5's methods. `src/editor-core/vim/` gives it Monaco (`VimAdapter`), and nothing there knows the workbench. `src/workbench/vim/` has the rest. `vimStatus.ts` and what it imports, the engine included, is loaded only while Vim mode is on: **anything else may import `vimMode.ts` (is it on?), but not the controller or the engine.**

- **A key** goes to the editor's `VimController`, before Monaco's own key bindings. It tries the mappings (`KeyMatcher`), then the engine. What neither takes goes on to the workbench. ⌘ shortcuts and the second key of a chord never stop here.
- **Text that comes without a key**, from an input method or a paste, arrives through Monaco's `type` commands, which the controller replaces while Vim mode is on.
- **Steps that wait** (the clipboard, a formatter, `:w`) keep back later keys with `hold()`, so that fast typing and macros stay in order.
- **Marks and jumps** belong to the file (`MarkStore`), and move with its text. Registers, macros and the last change belong to the window.
- **Undo** goes back by Vim's steps over Monaco's undo stack (`UndoSteps`).
- **Language features** have default keys in `defaultKeymap.ts`. They run the editor's own commands, so a provider from an extension needs nothing more.

The engine is version 0.1.0, and the adapter depends on some of its internals, so its version is exact. `conformance.test.ts` runs the engine's own tests on real Monaco editors. Run it when you upgrade either of them.

**A list takes Vim's keys by carrying `data-vim-keys`**, as long as it handles the arrow keys, Home, End, Page Up, Page Down and Enter. `listKeys.ts` turns `j` into ArrowDown, and so on. Use `data-vim-keys="text"` where letters are typed into the list, as in a palette. Agent transcripts ([#9](https://github.com/two-net/twominal-code/issues/9)) and the Harness views ([#10](https://github.com/two-net/twominal-code/issues/10)) carry the attribute, too.

Two Vim modes must not share an editor. **The extension host ([#11](https://github.com/two-net/twominal-code/issues/11)) calls `enabledExtensionsChanged` (`conflicts.ts`)** with the enabled extensions, at its start and on every change. The built-in mode then switches off for a Vim extension.

## Agents

`src/agent-host/` is built around a session (`AgentSession`): one thread, one process of an agent, one transcript. The Agents view and the Harness in `src/workbench/agents/` only draw it, and both draw the same sessions (ARC-5). So **what happened belongs in `src/agent-host/`, and only how it looks in the workbench.**

**The protocol stays in `protocol/`.** `types.ts` describes a connection without a version, in the shape of ACP 2: a turn ends with an event. `connect.ts` agrees on a version, and `v1.ts` translates. A `v2.ts` goes next to it. Agents send more than the protocol has, so everything that comes in is read leniently (`read.ts`): what is unknown or malformed is left out, never an error. The official SDK is used for its types and in the tests; the app ships without it.

**Nothing about one vendor in the code.** What differs is data in `profiles.ts`: which agents of the registry belong to the four profiles, how each is made to ask, and which folders have its settings, which are guarded. `src/architecture.node.test.ts` finds the name of a vendor anywhere else in the code. Models, efforts and modes are whatever the agent advertises.

**Who decides.** An agent has permission modes of its own, and some start in one that does not ask. So there are two sides:

1. The session holds the agent in a mode that asks (`holdAskMode`, with `ASKING` from `profiles.ts`), whatever the user's own setup of that agent says. Where a setting of the agent's has the last word all the same, as with Antigravity, the profile names it as `setting`, and the thread says that the agent decides itself. **Check this with the real agent when you add a profile:** look at whether it asks before its first edit, and not only at what its modes are called.
2. `permissions.ts` says what happens with a request in Ask, Accept Edits and Bypass. `operations.ts` finds out what the request is about: its kind, its command, and its targets with symbolic links resolved. **What lies outside the workspace always asks, in every mode.**

The agent's file and terminal requests go through the same decision. If no request was allowed that covers them, the session asks on the agent's behalf. **So do the tools that this app has for agents**, those of lanes and of extensions: they go through `session.useTool`, which looks whether the agent asked for this very use, and asks if it did not. A tool that only looks, such as `list_lanes`, uses `runTool`, which records it and asks nothing. Files are written with `replaceFileText` of the editor core, so an agent's edit can be undone in an open editor. What an agent does with its own tools and without asking cannot be prevented, only noticed: `ended()` marks the tool call.

**Text from an agent is not trusted.** Markdown goes through Monaco's renderer, which removes HTML, and pictures are not loaded. Paths and commands are drawn with `ExactText`, which shows characters that hide or reorder text.

**What an agent changed** is found out by `recorder.ts` and kept by `changes.ts`, in the transcript's log. An agent may write through this app, with tools of its own or with a command, so there are three ways:

- `writeTextFile` knows the texts before and after.
- For an edit, delete or move, the files are read before the request is answered, and again when the call ends. If the call is heard of only afterwards, the text before comes from its diff.
- For a command, two snapshots of the working copy are compared (`git_snapshot.rs`). They have an index and an object folder of their own, so the user's `.git` is never written to.

`ChangedFile` has the text before the first change that is not reviewed, and the text after the last. What is open for review is the difference between that first text and the present one. What the user types is carried into the first text with `merge3`, so that it does not count as the agent's. Accepting, rejecting and undoing a turn are in `review.ts`. They change files through `setFileText` of the editor core.

**In the editor**, `review/inlineDiff.ts` draws a diff in a Monaco editor, in either direction: an agent's changes are in the text already, and those that inline assist proposes are not.

**Where a thread works.** `session.home` is the workspace folder a thread belongs to, and `session.folder` is where its agent works: the same folder, or that folder in its worktree (`worktrees.ts`). `roots()` is the boundary for permissions. For a thread with a worktree it is the worktree alone. Paths of the workspace go through `placeOf()` before they are sent.

**What a session is told next** goes through `submit()`, whoever says it: the user, another lane, or this app when it asks for a handoff. It is sent, offered to the running turn (`connection.steer`, if the agent has it) or put into the session's `PromptQueue`. Only one thing is sent at a time, and the next goes out once the turn before has ended and its state is cleared. An offer that the agent did not take goes back to the head of the queue. A steered message is logged when the agent has taken it, not before.

**The Harness** is a list of sessions. `harness.ts` has which threads are lanes, their names, the active one, and which of them share files. It keeps nothing about what a thread does. The page is in `workbench/agents/harness/`. It and the Agents view are two views of one session (ARC-5): what is between the header and the box to write in is drawn by `workbench/agents/ThreadBody.tsx` for both. Because one thread can be on screen twice, **nothing of a view may be kept per thread only**: use ids of their own for DOM elements, and say which composer a focus request is for.

**Lanes speak to each other** (HAR-8) in three parts:

1. `platform/lane_tools.rs` moves lines. The agent starts the app's own binary with `--lane-tools`, as a stdio tool server, since every ACP agent must accept that kind. This relay connects to a listener on the loopback interface. Its first line is a random token that only this session's agent was given, so no lane can speak for another.
2. `ownServer.ts` is an MCP server of this app's own behind that. `laneTools.ts` gives it `list_lanes` and `send_message`. Every session gets it, but it offers tools only while the session is a lane.
3. `laneMessages.ts` has the rules: who waits for whom, whose answer goes where, and what is refused. **Sending never blocks the sender's turn.** The answer is what the other lane says at the end of its turn, so no agent has to remember to reply. Every way in which a turn can end has to end the wait, too: an error, a stop, a deleted thread, a message removed from the queue.

A turn that another lane began has `limit`, a permission mode that it cannot go beyond. `session.rights` is the stricter one of that and the user's choice. **Ask `rights` what a session may do, not `mode`.**

`laneText.ts` has the words that go before such a message, so that an agent knows it is not the user's. The transcript keeps the sender (`from`) and shows the message without those words.

**Reviews** (`laneReview.ts`, HAR-9) and **handoffs** (`handoffs.ts`, HAR-10) are made of the same messages. A review is an exchange with a diff in it, limited to Ask on both sides. A handoff is a question to the session's own agent, and its answer is kept as a file.

**Inline assist** (`assist.ts`) is a conversation of its own, not an `AgentSession`: in no list, with no transcript and no modes. It answers every request itself. Reading in the workspace is allowed and all else is refused, and the edit in a refused request becomes the proposal. `assistText.ts` has the prompt and reads the answer. The requests of extensions (`modelRequests.ts`) work in the same way. What agents do in either goes into `sideRecord.ts`, which keeps the actions and nothing that was said (SEC-6).

**Transcripts** are logs of records (`Record_`), one per line, and are read back by applying them again. Adding a kind of record is fine, changing one is not: old logs must stay readable. Never log the protocol's messages: agents send account details in them. What an agent does (tool calls, decisions, accesses) is written at once, and its text at most once a second. `appendLog.ts` keeps lines that cannot be written and tries again with the next ones, and Rust takes back half a write, so nothing is missing and nothing is there twice.

**Installing** (`platform/agents/`): archives are checked against the registry's SHA-256 and unpacked into an empty folder, with nothing outside it. A package of npm or uv must be a name with one exact version, or the registry's entry is not used. For npm, `npm install --package-lock-only` first finds out what belongs to the package, with no script run. Every package in that lock file needs the checksum of npm's registry, and then `npm ci` installs exactly those and compares them. **npm makes up a checksum itself for a package from a plain address**, so dependencies that name one count as unchecked. uv is not known to check anything by itself, so its packages always count as unchecked. What cannot be checked fails with `ENOCHECKSUM` until the user has agreed (SEC-5). Install scripts get a temporary home folder. `installed.json` names the version in use and is replaced atomically. An old version stays until no process runs from it.

To try things without an account, add `testing/scriptedAgent.mjs` as a custom agent. Its header lists what it can be told to do.

## Workspace trust

`workspaceTrusted` in `src/workbench/trust/trust.ts` is the one answer to whether this window's folders are trusted. It is a signal, and what depends on it follows at once, in both directions. Rust only keeps the list (`trust.json`).

**Anything new that runs a program because a file in the workspace says so must ask first:** `requestTrust(reason)` if the user started it, or `workspaceTrusted` if nobody did. A setting that can name a program gets `restricted: true` in its schema. `Configuration.restrict` then ignores the workspace's value.

**Agents read settings of their own from the folder** (SEC-2): hooks, tool servers and rules that allow things. `AgentHost.launchPlan` is the one way to start an agent, for threads, inline assist, extensions, signing in and lists of sessions. In a workspace that is not trusted it adds what `untrusted` in `profiles.ts` says for the agent, variables or `_meta` of the session, so that it leaves those settings alone. An agent without such an entry has `heedsFolder`, and the user is asked before it starts. **An entry must be tried with the real agent:** put a hook and a tool server that make a file into a scratch folder, open a session with and without it, and look at which files are there. Try folders around the open one too, as Codex trusts a folder if the repository around it is trusted. When trust ends, every agent that runs is stopped, because it has read the folder's settings already.

**A command that answers for the user** gets `userOnly`, such as "Allow Once". `runForOthers` refuses it to extensions, tasks and links, which could otherwise say yes to what an agent asks (SEC-1). Whoever runs a command that is named by something else than the user uses `runForOthers`.

A layer's forbidden settings are removed from the values after a file is read (`parseSettings`), not matched against its keys, because `"git": { "path": … }` means the same as `"git.path"`.

## Extensions

- **`src/extension-host/manifest/`** is pure code. It reads `package.json` with its translations, compares `engines.vscode` with `API_VERSION`, and knows the extensions that cannot run here (`incompatible.json`). `API_VERSION` is the one place that says which VS Code API this app has.
- **`src/extension-host/client/catalog.ts`** is the list of installed extensions. `entries` says for each why it is off, if it is. `plan()` finds out everything that has to be installed for one extension before anything is downloaded, so that there is one question at most.
- **`src/workbench/extensions/`** draws the view and the pages, asks the questions and keeps what a workspace says about an extension in its memento.
- **`src-tauri/src/platform/extensions/`** talks to the registry, checks downloads and unpacks them. The web view names an extension by id and version. It never names an address to install from, and the registry's address is read here, from the user's settings only.

- **`src/workbench/extensions/contributions.ts`** puts in what manifests declare, and takes it out again when an extension is turned off. Each kind is a contribution point, registered with `contributionPoint(key, add)`. `add` gives back how to undo it, so whatever a point registers with needs a `dispose`.

A menu that extensions add to has a name of VS Code's, such as "explorer/context". The place that shows it calls `contextMenu(name, its own items, { context, args })`, or draws `<MenuActions menu=name />` in a toolbar (`src/workbench/menus.ts`). `context` has the keys that hold only for what the menu is about; `holds()` tests `when` clauses with them. The app's settings are there as `config.*`.

A container in a side bar or the panel can hold several views. `<Panes container=id own={…} />` (`src/workbench/views/Panes.tsx`) draws the app's own, then those that extensions register (`paneRegistry.ts`). Such a view has no content until the extension's program fills it, with `setPaneContent`; until then it shows its welcome text. What the user hides, folds or resizes is kept with the workspace.

A tree that is read as it is opened is a `TreeModel` (`src/workbench/ui/treeModel.ts`), which knows what is open, selected and focused, and `<Tree model=… row=… />`, which draws it. `host/trees.tsx` uses them for `createTreeView`. The host keeps the extension's own objects and gives each a handle (`node/api/trees.ts`), so a command of an item's menu gets the very object. A value that stands for one, in either direction, is a `Reference` (`client/sharedTypes.ts`, `node/references.ts`).

Text that may be Markdown, or has to be asked for first, is told with `hover()` (`src/workbench/ui/hover.tsx`). Plain text is a `title`. A link in such a text runs a command only if whoever wrote the text may have it run. Where there is only a line for it, `plainText()` gives it without its Markdown.

Commands, menus, keys and views of an extension are left out until `setCommandRunner` has been called, because only the extension's program can run or fill them. `prepareExtensionHost()` does that before manifests are read. In safe mode nothing does.

The JSON extension finds the schemas of other extensions by itself. The app's own, such as that of `settings.json`, are files under `vscode://schemas/` for it and for everyone else. `setJsonSchema` in `src/workbench/jsonSchemas.ts` adds one. The same module gives all schemas to Monaco's JSON language when that one is used.

Extensions that come with the app are ordinary ones, with `source.kind` "builtin". `scripts/builtin-extensions.mjs` names them and the commit of VS Code they are from, and puts those with a program together from their source, with the npm packages that VS Code's own lock file names. `scripts/stand-ins` has what replaces a package that is not taken along, such as telemetry. They are not in this repository. The References view, with the hierarchies of calls and types, is one of them (`references-view`), so that other extensions can fill it as they do in VS Code. Their programs use some API that is not stable yet. `node/api/proposed.ts` has that, for them only. Installed extensions get the stable API. A few offer something at their start that this app would never ask for, such as a say in which ports are forwarded. They may offer it, so that they do not fail there.

Some of them have what the app has too. A command that the app has already stays the app's if one of these registers it (`modest` in `commands.onRegistered`). Their settings do not replace the app's either. With `included: false` a setting works but is not in the Settings editor (`hidden`). The activation event `onOtherPrograms` is our own and only for them: it happens when an extension that the user installed has a program.

`installed.json` is the truth about what is installed. An update unpacks beside the old version and then changes that file, so a window that runs the old version keeps its files. Folders that the file does not name go when no window uses them (`sweep`).

### The extension host

```
window                          Rust                    Node.js process
workbench/extensions/host/      platform/               extension-host/node/
extension-host/client/     <->  extension_host.rs  <->  the extensions
```

- **`src/extension-host/node/`** is the program in the process. Vite builds it apart from the page (`vite.host.config.ts`), and TypeScript checks it with `tsconfig.host.json`, since it has Node.js and no page. `activator.ts` decides when an extension starts, `loader.ts` answers `require("vscode")` and `import "vscode"` with an API object for that extension, and `node/api/` is the API, one file for each namespace.
- **`api.ts` has to satisfy `typeof import("vscode")`**, from `@types/vscode`. So a part of the API that is missing or has another shape does not compile.
- **`src/extension-host/protocol/`** is what both sides share. `services.ts` has the calls each offers the other, as types. `rpc.ts` makes them: a method whose name starts with `on` only tells something, every other gives a promise, and a cancellation token as the last argument is passed along. `codec.ts` is the format: JSON, with bytes beside it. Addresses, positions and ranges arrive as the class that each side has (`SharedTypes`); on the way they count from zero.
- **`src/extension-host/client/hostClient.ts`** starts and restarts the process. Whatever a host puts into the window goes into the `store` of its `HostRun`, so nothing of it is left when it ends. Events are kept and given to the next host again.
- **`src/workbench/extensions/host/`** is what the window offers extensions (`WindowServices`), one file for each subject. `hostService.ts` puts it together and tells the user about crashes and slow extensions.
- **`extension_host.rs`** moves the messages and does not read them. The process connects back on the loopback interface with a token, so what extensions print cannot disturb them.

What an extension reads, the host has already: every open document, the visible editors, the tabs and all layers of the settings. The window sends what changes as it changes, and never waits for an answer, so typing does not depend on extensions. Extensions start only when the host knows all that is open (`onStarted`, then `lifecycle.run`). Documents are sent before the editors that show them.

What an extension changes happens in the window. An edit of an editor names the version of the document that it was made for, and nothing happens if the user has typed since. Three things wait for extensions, each with a limit: saving a document, and renaming, creating or deleting files (`workbench/files/fileOperations.ts`, the one way to do that, also for the edits of extensions). It does so on the disk and in the file systems of extensions: `resources.tree(uri)` gives whatever can make, move and delete there. Who takes part hears of all files of one step together. What an extension adds to a move stays unsaved, as in VS Code, so that the user sees it.

`launch` and `tasks` are settings for extensions, although they are files of their own. `host/fileSettings.ts` puts those files into the layers that the host gets, and writes changes back into them.

Call an extension's code only through `Extension.run`, `wrap` or `event`. They keep the account for Running Extensions, and errors and the log can then name the extension.

A thread beside the host's (`watchdog.ts`) sees whether the host still answers. When it does not for three seconds, the thread has the debugger tell what runs, and so knows whose fault it is. It also ends a host whose window is gone and whose extensions do not let it end.

**Language features.** A provider in an extension gets one in Monaco's registry (`host/languages.ts`), which asks the host with a cancellation token and a time limit. A provider that fails or is late counts as one with no answer. What an answer belongs to, such as the completion that is looked up further, stays in the host (`node/kept.ts`) under a number until Monaco lets go of it. Kinds travel as the numbers of VS Code's API, and `languageData.ts` turns them into Monaco's. The other way, an extension asks for all providers' answers with commands such as `vscode.executeHoverProvider`: `node/api/languageCommands.ts` has them, and `host/languageQueries.ts` has Monaco put the answers together. `vscode.open`, `vscode.diff` and the others that open things are in `workbench/editor/openCommands.ts`.

`workbench/editor/monacoBridge.ts` has Monaco do through the workbench what it would otherwise do by itself: open another file for a definition, apply an edit to several files (through `workspaceEdit.ts`, as one step to undo), ask a question, follow a link.

**Pages of extensions (webviews).** A page runs in a frame that has another origin than the app: `http://127.0.0.1:<port>`, with a port for each extension that stays the same. A browser engine may still forget what a page puts into `localStorage` (WebKit does when the last page goes); what counts is `setState`, which the window keeps. `webview_server.rs` serves it. A custom scheme would not do, as Tauri takes every scheme that the app registers for the app's own page, and lets it call commands. Every page has a token, and the first part of its addresses is that token; behind it are the page and the files in the folders that the extension allows, nothing else.

`workbench/webviews/` has what is not about the host:

- `prelude.js` is put before every page and runs first. It opens a channel to the window, gives the page `acquireVsCodeApi`, and tells of keys, links, the focus and the menu. If the page may not run scripts, a policy lets only this one run.
- `webview.ts` is a page as the window has it. It loads the page again after it was hidden, with its state, unless the extension wants it kept. What happens in the page is sent on as an event at the place where the page is shown, so that keys, focus and menus see it there.
- `layer.ts`: a frame loads again when it is moved in the document, so frames stay in one layer over the window and follow their places.
- `themes/pageTheme.ts` gives pages every colour as `--vscode-…`. VS Code has colours for parts that this app has not; `OTHERWISE` says what is close to them.

`host/webviews.tsx` puts pages into editors and views. An editor can say what it needs to come back (`CustomInput.save`, `registerEditorType`). A page that an extension can fill again (`registerWebviewPanelSerializer`) is filled when it is seen, after a start and after the host was started again.

**Editors of extensions for files (custom editors).** `extensions/editorPoints.ts` knows which ones there are and which one a file opens in; `editors.ts` asks it (`setEditorChooser`) and does not know extensions. The editor (`host/customEditors.tsx`) is a page like the others, and edits one of two things:

- A text: the same `TextFile` that text editors have, so saving, undoing and hot exit are theirs.
- A document that only the extension understands. It lives in the host (`node/api/customEditors.ts`), with the list of what can be undone. The window knows whether it has changes, and asks for it to be saved, undone or backed up.

`workbench/editor/documents.ts` has the second kind (`OtherDocument`) beside the texts: auto save, and backups as often as for texts. The extension writes the backup into its own storage, and the window keeps its name with the other backups. `unsaved` is the list of everything with changes; whoever warns before something is lost has to ask for that one, not for the text files.

**Terminals.** `workbench/terminal/` does not know extensions. A `TerminalInstance` has a program, which is one in a pty or a `PseudoProgram`: somebody who gets the keys and says what is shown. It is in the panel, in an editor (`terminalEditor.tsx`) or nowhere yet (`putElsewhere`); `everyTerminal` has them all. `host/terminals.ts` tells the host about each one, whoever made it, and makes those that extensions ask for.

What a shell runs is known from marks in its output, `OSC 633` as VS Code documents them. `src-tauri/shell/` has the scripts that write them, `terminal/shell.rs` has a shell run the right one, and `workbench/terminal/shellIntegration.ts` reads them. A number that only the window and the shell know tells the shell's marks from what a program prints. The output of commands goes to the host only if an extension wants to read it.

Changes that extensions make to the environment (`terminal/environment.ts`) are kept with the workspace, since the first terminal is there before the extensions run. A login shell puts its own folders first in the `PATH` again, so the script repeats such a change after the user's files.

**Tasks.** `workbench/tasks/taskService.ts` runs every task, whoever starts it. It asks extensions through `TaskProviders` (`host/tasks.ts`) when somebody wants to see their tasks, or runs one from a file whose type is an extension's (`needsProvider`). A task that an extension runs itself fills the terminal as a `PseudoProgram`. The host keeps the task objects that it has told of (`node/api/tasks.ts`), so extensions get their own objects back with each event.

**Debugging.** The window runs every session (`workbench/debug/debugService.ts`) and speaks the Debug Adapter Protocol. Extensions come in through `DebugExtensions` (`host/debug.ts`) at four points: they complete a configuration as it is written, complete it again once its variables have values and its `preLaunchTask` has run, say how to reach the adapter, and listen to what is said. An adapter runs in the host if an extension has it or listens to it (`node/debugAdapter.ts`), and then ends with the host. Others are started by Rust (`dap.rs`), so that extensions cannot slow them down or take them along. Breakpoints are the window's. The host has a copy, and counts its own changes, so that a list sent before one of them does not undo it. A source that only the adapter has is a read-only text with the scheme `debug:` (`sources.ts`).

**Source control.** Git is the app's own (`workbench/scm/repository.ts`, in Rust `git.rs`), so that it works without an extension. An extension's source control is a `ScmSource` (`scm/sources.ts`) beside it, and the view draws both from the same parts (`scm/parts.tsx`). Change bars come from a `Baseline` (`scm/quickDiff.ts`): Git's index, or a text that an extension names. What is ignored is what `git status` says, never our own reading of `.gitignore`; `scm/ignoreFiles.ts` has the Explorer leave it out (`explorer.leaveOut`). Commands of extensions in Git's menus get a `Reference`. The host turns it into the object of the extension that has the same repository as `git`, or makes a plain one (`node/api/scm.ts`).

Other extensions ask VS Code's Git extension about repositories, so it comes with the app, but without its interface. `withoutInterface` in `scripts/builtin-extensions.mjs` leaves out what it contributes, except its settings. `scripts/stand-ins/git.mjs` replaces its modules that only show something, and the host keeps its source controls to itself. Two things go between it and the app's view: the commit message, and which repository is selected (`onGit` and `onGitMessage`). It starts with `onOtherPrograms`, so a window without other extensions does not ask Git everything twice. It only opens a repository that the user trusts (`isFolderTrusted` in `trust/trust.ts`).

**Files in Git.** A file at a commit has a `git:` address (`workbench/scm/gitTexts.ts`) in the form that VS Code's Git extension uses, so extensions can name and open it. An extension that provides `git:` itself comes before the app.

**Timeline.** The Timeline view (`workbench/timeline/`) puts several sources together by time. Git is the app's own (`gitTimeline.ts`), and extensions have others, for files and folders or for the workspace. Each source is asked by itself and can be cancelled: a slow one holds up nobody else, and one that fails takes nothing away. Where a source with older items ends, the list ends with "Load more", as what comes next is not known. The items of extensions stay in the host until the view lets go of their page. A command in the menu gets the very object if it belongs to the extension that made it, and a read-only copy otherwise (`Owned` in `node/references.ts`).

**Tests.** The objects of a test controller stay in the host (`node/api/tests.ts`). The window has a copy of the tree (`workbench/testing/tests.ts`), where a test is named by the ids on the way to it. Extensions often replace all their tests after each change, so the host compares them with what it last sent and passes on only the difference. Results belong to that name, and so they outlive the objects. A request of the user makes one result (`results.ts`), also if several extensions take part (`runTests.ts`). The state of a test that has others in it is the worst of theirs.

**Comments.** Threads and comments stay in the host (`node/api/comments.ts`), which sends a whole thread after each change. The window (`workbench/comments/`) keeps what belongs to the user: what is being written, and whether a thread is open. A comment has a number that goes with the extension's object, so a half-written change survives a new list of comments. The mark of a thread follows the text. The extension's range counts again only when it names another one. A file can be open in two editors, so which box gets the focus is kept per editor (`commentEditor.tsx`), not per thread. Boxes between lines are `editor/editorZone.ts`, which inline assist uses too.

**Notebooks.** The window has the open notebook (`workbench/notebook/notebookModel.ts`, with its file in `notebookFile.ts`), and the host has a copy (`node/api/notebooks.ts`). Only an extension knows what a file looks like: it reads the bytes into cells, and writes them (`HostNotebooks.read` and `write`). A notebook is an `OtherDocument` like those of custom editors, so auto save and hot exit know it. Its backup is in a form of our own, so it can be brought back before any extension runs. The text of a cell is a Monaco text with an address of its own (`vscode-notebook-cell:`), which extensions get as a document. What happens to the cells themselves is undone in the model.

- The editor (`NotebookEditor.tsx`) is a list that scrolls as a whole. Cells get a Monaco editor when they come near the part in view. `notebookView.ts` is what one editor has for itself: the selection, the focus, whether a text is being edited, and find (`notebookFind.ts`). It stays on the page while another tab is shown (`keepMounted`), so nothing in it may be `visibility: visible`: that would show through. `inherit` is what it has to be.
- Outputs, and Markdown that is rendered, are in one page behind the cells (`outputPage.ts`). It is a webview with an origin that all notebooks share and nothing else has. `outputProgram.js` runs in it: it loads the renderers of extensions, draws each output at the place it is told, and says how high it is. `cellLayout.ts` keeps the room between the cells for that. Outputs that can run programs are left out if the workspace is not trusted (`renderers.ts`).
- Kernels are in the host. `kernels.ts` knows them, which one a notebook has, and what each cell is doing.
- A comparison is a `DiffInput` like others. `diffView` in `editor/editors.ts` lets another part of the app draw some of them: `NotebookDiffPage.tsx` has the extension read both texts, and `notebookDiff.ts` finds which cells belong together.
- A cell's breakpoints (`debug/cellBreakpoints.ts`) live as long as its notebook is open, since its address does.

`.ipynb` files are read by VS Code's own extension for them (`ipynb`), and `notebook-renderers` draws the usual kinds of output. Not there: interactive windows, find in outputs, and preloads that an extension declares (`notebookPreload`), which is not part of the stable API.

**AI.** Extensions and agents meet in four ways. `protocol/ai.ts` has what travels, and `host/ai.ts` is the window's side.

- **Tools of extensions** (`node/api/agentTools.ts`) go to agents in threads through a server like the one for lanes (`agent-host/extensionTools.ts`), which the agent starts as `twominal-extensions`. Most agents ask before they use a tool. `asksFor()` recognises that request by the tool's name and its input, so that the user is not asked twice. If there was none, the session asks on the agent's behalf (`demand`). Which tools are offered is in `workbench/agents/extensionAi.ts`, as are the tool servers of extensions.
- **What an extension edits for an agent** is treated as what the agent writes itself (ARC-4): it is saved, recorded as a write, and reviewed in the thread. That goes for a tool that the agent uses and for a chat participant, which is the agent. The window gives each such piece of work a number (`workbench/agents/agentEdits.ts`). The host knows for which one code runs, also after an `await` (`runWork` in `node/extension.ts`), and says it with `applyEdit`, `TextEditor.edit` and `insertSnippet`. `AgentSession.editFiles` then compares the files before and after. What such code writes to the disk by itself, with `workspace.fs` or with Node.js, is found as the changes of a command are, in a Git repository. An edit that comes after the work is done is the extension's own and stays unsaved.
- **Language models** are the user's agents (`agent-host/modelRequests.ts`). A request is a session of its own with an agent process that stays for a while. As in inline assist, only reading in the workspace is allowed (`readOnly.ts`), so an agent is offered only if it can be made to ask (`asksFirst`). An extension's own tools for a request are the server `twominal-request`. A call of one ends the answer, as it does with a model, and the agent waits. The next request brings the result, and the conversation that holds the call goes on. If that is gone, a new one is told everything so far (`modelText.ts`).
- **Who may ask** is kept in `accounts.json`, beside the accounts that extensions may use.
- **Chat participants** (`workbench/agents/participants.ts`) are an `AgentConnection` without a process. `AgentServices.ownAgent` gives it to a session in place of one, so the session knows no difference. The host keeps the turns that an extension gets to see (`node/api/chat.ts`). After a restart the window sends them again from the transcript. Buttons and follow-up questions belong to the last answer and are not kept.

Not there: chat sessions, skills and instructions of extensions, which are not part of the stable API, and participants that are called in the middle of another thread.

**Accounts.** An extension that can sign in to a service has the sessions, and the window has the say (`workbench/accounts/accounts.ts`). Another extension's request goes from the host to the window, which reads the sessions from the first one, looks in `accounts.json` whether this extension may use the account (`access.ts`), and asks the user otherwise. An extension that does not want to disturb leaves a wish in the Accounts menu. The tokens are kept by the extensions, in their secrets. GitHub's is VS Code's own, without the id of the app that Microsoft has registered for VS Code. An id for Twominal Code belongs into `GITHUB_CLIENT_ID` in `scripts/builtin-extensions.mjs`. Until there is one, only personal access tokens are offered.

**Links.** The system hands `twominal-code:` links to Rust (`links.rs`, through Tauri's deep-link plugin), where they wait until a window takes them. `asExternalUri` puts the name of the window into a link, so that the answer of a browser comes back to where it was asked for. The window asks the user and passes the link on (`workbench/links/links.ts`).

Secrets are in `secrets.json`, encrypted with a key from the system's keychain (`secrets.rs`). There is one keychain entry however many secrets there are, and the name of the extension is part of what is encrypted, so one extension's secret cannot be passed off as another's.

Tests start the real host with small extensions (`testHost.node.ts`). `testWindow.node.ts` is a window without its Rust side: the real services, editors and settings on the real disk, in happy-dom. The tests `host/*.node.test.ts` connect it to the real host.

Microsoft's tests of the API (`vscode-api-tests`) have been run against the host as a check from outside. They are not part of this repository. Two things that they test in the stable API are different here: several reveals in a tree share one question to the extension, and `files.autoGuessEncoding` does nothing yet.

`npm run compat` (`scripts/compat/`) uses the same window to try real extensions. `run.mjs` downloads those that `extensions.json` names, in the versions given there, so that two runs can be compared. It starts one container for each, without a network. Inside, `trial.node.test.ts` starts the window with a small project, waits until the extension is active, opens files of its languages and shows its views. An error in the log is one too many, unless `notes.json` explains it: somebody has then looked into it, and found for example that the container has no network. Results are in `node_modules/.cache/twominal/compat/`, and a full run writes them into [compatibility.md](compatibility.md).

## Speed

The targets are in SRS 5.1, and `npm run perf` measures them (see [Tests](#tests)). The last results are in [performance.md](performance.md). What keeps the window quick:

- **Nothing that grows with a file happens on the page's thread.** Change bars are compared in a worker (`scm/comparing.worker.ts`, with the client in `scm/comparison.ts`). It keeps Git's lines, so only the text goes there. A result for a text that has changed since is thrown away.
- **A text is read in pieces.** `textBytes` (`editor-core/textBytes.ts`) turns a model into UTF-8 from a snapshot and lets keys in between. Backups use it: one line of JSON says whose the backup is, and the text follows as it is, so neither side has to parse 50 MB. Backups of one editor are written one after the other.
- **Of a transcript, only a range is drawn** (`agents/TranscriptView.tsx`): its end, or what is around the place the user scrolled to. Scrolling adds a few entries per frame on one side and drops others on the far one, and the entry in view stays where it is. So an entry can be drawn anew at any time: what the user opened in it belongs in `useChoice`, not in `useState`.
- **A command that reads folders or files is `async` and uses `spawn_blocking`.** Tauri runs other commands on the app's main thread, and while that is busy no window draws a frame. The page does not notice, as its own timers go on. `watch_start` is an example: it first reads the whole folder.
- **Terminal output is gathered for 8 ms** (`forward` in `terminal.rs`), because each message costs the page the same, whatever its size. The first piece after a pause goes at once. If the page cannot keep up, the program has to wait.
- **At rest, nothing looks whether something happened.** The end of a process is waited for (`Ending` in `platform/child.rs`), not polled. And WebKit animates the caret of the text box with the focus, also of the unseen ones that Monaco and xterm take keys in. So after 10 seconds without input, `motion/hiddenCaret.ts` selects an invisible character there instead, and puts everything back before the next input arrives. It does nothing while a screen reader is on.

## When something ends unexpectedly

SRS 5.2, and `npm run crash` tries it (see [Tests](#tests)).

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

## Tests

- **Front end:** vitest, next to the code (`*.test.ts`). Tests named `*.node.test.ts` start real programs, such as the scripted agent, and are type-checked with `tsconfig.node.json`.
- **Rust:** unit tests in each module, run on temporary folders and repositories.

`npm run check`, `npm test`, `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings` and `cargo test` must all pass before each commit.

`npm run perf` (`scripts/perf/`) measures the targets of SRS 5.1 in the real app. `run.mjs` builds it with `VITE_PERF`, under a name and with folders of its own. For each scenario it makes a project, settings and sessions (`data.mjs`), starts the app with a `perf.json` in the project that says what to do, and judges what comes back (`report.mjs`). `app.mjs` has what starts and ends that app. In the window, `src/perf/` does what a user does: it opens files, presses keys, turns the wheel, and notes when each frame was drawn. `main.tsx` loads it only in that build, so the released app has nothing of it. A key counts from when a worker says it is due, not from when the page gets to it, so a page that is busy cannot hide how late it is. Use at rest is counted from outside, as the processor time of all processes that belong to the app.

`npm run crash` (`scripts/crash/run.mjs`) uses the same build to check SRS 5.2. The page (`src/perf/crash.ts`) works as a user does, and the script ends the app with `SIGKILL`, or a process of it that the page names. Then the app starts again, or the page is loaded again, and says what it has. After a `SIGKILL` the system still writes what it was given, so this says nothing about a power loss. For REL-3, `sandbox-exec` starts the app with no way to another computer. The system then refuses a route at once, as it does without a network; a network that comes and goes is tried in `network.test.tsx` only.
