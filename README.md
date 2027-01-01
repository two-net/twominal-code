# Twominal Code

<img src="branding/app-icon.svg" alt="" width="96" height="96" align="right" />

Twominal Code is a local-first desktop code editor. It runs VS Code extensions, works with AI coding agents through the [Agent Client Protocol](https://agentclientprotocol.com), and has Vim editing built in.

**Website:** [two-net.github.io/twominal-code](https://two-net.github.io/twominal-code/)

**Status:** before version 1.0. [docs/acceptance.md](docs/acceptance.md) says what is still open. [SRS.md](SRS.md) says what it will do, and the issues say how far along it is.

- Editor with splits and tabs, the command palette, the file explorer, Quick Open, search and replace, and a References view
- A title bar with the command center, Go Back and Go Forward, and buttons for the side bars, the panel and your agents
- Integrated terminal, Git (using the `git` you have installed), tasks from `.vscode/tasks.json`, and Run and Debug from `.vscode/launch.json`
- Several folders in one window, from a `.code-workspace` file
- Settings and keyboard shortcuts in VS Code's files and names. Dark, Light and System appearance. Cascadia Code, with ligatures. Motion that follows the operating system
- VS Code extensions from [Open VSX](https://open-vsx.org) or a VSIX file
- Agents such as Claude, Codex, Grok and Google Antigravity, each in its own process. Several of them side by side in the Harness
- Vim on by default, notebooks such as `.ipynb`, and snippets
- PDFs with find, an outline, and forms that you can fill in and save
- Videos in a player that goes from picture to picture, and gives one to an agent
- Workspace trust, session restore, and import of settings from VS Code, VS Code Insiders or VSCodium

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/splash-dark.webp">
  <img alt="The splash screen while Twominal Code starts: the logo, the name, the version and what it is doing, here opening the workspace." src="docs/screenshots/splash-light.webp">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/agent-review-dark.webp">
  <img alt="Claude has added a comment to a file. The editor marks it with Accept and Reject, and the Agents view beside it has the thread that made the change. A white fox from the VS Code Pets extension runs along the bottom of the Explorer." src="docs/screenshots/agent-review-light.webp">
</picture>

## Install

On a Mac with Apple silicon:

```sh
curl -fsSL https://raw.githubusercontent.com/two-net/twominal-code/main/install.sh | sh
```

It puts the latest release in Applications, after comparing it with the release's `SHA256SUMS`. Run it again to update. The app is not signed by Apple, so macOS blocks it when a browser downloaded the `.dmg`. curl does not mark what it downloads, so this copy opens.

The installers for Windows and Linux are on the [releases page](https://github.com/two-net/twominal-code/releases/latest). Windows warns about its installer as it is not signed either: **More info › Run anyway**.

After that the app updates itself, as VS Code does. It looks for a new version when it starts and once a day, downloads it, and checks it against the signature of the release key. **Restart to Update** in the Manage menu (the gear) installs it. On Windows its installer runs, without questions. The `.deb` and `.rpm` packages, and an app in a folder you cannot write to, are not replaced: the app says that there is a new version and opens its page. `update.mode` sets when it looks: `default`, `start`, `manual` (only when you choose **Check for Updates...**) or `none`.

## The `twc` command

`twc` opens files and folders, and starts the app if it is not running:

```sh
twc .                     # the current folder
twc ~/src/project         # a folder
twc notes.md              # a file, which may not exist yet
twc team.code-workspace   # a multi-root workspace
twc                       # bring the app to the front
twc --help
```

Each folder or workspace has its own window. Opening it again brings that window to the front. A file opens in the window that already has its folder, or in a window of its own. Saving a new file creates it.

**On your PATH.** The installers ship `twc` next to the app.

- **macOS:** **Twominal Code › Install 'twc' Command in PATH** links `/usr/local/bin/twc`.
- **Linux:** the .deb and .rpm packages install `/usr/bin/twc`. Otherwise **Help › Install 'twc' Command in PATH** links `~/.local/bin/twc`. An AppImage is mounted in a new place on every start, so that item does not apply to it.
- **Windows:** **Help › Install 'twc' Command in PATH** adds the install folder to your user PATH. Open a new terminal afterwards.

**Uninstall 'twc' Command from PATH** removes it.

**From a file manager.** Twominal Code is in Open With for text and source files, PDFs and videos. It becomes the app that opens them on a double-click only if you choose that. Folders can be opened on macOS, and on Windows (**Open with Twominal Code**, under **Show more options** on Windows 11). On Linux, Open With comes with the .deb or .rpm, and folders stay with the file manager. You can drop files and folders on the Dock icon, on the Explorer (to copy them in), on an editor (to open them), or onto a message to an agent. Copy and Paste in the Explorer use the system clipboard.

## Working with VS Code projects

Twominal Code reads the files VS Code uses, as they are:

- `settings.json`, `keybindings.json` and snippets, with VS Code's setting names, command ids, `when` clauses and key bindings
- a folder's `.vscode/settings.json`, `tasks.json`, `launch.json`, `extensions.json` and `*.code-snippets`
- `.code-workspace` files

Search and Quick Open follow Git's ignore files, and so does the Explorer with `"explorer.excludeGitIgnore": true`. It writes one of these files only when you change a setting or a key binding through it, and then it keeps the comments and the formatting. Settings it does not know are left as they are.

Debug sessions use lldb-dap (C, C++, Rust, Swift), debugpy (Python) or Delve (Go) when those are installed, a debugger from an extension, or any adapter you add in `twominal.debug.adapters`.

Known limits:

- Extensions get VS Code's stable API, version 1.150. Proposed API is not available, so an extension that needs it does not run. **Output › Extension Host** names what an extension asks for.
- In [safe mode](#starting), TypeScript, JavaScript, JSON, CSS and HTML have only what the Monaco editor knows, without type checks.
- On Windows and Linux the app is tested before each release, and no person has used it there yet. Input methods, scaled screens and screen readers are what those tests cannot judge.
- Windows PowerShell 5.1 may forbid scripts. The terminal respects that, and then it cannot tell where a command begins and ends.
- On macOS, the first time a debugger starts a program, the system asks for permission to use the developer tools. Until that is allowed, a C, C++, Rust or Swift session waits at the start.

## Workspace trust

A folder can bring programs with it: tasks, debug configurations, Git hooks, settings that name a shell, and files that extensions run. The first time you open one, Twominal Code asks whether you trust its authors. You can trust that folder, or everything under the folder around it.

Until you do, the window is in **Restricted Mode**. Reading and editing work. Tasks and debug sessions ask first, and tasks do not start by themselves. Source control is off. Extensions that do not say they are safe here are off. Folder settings that name a program or a shell are ignored, and so are the folder's tool servers for agents. Threads start in Ask, and Bypass is unavailable. Claude, Codex and Gemini CLI are told to leave the folder's agent settings alone. Any other agent starts only after a question.

A terminal you open yourself is an ordinary shell in that folder. Taking trust back stops agents that are running, and their threads continue in Ask.

**Manage Workspace Trust** in the Command Palette lists what you trust. `security.workspace.trust.enabled` and `security.workspace.trust.startupPrompt` are read from your own settings only.

## Extensions

Open **Extensions** (Shift+Cmd+X on macOS, Ctrl+Shift+X elsewhere), search, and **Install**. What an extension needs is installed with it. The gear disables it everywhere or in this workspace, installs another version, or removes it. The search box takes VS Code's filters, such as `@installed` and `@category:themes`.

Extensions come from [Open VSX](https://open-vsx.org), or from a registry with the same API named in `twominal.extensions.registry`. Only your user settings count for that address, so a project cannot redirect it. Microsoft's Marketplace cannot be used: its terms allow only Microsoft's own products. **Install from VSIX...** takes a file an author offers.

A download is compared with the checksum the registry publishes. If there is none, Twominal Code says so and asks. An extension runs with your rights. A checksum shows that the file is the publisher's.

If the newest version needs an API later than 1.150, the newest that fits is installed. Some cannot work here. A few are kept to Microsoft's products by license (C/C++, Pylance, C# Dev Kit, Live Share). Remote and container extensions need parts this app does not have. A few, such as GitHub Copilot, use API that is not stable yet. [How well the most-used extensions work](docs/compatibility.md) is its own page.

Languages, grammars, themes, TypeScript and JavaScript language services, Emmet, Markdown preview, the buttons that settle merge conflicts, and Jupyter notebooks come with the app, built without telemetry. Type `@builtin` to see them. They can be disabled. Two of them fetch from the web when the setting is left on: JSON schemas (`json.schemaDownload.enable`) and the types of packages a JavaScript project uses (`js/ts.tsserver.automaticTypeAcquisition.enabled`).

Extensions start when something needs them, in one process per window, on a Node.js 24 that comes with the app. Twominal Code collects no telemetry, and tells every extension that telemetry is off. Signing in to GitHub, for extensions that need it, uses a personal access token, kept encrypted on your computer. There is no GitHub app registered for Twominal Code yet.

[docs/extensions.md](docs/extensions.md) describes the extension host.

## Agents

Twominal Code has no AI of its own. Agents are other companies' programs, and you use them with your own accounts. Twominal Code never sees, asks for or keeps your credentials.

1. **Agents › Manage Agents** offers Claude, Gemini, GPT and Grok, then the rest of the [ACP registry](https://github.com/agentclientprotocol/registry). **Install** puts an agent in the data folder. If it needs [Node.js](https://nodejs.org) or [uv](https://docs.astral.sh/uv/), the page says so.
2. **New Thread** starts it in the project. **Sign In** runs the agent's own sign-in.
3. Write what you want done. The pickers choose a model and an effort. `/` lists the agent's commands.

An archive is compared with the checksum in the registry. For npm, the packages are listed without running them, and each is checked against npm's checksum. Where there is no checksum, including every agent installed with uv, you are asked first.

Installed agents are kept up to date: once a day the app looks for newer versions and installs them. A version that cannot be verified is left for you to **Update** on the Agents page. A running thread keeps the version it started with. `"twominal.agents.autoUpdate": false` turns this off.

Each thread is its own process. Threads stay readable after a restart. `@` adds the selection, terminal output, files, folders and symbols. You can drag those in, or paste a picture. While an agent is busy, Enter adds to the running turn when the agent can take it (Claude and Codex can). Otherwise the message waits. Alt+Enter always waits.

Edits stay marked until you accept or reject them in the editor, or in **Review Changes**. **Undo Turn** takes a whole turn back. Changes made by a command are found only in a Git repository, and not in ignored files. Binary files and files over 1 MB are listed and cannot be put back. Before its first message, a thread can work in a new Git worktree under `<repository>.worktrees/`, starting from the last commit.

**Inline assist** (<kbd>⌘I</kbd> or <kbd>Ctrl+I</kbd>) proposes a diff at the selection. The file changes when you accept. `twominal.inlineAssist.agent` keeps the agent.

Show the Agents view with <kbd>⌃⌘I</kbd> (<kbd>Ctrl+Alt+I</kbd>). `twominal.agents.location` puts it in the secondary side bar, the primary side bar, or the panel. `twominal.agents.notifications` is `all`, `app` or `off`.

### What an agent may do

The mode belongs to one thread, which keeps it after a restart. A new thread starts in the mode you picked last in the workspace, which is Ask until you pick another. In a folder you do not trust, every thread starts in Ask.

| Mode | Edits in the workspace | Commands and other tools | Outside the workspace |
| --- | --- | --- | --- |
| Ask | asks | asks | asks |
| Accept Edits | allowed, except files that can run something or change what agents may do, such as `.git` and `.vscode` | asks | asks |
| Bypass (only in a folder you trust) | allowed | allowed | allowed |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/agent-permission-dark.webp">
  <img alt="Claude asks to change a file. The request shows the diff, with Allow Once, Allow Edits for This Turn and Reject. A white fox from the VS Code Pets extension runs in the Explorer." src="docs/screenshots/agent-permission-light.webp">
</picture>

**Allow Once**, **Allow … for This Turn** and **Reject** answer a request. The transcript has every tool call the agent reports, every decision, and every file, command and tool used through Twominal Code. It is written at once. Deleting a thread deletes the transcript.

An agent is an ordinary program with your rights. Twominal Code decides what the agent asks for, and what it reads, writes and runs through Twominal Code. It also holds the agent in a mode that asks, when the agent has one. Beyond that:

- An agent that uses tools of its own, and does not ask, cannot be stopped. A change it reports afterwards is marked in the transcript. What it does not report is absent.
- Allow-rules in the agent's own settings still apply, including those of a folder you trust. So do commands the agent treats as harmless.
- **Google Antigravity edits files without asking when its own `toolPermission` is `always-proceed`**, including in Ask. Set that to `request-review` to be asked. The thread says so under the message box.
- A script can reach further than the paths found in its command line.

**Add Custom Agent...** adds any ACP agent by its command, in your user settings under `twominal.agents.servers`. A workspace cannot define one, because that names a program to run. Tool servers come from `mcp.json` in your User folder and from `.vscode/mcp.json`. You see a workspace server's commands before they are passed on, and again when they change.

```jsonc
"twominal.agents.servers": {
  "my-agent": {
    "name": "My Agent",
    "command": "my-agent",
    "args": ["--acp"],
    "askMode": "ask"
  }
}
```

Agents in threads can use tools that extensions provide for language models. The thread's mode applies, and Twominal Code asks if an agent calls one without asking. Chat participants have threads of their own. An extension that wants a language model is offered your installed agents, after you allow it. Agents that cannot be made to ask, Google Antigravity and custom agents with no `askMode`, are not offered.

### The Harness

The Harness shows several threads of one project side by side, as lanes. Open it with <kbd>⌃⇧⌘I</kbd> (<kbd>Ctrl+Shift+Alt+I</kbd>), or from the Agents view. A lane is a thread: the Agents view shows the same one, and closing a lane only takes it off this page.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/harness-dark.webp">
  <img alt="The Harness with two Claude lanes side by side, each answering its own question about the code." src="docs/screenshots/harness-light.webp">
</picture>

Lanes can list each other and send a message. Sending asks for permission, except in Bypass, and the turn that follows uses the stricter mode of the two. **Let Another Lane Review the Changes...** sends the diff since the last commit. **Save Handoff** asks the agent for a summary you can send to another lane, or to a fresh context.

## Editing

**Vim** is on from the start. Turn it off on the first-launch Welcome tab, or later with **Toggle Vim Mode**. If you enable a Vim extension, the built-in mode steps aside. Defaults follow Neovim where it has them: `gd` and `K` for the language features, `gc` to comment, `ys` `cs` `ds` to surround, and the usual window and Ex commands (`:w`, `:q`, `:e`, `:sp`). Mappings live in your user settings.

| Setting | Default |
| --- | --- |
| `twominal.vim.enabled` | `true` |
| `twominal.vim.useSystemClipboard` | `false` |
| `twominal.vim.leader` | `\` |
| `twominal.vim.keymap` | `{}` |
| `twominal.vim.timeout` | `1000` |
| `twominal.vim.handleKeys` | `{}` |

`.vimrc` is not read. On macOS a held key repeats while Vim is on, so `j` keeps moving.

**Notebooks.** `.ipynb` files open as cells. Running one needs a kernel from an extension, and asks first in a folder you do not trust yet. With a cell selected, Enter edits it and Esc leaves it. Then A and B add a cell, M and Y change its kind, and D D deletes it.

**PDFs.** A `.pdf` file opens as pages, in the colours that they are printed in. The toolbar has the outline and small pictures of all pages, the page number, the zoom and find. Fields of a form can be filled in and saved like any other change, with undo. Select a passage and choose **Add Selection to Thread** to give it to an agent, with its page. Scripts in a PDF never run, so a form does not calculate anything by itself. Highlights, comments, signing and printing are not there.

**Videos.** `.mp4`, `.m4v`, `.mov` and `.webm` files open in a player. Space plays and stops, ← and → go 5 seconds, `,` and `.` go one picture back or on, `<` and `>` change the speed, ↑, ↓ and M are for the sound, and F is full screen. **Go to Time** (**Ctrl+G**) takes a time such as `1:23.5`. When the file is made again, the player takes the new one and stays at the same time. **Add Frame to Thread** gives the picture that you see to an agent, with its time. Which videos play is up to the system: H.264 does on macOS and Windows, and HEVC, as iPhones record it, may have sound but no picture on Windows. On Linux they need GStreamer's plugins, which the .deb and .rpm recommend. The AppImage does not bring them, so videos will probably not play in it.

**Pictures.** `.png`, `.jpg`, `.gif`, `.webp`, `.avif`, `.bmp` and `.ico` files open as pictures. Click one to see it in its actual size. When one has changed, Source Control, the Graph and the Timeline show what it was next to what it is. An `.svg` file is compared as text.

**Terminal.** **View › Terminal** opens your login shell. In bash, zsh, fish and PowerShell the app can see which command ran, in which folder, and how it ended. It does that by running a script of its own after your shell files, and it changes none of them. `"terminal.integrated.shellIntegration.enabled": false` turns that off.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/source-control-dark.webp">
  <img alt="Source Control with one changed file, its diff side by side, and Git in the terminal below." src="docs/screenshots/source-control-light.webp">
</picture>

**Fonts and motion.** Code is drawn in Cascadia Code. `editor.fontFamily`, `editor.fontLigatures` and `twominal.font.features` choose another font, ligatures, and OpenType features such as `ss01`. **Preferences: Motion** sets `twominal.motion.level` to `system` (the default), `full`, `reduced` or `off`. Animations stay under 200 ms, and nothing waits for one.

**Keyboard and screen readers.** Every action is in the Command Palette (**⇧⌘P** / **Ctrl+Shift+P**), and can take a key in the Keyboard Shortcuts editor. F6 moves between parts of the window. The app notices a screen reader. If it misses yours, set `editor.accessibilitySupport` to `on`. **Open Accessible View** (**⌥F2**) shows terminal output, or a proposed edit, as text. **Zoom In** and **Zoom Out** set `window.zoomLevel`. `editor.fontSize` and `terminal.integrated.fontSize` size those two on their own.

## Starting

While the app starts, the window shows the logo, the version and the stage, such as restoring the session. Further windows have no splash screen. `"twominal.splash.enabled": false` turns it off.

If startup fails, or takes longer than 15 seconds, the window offers **Open Logs** and **Restart in Safe Mode**, which starts again with every extension disabled. You can also start that way while the app is not running, by passing `--disable-extensions` to the app itself:

```sh
open -a "Twominal Code" --args --disable-extensions
```

What you have not saved is written to a backup a second after you stop typing, and at least every five seconds while you go on. After a crash, about the last five seconds can be missing. The next start reopens every window that still has unsaved changes.

## Where Twominal Code keeps its files

Your own files:

| | Folder |
| --- | --- |
| macOS | `~/Library/Application Support/com.twominal.code/User` |
| Linux | `~/.config/com.twominal.code/User` |
| Windows | `%APPDATA%\com.twominal.code\User` |

That folder holds `settings.json`, `keybindings.json`, `mcp.json` and `snippets/`.

The app's state is in the data folder: the same folder on macOS, `~/.local/share/com.twominal.code` on Linux, and `%APPDATA%\com.twominal.code` on Windows.

- `state.json` — recent folders and files, windows to reopen, and whether the first-run setup is done. Under `workbench`: `recentCommands` (commands last run from the palette), `extensionUpdates` (when extensions were last checked, and what was newer) and `agentUpdates` (the version of each agent that the app last installed or tried by itself, and when)
- `workspaceStorage/<id>/state.json` — that workspace's layout and open editors
- `workspaceStorage/<id>/agents/` — each thread's `.json` and `.jsonl` transcript, plus `actions-without-thread.jsonl` and `handoffs/`
- `agents/` — agents you installed, and the last copy of the registry
- `extensions/` — extensions you installed, and `installed.json`
- `extension-state/<id>.json` and `extension-storage/<id>/` — what an extension keeps for every workspace. The same two under `workspaceStorage/<id>/` are for that workspace
- `secrets.json` — secrets extensions keep, encrypted. The key is in the system keychain
- `machine-id` — a random id an extension can ask for. It names neither you nor the computer
- `accounts.json` — which extensions may use which accounts
- `trust.json` — folders you trust
- `shell/` — the scripts that tell the terminal where a command starts and ends
- `webview-ports.json` — the local port of each extension's pages, and of videos
- `backups/<id>/` — unsaved changes, until you save or revert
- `Workspaces/<id>/workspace.code-workspace` — a workspace made by adding a folder, before you save it somewhere
- `update/` — a new version of the app, downloaded and verified, until it is installed. The next start deletes it

While an agent works in a Git repository, the cache holds `git-snapshots/` (macOS `~/Library/Caches/com.twominal.code`, Linux `~/.cache/com.twominal.code`, Windows `%LOCALAPPDATA%\com.twominal.code`). Worktrees you give a thread sit beside the repository, in `<repository>.worktrees/`.

Logs are in `~/Library/Logs/com.twominal.code` on macOS, and in a `logs` folder of the local data folder on Linux and Windows. **Output › Main** shows the current log.

Deleting these folders resets the app. VS Code's own folders are only read. Agents keep sign-in and sessions where their vendors put them.

Twominal Code sends none of your code or prompts. Agents and extensions you installed may, and so does Git when you push. It contacts the agent registry when you open the Agents page and, while an agent from it is installed, by itself to look for updates. It does so at most once a day unless you choose **Refresh**. It downloads an agent, or its update, from the address in that registry, from npm, or with uv. With `"twominal.agents.autoUpdate": false` nothing of this happens before you open the page. It contacts the extension registry when you search, open a page or install, when the Extensions view is open and a workspace recommends extensions, and once a day to look for updates. The registry learns which extensions you ask about. The page of an extension also loads the pictures in its README and changelog, from wherever their author keeps them. Those servers learn that some copy of Twominal Code asked, and from which network address. To update itself it asks the app's releases on GitHub, as `update.mode` says, for `latest.json`, and then downloads the new version from there. GitHub learns no more than that some copy of Twominal Code asked.

## Develop

Requires Rust, Node.js 22 or later with npm, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

```sh
npm install
npm run tauri dev       # the app, reloading as the code changes
```

That command, and the build, first run `npm run resources`. It fetches what ships with the app (VS Code's built-in extensions, what their programs need, a grammar for TOML, and Node.js), once, and again when its script in `scripts/` changes. It also builds the program that runs extensions. After a change in `src/extension-host/node/`, run `npm run build:host` and restart.

Checks, as for every commit:

```sh
npm run check           # TypeScript
npm test                # front-end unit tests (vitest)
```

From `src-tauri/`: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, and `cargo test`.

Before each release, GitHub runs the first two once, on Windows, and those of `src-tauri/` on macOS, Windows and Linux (`.github/workflows/check.yml`). On all three it builds the installers, and runs `npm run crash` and `npm run agents -- scripted` with the app that was installed. The other commands below run by hand.

| Command | What it does |
| --- | --- |
| `npm run compat` | Tries the 100 most-downloaded Open VSX extensions, in Docker, and writes [docs/compatibility.md](docs/compatibility.md). `npm run compat -- <id>` tries the ones you name. |
| `npm run perf` | Measures startup, typing, scrolling and the rest against SRS 5.1, on a separate build of the app. The window stays in front for about 15 minutes. `--docs` writes [docs/performance.md](docs/performance.md). |
| `npm run crash` | Ends that build while it works, and checks what is left (SRS 5.2). |
| `npm run access` | Checks names, contrast, keyboard access and zoom (SRS 5.4). Needs the screen. |
| `npm run features` | Walks the window, editor, Git, settings, themes and motion. Needs the screen. |
| `npm run agents` | Has Claude, Gemini, GPT and Grok each make one small change. This uses your accounts. `npm run agents -- scripted` needs none. |
| `npm run accept` | Says what is still open for version 1.0. |

[docs/architecture.md](docs/architecture.md) is the map of the code.

### Translate the interface

The app is in English. A language is one JSON file whose keys are the English texts:

```sh
npm run l10n -- de      # writes or updates src/locales/de.json
npm run l10n            # how far each language is
```

`{0}` and `{1}` stand for values and may change places. A sentence with a number has one form for each plural the language distinguishes (`one`, `few`, `other`). A key may end in `/` and a context, such as `Read {0}/request`. The context is not translated. `›` separates a settings category from the one inside it; translate the category the same way everywhere. The app picks the first system language it has a file for. `twominal.language` overrides that, and `pseudo` marks every text and makes it longer, so anything still in plain English cannot be translated. Languages written from right to left are not supported. In the code, text people read is `t("...")`. See [docs/workbench.md](docs/workbench.md#texts-and-languages).

## Build

```sh
npm run tauri build
```

Installers are written to `src-tauri/target/release/bundle`, for the system the command runs on:

| System | Installers | Tried on |
| --- | --- | --- |
| macOS | `.dmg` | macOS 26 and 27, Apple silicon |
| Windows | `.exe`, for the current user, without administrator rights | Windows Server 2025, x64 |
| Linux | `.deb`, `.rpm` and `.AppImage` | Ubuntu 24.04, x64 and ARM. The `.rpm` was started on Fedora 45 |

A Linux package needs at least the glibc of the system it was built on. Those from GitHub need glibc 2.39 and WebKitGTK 4.1. The installers are not signed yet, so macOS and Windows warn about them.

A tag such as `v1.0.0` publishes a release on GitHub. [docs/acceptance.md](docs/acceptance.md#how-to-release) says what to finish first. The release signs the files that the app updates itself from, and lists them in `latest.json`. The key for that is the repository's secret `TAURI_SIGNING_PRIVATE_KEY`, and its public half is in `src-tauri/src/platform/update.rs`. Make a new pair with `npx tauri signer generate`.

Icons are generated from [`branding/app-icon.svg`](branding/app-icon.svg). See the [brand guide](branding/README.md).

## License

Twominal Code is open source, under the [MIT License](LICENSE). What you send to this repository is under it too.

The license is for the code. It does not cover the name **Twominal Code** or its `»_` mark, in `branding/`, `src/assets/logo.svg` and `src-tauri/icons/`. If you give others a version that you changed, give it a name and an icon of its own. Saying that it is based on Twominal Code is fine. The [brand guide](branding/README.md#using-the-name-and-the-mark) says more.

## Third-party software

Twominal Code includes open-source software, such as the Monaco editor and xterm.js. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The installed app has that file and `LICENSE` beside its `resources` folder.

## Trademarks

Visual Studio Code is a trademark of Microsoft Corporation. Twominal Code is not affiliated with or endorsed by Microsoft.
