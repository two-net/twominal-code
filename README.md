# Twominal Code

<img src="branding/app-icon.svg" alt="" width="96" height="96" align="right" />

Twominal Code is a local-first desktop code editor. It runs VS Code extensions, works with AI coding agents from several vendors through the Agent Client Protocol (ACP), and has Vim editing built in.

**Status:** before version 1.0. [docs/acceptance.md](docs/acceptance.md) says what is still open for it. The app has:

- the window layout, the command palette, and the editor with split editor groups and tabs
- the file explorer, and Quick Open with go to file, line and symbol
- search and replace across the folder
- a **References** view: all references to a name (<kbd>⇧⌥F12</kbd>), and who calls a function and what it calls (<kbd>⇧⌥H</kbd>), where a language's extension knows
- the Settings and Keyboard Shortcuts editors, with `settings.json` and `keybindings.json`
- Dark, Light and System appearance, under **View › Appearance**. System, the default, follows the operating system. **Color Theme** (<kbd>⌘K</kbd> <kbd>⌘T</kbd>, or <kbd>Ctrl+K</kbd> <kbd>Ctrl+T</kbd>) chooses the theme for each
- programming ligatures (`=>`, `!==`) in the editor, diffs and the terminal, with Cascadia Code included as the default font; see [Fonts and ligatures](#fonts-and-ligatures)
- animated state changes, with a Full, Reduced or Off setting that follows the operating system by default; see [Motion](#motion)
- a splash screen that shows how far the start is, and offers a way out if it gets stuck; see [Starting](#starting)
- session restore with hot exit: windows, editors and unsaved changes come back after a quit, a crash or a power loss; see [Unsaved changes](#unsaved-changes)
- the integrated terminal: your login shell, several terminals and side-by-side splits, terminals in the editor area, and terminal profiles from `terminal.integrated.*` settings; see [Terminal](#terminal)
- Git source control: stage, commit and switch branches from the Source Control view, with Git colours in the explorer and change bars in the editor (it uses your installed `git`)
- multi-root workspaces: several folders in one window, opened from or saved to a VS Code `.code-workspace` file, with search, Quick Open, Git and terminals covering each folder, and settings per folder
- tasks from `.vscode/tasks.json` and from extensions, run in the terminal; their problem matchers (such as `$tsc`) fill the Problems panel. When a task that ran for a minute or more is done and you are in another program, the system tells you, and a click leads to its terminal. `task.notifyWindowOnTaskCompletion` sets the time
- Run and Debug from `.vscode/launch.json`: breakpoints (with conditions, hit counts and logpoints, plus function and exception breakpoints), stepping, variables, watch expressions, the call stack and the Debug Console, with `preLaunchTask` and `postDebugTask`. It uses lldb-dap (C, C++, Rust, Swift), debugpy (Python) or Delve (Go) when they are installed, the debuggers of extensions, and any other debug adapter you add to the `twominal.debug.adapters` setting
- AI coding agents over ACP, such as Claude, Codex, Grok and Google Antigravity: installed from the public registry, each thread with its own process, and asking before they change something. You review what they changed in the editor, undo a whole turn, or let one work in a Git worktree of its own; see [Agents](#agents)
- the Harness: several agents at work on one project, side by side, with one box to write in. They can ask each other, review each other's changes and hand work over; see [The Harness](#the-harness)
- Vim mode, built in and on by default: modes, motions, operators, text objects, registers, macros and `:` commands, with Vim keys for the editor's language features and for moving in lists; see [Vim mode](#vim-mode)
- notebooks, such as Jupyter's `.ipynb` files: code and Markdown cells with their outputs, run by the kernels that extensions bring; see [Notebooks](#notebooks)
- snippets from your snippet files and `.vscode/*.code-snippets`
- workspace trust: a folder runs nothing of its own until you say that you trust it; see [Workspace trust](#workspace-trust)
- VS Code extensions, installed from [Open VSX](https://open-vsx.org) or a VSIX file, updated, and turned on and off for everything or one workspace. Themes, languages, snippets and settings work. Programs run: what extensions know about a language (completions, problems, fixes, formatting) is in the editor, and they can use files, editors, messages and settings. Their views and pages work, such as the list of a test runner, a preview or a chat, and so do their terminals, tasks and debuggers. See [Extensions](#extensions)
- importing your settings, keyboard shortcuts and snippets from VS Code (or VS Code Insiders, or VSCodium): offered on the first launch, and later with **Import Settings from VS Code...** in the Command Palette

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

### From Finder, File Explorer and other file managers

Twominal Code offers to open text files and source code, and does not become the app that opens them on a double-click unless you choose that yourself. A file opens in the window that has its folder, or else in one of its own.

- **macOS:** in **Open With**, also for folders. You can also drop files and folders on the icon in the Dock.
- **Windows:** in **Open with**. Folders have **Open with Twominal Code** in their menu, on Windows 11 under **Show more options**.
- **Linux:** in **Open With**, if the .deb or .rpm package is installed. Not for folders, since many systems would then open them here and not in the file manager.

**Copy** and **Paste** in the Explorer use the system's clipboard, so you can copy files to the file manager and back. Files that you cut in the Explorer move when you paste them there. Files from another program are always copied.

You can also drop files and folders from the file manager:

- **on the Explorer**, to copy them into the folder under the pointer
- **on an editor or its tabs**, to open them there; a folder opens in its own window
- **on the message to an agent**, to add them to it

## Working with VS Code projects

Twominal Code reads the files VS Code uses, as they are:

- your `settings.json`, `keybindings.json` and snippets, with VS Code's setting names, command ids, `when` clauses and desktop key bindings
- a folder's `.vscode/settings.json`, `tasks.json`, `launch.json`, `extensions.json` and `*.code-snippets`
- `.code-workspace` files

It also follows Git's ignore files: search and Quick Open leave out what Git ignores, and so does the Explorer with `"explorer.excludeGitIgnore": true`. **Add to .gitignore**, in the menus of the Explorer and of Source Control, adds files to the one at the root of their repository.

It changes one of these files only when you change a setting or a key binding through it, and then it keeps the file's comments and formatting. Settings it does not know are kept as they are.

Known limits, until later work:

- Extensions get VS Code's stable extension API, version 1.150. What VS Code calls proposed API is still being worked on there and is not for installed extensions here, so one that cannot do without it does not run. The output “Extension Host” says which of it an extension asks for.
- In [safe mode](#starting), TypeScript, JavaScript, JSON, CSS and HTML only have what the Monaco editor knows about them, without type checks.
- On Windows and Linux, programs test the app with every change, but no person has used it there yet. Input methods, screens with scaling and screen readers are what they cannot judge.
- Windows PowerShell 5.1 may forbid scripts (`Get-ExecutionPolicy`). The terminal respects that, and then it cannot tell where a command begins and ends.
- On macOS, the first time a debugger starts a program, the system asks for permission to use the developer tools. Until that is allowed, a C, C++, Rust or Swift debug session waits at the start.

## Workspace trust

A folder can bring programs along: tasks, debug configurations, Git hooks, settings that name a shell, and files that extensions run. So Twominal Code asks once, when you first open a folder, whether you trust its authors. You can trust that folder, or everything in the folder around it.

Until then the window is in **Restricted Mode**, and the status bar says so. Reading, searching and editing work as always. What changes:

- A task or a debug session asks for your trust first. Tasks that would run by themselves do not.
- Source control is off, because a repository's own configuration can have Git run programs.
- Extensions that do not say they are safe in such a folder are off. Themes and other extensions without a program stay on.
- Settings of the folder that name a program or a shell are ignored. So are its tool servers for agents.
- Threads start in Ask, and cannot be put in Bypass mode.
- Agents leave alone what the folder sets up for them. A folder can have settings for agents that run programs as soon as a session opens, or that allow things without asking. Claude, Codex and Gemini CLI are told not to use those. For any other agent Twominal Code knows no way to do that, so it asks before it starts one there, and keeps a yes for this workspace.

You can still open a terminal, and it is an ordinary shell in that folder: what you run there, runs. Only the sign-in of an agent, if it needs a terminal, runs in your home folder instead.

If you take your trust back, agents that run are stopped, and their threads go on in Ask. An agent that started before you trusted the folder goes on without the folder's settings for it until you restart it.

**Manage Workspace Trust** in the Command Palette, or a click on **Restricted Mode**, shows what you trust and lets you change your mind. `security.workspace.trust.enabled` turns this off, and `security.workspace.trust.startupPrompt` says when to ask. Only your own settings count for these.

## Extensions

Open the **Extensions** view (Shift+Cmd+X on macOS, Ctrl+Shift+X elsewhere) and type what you look for. Choose one to read about it, then **Install**. What an extension needs, and what belongs to its pack, is installed with it. The gear beside an installed extension disables it, everywhere or only in this workspace, installs another version or removes it.

The search box knows VS Code's filters, such as `@installed`, `@disabled`, `@updates`, `@recommended`, `@category:themes`, `@id:esbenp.prettier-vscode` and `@sort:installs`. The filter button writes them for you.

**Where they come from.** Extensions come from [Open VSX](https://open-vsx.org), or from any registry with the same API that you name in the setting `twominal.extensions.registry`. Only your user settings count for that, so a project cannot redirect it. Microsoft's Marketplace cannot be used: its terms allow only Microsoft's own products. If an extension is not on Open VSX, its author may offer a `.vsix` file. **Install from VSIX...** in the view's menu takes one.

**What is checked.** A download is compared with the checksum that the registry publishes. If there is none, Twominal Code says so and asks. An extension is a program that runs with your rights, as in VS Code, so install only those whose publisher you trust. A checksum shows that the file is the publisher's, not that the publisher means well.

**Which ones fit.** Twominal Code has the extension API of VS Code 1.150. If the newest version of an extension needs a later one, the newest that fits is installed. If none fits, it says why. Some extensions cannot work here. Microsoft's license keeps a few to its own products (C/C++, Pylance, C# Dev Kit, Live Share). Extensions for working on another computer or in a container need parts that this app does not have. A few, such as GitHub Copilot and GitHub Pull Requests, are built on API that is not stable yet. The view names what you could use instead. [How well the most-used extensions work](docs/compatibility.md) has a page of its own.

**What comes with the app.** VS Code's own languages, with their grammars, snippets and typing rules, and its themes. For TypeScript, JavaScript, JSON, CSS and HTML there is also what VS Code knows about them: completions, type checks of the whole project, definitions, renaming and the rest. Emmet's abbreviations work too. Markdown files get links that can be followed and renamed, and a preview, formulas included: `Cmd+K V` opens it beside the text, where it follows the text as you type and scroll, and `Shift+Cmd+V` shows it in place of the text. Jupyter notebooks open as notebooks. Type `@builtin` in the search box to see all of them. They can be disabled, but not removed. They are built from VS Code's source without its telemetry: none of them reports anything to Microsoft or to us. Two of them fetch what they need from the web: the JSON extension gets schemas from a few known places (`json.schemaDownload.enable`), and TypeScript gets the types of packages that a JavaScript project uses from npm (`js/ts.tsserver.automaticTypeAcquisition.enabled`).

**When they run.** An extension starts when something needs it: a command of its own, a file in its language, or a file in the folder that it looks for. All of a window's extensions run in one process beside the window, so a slow one does not hold up your typing. If one keeps the others waiting for three seconds, Twominal Code names it and offers to restart them all. If the process crashes, it is started again. After three crashes within five minutes it stays off until you choose **Restart Extensions**, which the Extensions view then offers. **Developer: Show Running Extensions** in the Command Palette lists what has started, why, and how long each took. What extensions print is in **Output › Extension Host**. They run on a Node.js 24 that comes with the app, so you need none of your own.

**Formatting and fixes.** If two extensions can format a language, Twominal Code asks once which one is to do it, and keeps the answer in `editor.defaultFormatter` for that language. **Format Document With...** uses another one for once. `editor.formatOnSave` formats what you save, and `editor.codeActionsOnSave` first applies fixes, such as `"source.fixAll": "explicit"` or `"source.organizeImports": "explicit"`. A save waits for them, but not for ever: if an extension takes too long, the file is saved without them and the log says so. What extensions say about a language, such as the version of a tool, is behind one item of the status bar.

**Editors for files.** An extension can bring an editor for some kinds of files, such as pictures or tables. **Open With...** in the Explorer's menu and **Reopen Editor With...** in a tab's menu list what there is for a file, and can make one the default. The setting `workbench.editorAssociations` keeps that choice. What you change in such an editor is saved, undone and kept safe like text.

**Terminals.** An extension can open terminals, add kinds of them to the lists of **Create New Terminal (With Profile)** and **Select Default Profile**, find links in them, and change the environment that new ones start with, such as the Python environment to use. It also learns which commands you run in a terminal, and what they write. `terminal.integrated.shellIntegration.enabled` turns that off.

**Tasks.** Extensions find tasks in a project, such as the targets of a build file. **Run Task** lists them under their type, and **Run Build Task** offers those that build. **Configure Task** puts one into `tasks.json`, where you can say more about it. A task there can have an extension's type, and depend on an extension's task by its name (`"dependsOn": "npm: build"`).

**Debuggers.** An extension can bring a debugger for a language, such as the JavaScript Debugger for `node` and `chrome`. Its configurations go into `launch.json`, which completes and checks what each debugger understands. Without a `launch.json`, F5 lets you choose a debugger for the open file. **Select and Start Debugging** also offers what an extension finds in the project by itself, such as the scripts of a package. If an extension has a debugger for a type that Twominal Code has built in (`debugpy`, `go`), the extension's is used. Values can stand beside the lines while a program is stopped: `debug.inlineValues`.

Microsoft's debuggers for C/C++ (`cppdbg`) and C# (`coreclr`) may only be used in Microsoft's own products. lldb-dap and CodeLLDB debug C and C++ as well.

**Source control.** An extension for another version control system, such as Subversion, has its own section in the Source Control view, next to your Git repositories. Files outside of a Git repository get change bars beside their lines if the extension knows what they were before. Menu items that extensions have for Git, such as those of GitLens, are in the menus of the Source Control view. Such extensions ask VS Code's Git extension about your repositories. It comes with the app and starts only if you have installed an extension with a program. It shows nothing of its own: the Source Control view is the app's, and both have the same commit message.

**Timeline.** The Timeline view in the Explorer lists the commits that changed the open file, also under the names it had before. Click one to see what it changed. Its menu compares it with the file on disk, or with another item that you selected before. The pin keeps the timeline of a file while you look at others. Extensions can add their own items, also for folders, and a timeline of the whole workspace. They are shown together by time, and the filter leaves out those you do not want to see.

**Testing.** Once an extension finds tests, the activity bar has a Testing view. It shows them in a tree, and you can filter them by name or with `@failed`, `@executed`, `@doc` and `@tag:name`. In the editor each test has a button beside it. Click it to run the test, or right-click for debugging, coverage and the other ways that the extension offers. The Test Results panel has the output and, where a test compares two texts, their difference. After a run with coverage, the view shows how much of each file was run, and the editor marks the lines. Results are forgotten when the window closes. Tests are programs of the workspace, so they run only in a folder that you trust.

**Comments.** Extensions for reviews and notes show their comments between the lines of a file. A mark beside a line opens and closes them. Where a new comment can be made, a "+" appears beside the line when the mouse is there, or use **Add Comment on Current Selection**. The Comments panel lists those of all files. Comments belong to the extension, and what its buttons do is up to it.

**Accounts.** Some extensions sign in to a service for others, such as Terraform Cloud. Twominal Code asks you before an extension signs in, and before it uses an account that is already there. The person icon at the bottom of the activity bar shows your accounts, which extensions use them, and those that would like to. You can sign out there as well. Twominal Code itself needs no account.

**Signing in to GitHub.** Extensions that work with GitHub can use one sign-in for all of them, as in VS Code. Twominal Code has no app of its own registered at GitHub yet, so there is one way to sign in: a personal access token. GitHub's page for a new token opens with the permissions that the extension wants already chosen. Make the token there and paste it into Twominal Code. It is kept encrypted on your computer, with the key in the system's keychain. Signing out removes it from your computer, but the token stays valid until you delete it at GitHub or it expires. For GitHub Enterprise, put the address of your server into `github-enterprise.uris`.

**Links.** A link that begins with `twominal-code://` and names an extension goes to that extension, for example when you have signed in in the browser. `twominal-code://file/path/to/file:12:3` opens a file at a line and column. You are asked first, as any web page can have such a link.

**Telemetry.** Twominal Code collects none, so there is nothing to turn off. It tells every extension that telemetry is off, whatever `telemetry.telemetryLevel` says in your settings or in a project's. An extension that sends data all the same does so by itself, as any program could.

**Updates.** Once a day Twominal Code asks the registry for newer versions, and the view shows them. It installs them when you choose **Update**, or by itself if you turn on `extensions.autoUpdate`. `extensions.autoCheckUpdates` turns the daily check off.

## Notebooks

`.ipynb` files open as notebooks: cells with code or Markdown, and what the code wrote below them. This comes with the app, so you can read and change a notebook without installing anything. **New File...** on the Welcome page makes a new one. Extensions can bring other kinds of notebooks.

**Running cells** needs a kernel, which an extension brings. The button at the top of the notebook says which one is used, and lists the others. If several would do, it says **Select Kernel**, and if there is none, **No Kernel**. A notebook keeps the kernel that you choose in this workspace. Cells are programs, so in a folder that you do not trust yet, you are asked first.

**Keys** are those of VS Code. With the focus on a cell, <kbd>Enter</kbd> goes into its text and <kbd>Esc</kbd> comes back out. Then single letters work on the cell:

| Key | Action |
| --- | --- |
| <kbd>Shift+Enter</kbd> / <kbd>Ctrl+Enter</kbd> / <kbd>Alt+Enter</kbd> | Run the cell, and go to the next one / stay / add one below |
| <kbd>A</kbd> / <kbd>B</kbd> | Add a code cell above / below |
| <kbd>M</kbd> / <kbd>Y</kbd> | Make it a Markdown cell / a code cell |
| <kbd>D</kbd> <kbd>D</kbd> | Delete the cell |
| <kbd>Alt+↑</kbd> / <kbd>Alt+↓</kbd> | Move the cell |
| <kbd>O</kbd> | Show or hide its outputs |

You can also drag cells by the bar at their left side. Cells can be cut, copied, pasted, split and joined, and all of it can be undone.

**Outputs** can be text, pictures, web pages, formulas and whatever the extensions you have can show. A long text is cut off, with a link to all of it. Click the button beside an output to show it in another form, if it has several. Right-click it to copy it. Outputs run in a page of their own that cannot reach the app. In a folder that you do not trust, those that can run programs are not shown.

**Find** (<kbd>⌘F</kbd>, or <kbd>Ctrl+F</kbd>) searches the text of all cells, and can replace. It does not search outputs.

**Comparing** two versions of a notebook, for example from the Source Control view, goes cell by cell: which ones are new, gone or changed, in their text, outputs or metadata. `notebook.diff.ignoreOutputs` and `notebook.diff.ignoreMetadata` leave out what does not matter to you. The button **Compare as Texts** shows the files as they are.

**Breakpoints** can be set in cells if the notebook's extension can debug them. They are gone when you close the notebook.

## Agents

Twominal Code works with AI coding agents that speak the [Agent Client Protocol](https://agentclientprotocol.com) (ACP). It has no AI of its own. The agents are programs by other companies, and you use them with your own accounts. Twominal Code never sees, asks for or keeps your credentials.

1. Open the **Agents** view in the activity bar and choose **Manage Agents**. The page offers Claude, Gemini, GPT and Grok first, then the rest of the [ACP registry](https://github.com/agentclientprotocol/registry). **Install** puts an agent in Twominal Code's own data folder. Some agents need [Node.js](https://nodejs.org) or [uv](https://docs.astral.sh/uv/); Twominal Code says so if it is missing.
2. **New Thread** starts the agent in your project's folder. If it is not signed in, **Sign In** runs the agent's own sign-in.
3. Write what you want done. The pickers below the box show the models and efforts the agent offers, and `/` lists its commands.

**What is checked.** An agent that is an archive is compared with the checksum in the registry. For one from npm, Twominal Code first finds out which packages it consists of, without running any of them, and npm compares each with the checksum that its registry has published. Where there is no checksum, you are asked before anything is installed. The Agents page says so beforehand if it is known by then. That goes for some archives, and for every agent that is installed with uv, as Twominal Code cannot check what uv downloads. As with extensions, a checksum does not say that the publisher means well.

Every thread has its own process, so a crash ends only that thread, and **Restart** in the thread starts it again. Without a network, the places for agents say so: agents cannot reach their models then, unless one uses a model on your computer. Everything else goes on working. Threads stay readable after a restart, and go on when you write again if the agent can resume them. **Agents: Resume Session From Agent...** lists sessions the agent itself has kept for the folder.

The view is docked in the secondary side bar, opposite the primary one; the setting `twominal.agents.location` puts it in the primary side bar or the panel. Several threads can work at once, with different agents. The title of the one that is shown leads to the others. A thread that is not in view says when it is done, has failed or needs your permission: in the window, and through the system while you are in another program. A click on what the system shows leads to the thread. `twominal.agents.notifications` chooses `all`, `app` (only in the window) or `off`.

### Giving an agent context

- **`@`** in the message box offers the selection, the terminal's output, files, folders and symbols.
- **Drag** files and folders in from the Explorer or the tabs, and files, folders and pictures from outside the app. Pictures can be pasted, too.
- **Add Selection to Thread**, **Add File to Thread** and **Add Terminal Output to Thread** are in the context menus and the Command Palette.

A file with unsaved changes goes along as you see it, not as it is on disk. An agent that takes no pictures is not sent any, and Twominal Code tells you.

### Writing while an agent works

You can write to an agent that is busy:

- If the agent can take a message into its running turn, as Claude and Codex say they can, <kbd>Enter</kbd> does that. <kbd>Alt+Enter</kbd> (<kbd>⌥Enter</kbd>) lets the message wait for the next turn.
- For every other agent the message waits. What waits is listed above the box and goes out in that order, one for each turn. Until then you can change it (<kbd>Enter</kbd>), remove it (<kbd>Delete</kbd>) and move it (<kbd>Alt</kbd> and an arrow key).

If you stop a turn, or it fails, what waits stays there until you choose **Send Now** or write again. The list is not kept when you quit.

### Reviewing what an agent changed

An edit that was allowed is on disk at once. It stays marked until you have looked at it:

- **In the editor**, every change is shown as a diff, with **Accept** and **Reject**. The bar at the bottom does the same for the whole file.
- **Review Changes**, above the message box or in the Command Palette, lists every changed file, with the same buttons for a change, a file or everything.
- **Undo Turn**, at the end of each turn, takes back all that the turn changed, also what you accepted. **Redo Turn** brings it back. Lines that you changed since are left alone, and the files are named.

Accepting keeps a change as it is, rejecting puts the earlier text back. This works whether the agent writes through Twominal Code, with tools of its own or with a command, but:

- What a *command* changed is found only in a Git repository, with `git.enabled` on, and not in files that Git ignores.
- What another program changes while the agent works counts as the agent's.
- Binary files, and files over 1 MB, are listed but cannot be put back. The same goes for what a single command changed in more than 1000 files.
- The agent is not told what you rejected. It sees that when it reads the file again.
- Undoing the rejection of one change in the editor brings the text back as your own, so it is not offered for review again.

**Follow**, the target in the thread's header, takes the editor to wherever the agent reads or writes. Scrolling, clicking or typing in the editor leaves it, and the same button joins again.

### Threads with a worktree of their own

Before its first message, a thread can be given a **new worktree** instead of the working copy: a copy of the repository with a branch of its own, in `<repository>.worktrees/` beside it. Two agents then do not get in each other's way, or in yours. The worktree is the thread's whole workspace. Your working copy is outside it, so the agent has to ask to touch that, in every mode.

- It starts from the last commit. **Changes you have not committed are not in it**, and neither are files that Git ignores, such as `node_modules`.
- **Merge Worktree Back** commits what is open there. It then merges the branch, or stages its changes in your working copy without a commit. If there are conflicts, you resolve them or abort the merge.
- **Discard Worktree** removes the copy and its branch. Twominal Code first says what would be lost.
- `@` lists the files of your workspace, so files that are only in the worktree are not offered.

### Inline assist

<kbd>⌘I</kbd> (or <kbd>Ctrl+I</kbd>) opens a box at the selection, or at the function the cursor is in. Say what you want there. The answer is shown as a diff in the text. Ask for something else to refine it, **Accept** it or **Reject** it.

The box also has the choice of agent, which the setting `twominal.inlineAssist.agent` keeps. The agent gets the file as it is in the editor and may read in the workspace. What it tries to write is refused and shown as its proposal, so the file changes only when you accept, as one step to undo. An agent that does not ask first cannot be kept from writing; the box says so for such an agent, and names any file it changed. The conversation is in no list, and Twominal Code keeps nothing that was said, though the agent itself may. What the agent did is recorded: which files it read, what it was refused, and what it did without asking. **Agents: Open the Record of Inline Assist and Extensions' Requests** shows that.

### What an agent may do

The **permission mode** below the box is for one thread. New threads, and threads you open again after a restart, start in Ask.

| Mode | Edits in the workspace | Commands and other tools | Outside the workspace |
| --- | --- | --- | --- |
| Ask | asks | asks | asks |
| Accept Edits | allowed, except files that can run something or change what agents may do, such as those in `.git` and `.vscode` | asks | asks |
| Bypass (only in a folder you trust) | allowed | allowed | asks |

A request shows the operation, its target and, for an edit, the difference. **Allow Once** is for this one, **Allow … for This Turn** for the same kind of operation until the agent is done (outside the workspace: for the same file only), and **Reject** refuses. What was decided stays in the transcript.

**What is recorded.** The transcript has every tool call that the agent tells of, every decision, also those that the mode made, and every file, command and tool that the agent used through Twominal Code. These are written to the disk at once, so they are there after a crash, too. If they cannot be written, such as on a full disk, the thread says so, and Twominal Code tries again. Deleting a thread deletes its transcript.

**Know the limits.** An agent is an ordinary program that runs with your rights, not in a sandbox. Twominal Code decides about what the agent asks, and about the files and commands it reads, writes and runs through Twominal Code. It also keeps the agent in a mode in which it asks, if it has one. But:

- An agent that uses tools of its own without asking cannot be stopped. If it then reports that it changed a file, or reached outside the workspace, the transcript marks that with a warning. What it does not report is not in the transcript.
- Rules in an agent's own settings that allow something still count, such as `permissions.allow` in Claude Code's: yours, and those of a folder that you trust. The agent then does not ask. The same goes for commands that an agent takes to be harmless.
- **Google Antigravity edits files without asking if its own setting `toolPermission` is `always-proceed`**, also in Ask. Twominal Code cannot change that for its threads, and says so under the message box. To be asked, set it to `request-review` in Antigravity.
- Twominal Code finds the paths in a command's text as well as it can. A script can reach further than its command line shows.

### Your own agents, and tool servers

**Add Custom Agent...** adds any ACP agent by its command. It goes into your user settings:

```jsonc
"twominal.agents.servers": {
  "my-agent": {
    "name": "My Agent",
    "command": "my-agent",
    "args": ["--acp"],
    "env": { "MY_AGENT_HOME": "${env:HOME}/my-agent" },
    "askMode": "ask"                                // the id of its own mode that asks, if it has modes
  },
  "claude-acp": { "env": { "SOME_VARIABLE": "1" } } // adds to an agent from the registry
}
```

A workspace's settings cannot define agents, because they name programs to run.

Tool (MCP) servers come from `mcp.json` in your `User` folder and from a folder's `.vscode/mcp.json`, in VS Code's format, and are passed on to each agent. Twominal Code shows you the exact commands of a workspace's servers before it passes them on for the first time, and again when they change.

### What extensions add to agents

**Tools.** Agents in threads can use the tools that your extensions have for language models, such as one that runs tests, and their tool (MCP) servers. The permission mode of the thread decides about them as about everything else. If an agent uses such a tool without asking first, Twominal Code asks you. **Choose the Tools of Extensions...** says which ones agents are offered, and the setting `twominal.agents.extensionTools` turns all of them off, with the tool servers. An agent that started while no extension had a tool gets them when it starts again.

**Chat participants** answer in threads of their own. They are in the list when you begin a thread, below your agents. Their slash commands, the files you add with `@`, the queue and Stop work as with an agent. A participant is a part of an extension, so what it does itself is not asked about here. `@name` within the thread of an agent does not call one.

**Language models.** Extensions that ask for a language model get your installed agents, because Twominal Code has no access to models itself. The first time, it asks you whether the extension may. What the extension asks goes to the agent with your account there, and counts as your use. The agent may read files of the workspace for the answer. It is refused everything else, and what it did is recorded with the name of the extension, as for inline assist. **Manage Access to Agents as Language Models...** takes the permission back.

- An agent that cannot be made to ask before it acts is not offered to extensions. That goes for Google Antigravity, and for your own agents without an `askMode`.
- An answer takes longer than from a model itself, as an agent has to begin a session for it.
- The sizes that extensions are told are estimates: no agent says how long a text it takes.
- The models are not Copilot's, and do not claim to be. An extension that only looks for `copilot` finds none.

### Keys

| | macOS | Windows, Linux |
| --- | --- | --- |
| Show the Agents view | <kbd>⌃⌘I</kbd> | <kbd>Ctrl+Alt+I</kbd> |
| Show or hide the secondary side bar | <kbd>⌥⌘B</kbd> | <kbd>Ctrl+Alt+B</kbd> |
| Inline assist: open, accept | <kbd>⌘I</kbd>, <kbd>⌘Enter</kbd> | <kbd>Ctrl+I</kbd>, <kbd>Ctrl+Enter</kbd> |
| Accept, reject the change at the cursor | <kbd>⌘Y</kbd>, <kbd>⌘N</kbd> | <kbd>Ctrl+Y</kbd>, <kbd>Ctrl+N</kbd> |
| Accept, reject all changes in the file | <kbd>⇧⌘Y</kbd>, <kbd>⇧⌘N</kbd> | <kbd>Ctrl+Shift+Y</kbd>, <kbd>Ctrl+Shift+N</kbd> |
| Next, previous change | <kbd>⌥F5</kbd>, <kbd>⇧⌥F5</kbd> | <kbd>Alt+F5</kbd>, <kbd>Shift+Alt+F5</kbd> |

The keys for reviewing apply only where there is something to review; elsewhere <kbd>⌘N</kbd> is still New File. All commands are in the Command Palette under **Agents** and **Inline Assist**. These have no keys by default and are useful in `keybindings.json`:

```jsonc
{ "key": "ctrl+alt+y", "command": "twominal.agents.allowOnce", "when": "twominal.agents.permissionWaits" },
{ "key": "ctrl+alt+n", "command": "twominal.agents.reject", "when": "twominal.agents.permissionWaits" },
{ "key": "ctrl+alt+g", "command": "twominal.agents.focusPermission" },
{ "key": "ctrl+alt+e", "command": "twominal.agents.setMode", "args": "acceptEdits" } // or "ask", "bypass"
```

## The Harness

The Harness shows several threads of a project side by side, as *lanes*. Each has its own agent, status and transcript. There is one message box, and what you write goes to the active lane, which is marked and named above the box.

Open it with <kbd>⌃⇧⌘I</kbd> (<kbd>Ctrl+Shift+Alt+I</kbd>) or the button in the title of the Agents view. It is an editor tab and starts empty: add a lane for any installed agent, also several for the same one, or bring back the lanes you had last. Lanes are named after their agents, such as Claude-1 and Claude-2.

A lane **is** a thread. Both the Agents view and the Harness can show it, and what you do in one is seen in the other. Closing a lane only takes it out of the Harness: its agent goes on, and the thread stays in the Agents view. Only a lane in which nothing was said is deleted.

Each lane shows its status, the time and the tool calls of its turn, and how full the agent's context is, if the agent says so.

**Lanes work in the same files**, unless you give them [a worktree of their own](#threads-with-a-worktree-of-their-own) before their first message. The Harness warns you while more than one lane does. A permission request says so if another lane has changed the same file.

### Lanes that ask each other

An agent in the Harness has two tools: one lists the other lanes, the other sends a lane a message. Tell Claude-1 to ask GPT-1 something, and it can. The message arrives in GPT-1 marked as from Claude-1. Claude-1 ends its turn and waits, and what GPT-1 says last goes back by itself. **Stop Waiting** ends the wait; GPT-1 finishes all the same, but its answer is not passed on.

- Sending a message asks for your permission like any other tool, except in Bypass. The request shows the message.
- A turn that comes from another lane has the **stricter** mode of the two. A lane in Ask cannot get something done through one in Bypass.
- A lane cannot send to one that waits for its answer, directly or through others.
- One prompt of yours can lead to 20 messages between lanes at most.

The tools are a tool (MCP) server that Twominal Code gives to each agent it starts. The agent runs it as `twominal-code --lane-tools`, which passes messages on to the open app, on this computer only.

### Reviews and handoffs

**Let Another Lane Review the Changes...** sends what a lane has changed since the last commit to another lane, or to a new one of any agent. What it finds comes back to the lane that made the changes. That lane checks each finding and tells you what it thinks of it. Both are told to change nothing, and have to ask you if they want to all the same, whatever their mode.

- It needs a Git repository. In the working copy, only files that the lane itself changed are sent; in a worktree, everything that is not committed.
- At most 60,000 characters of changes are sent. Files beyond that, and those that are not text, are only named.

**Save Handoff**, in the menu of a lane or a thread, asks the agent to sum up where its work stands. **Resume From a Handoff...** puts that text into the message box of any lane, also of another agent, for you to send. Use it to go on with another agent, or with a fresh context. A handoff is a Markdown file that you can change. It tells the agent when it was written, as things may have changed since.

### Keys in the Harness

They apply while the Harness has the focus, and can be changed like all others.

| | macOS | Windows, Linux |
| --- | --- | --- |
| Open the Harness (from anywhere) | <kbd>⌃⇧⌘I</kbd> | <kbd>Ctrl+Shift+Alt+I</kbd> |
| Previous, next lane | <kbd>⌥⌘←</kbd>, <kbd>⌥⌘→</kbd> | <kbd>Alt+←</kbd>, <kbd>Alt+→</kbd> |
| Lane 1 to 9 | <kbd>⌃1</kbd> to <kbd>⌃9</kbd> | <kbd>Alt+1</kbd> to <kbd>Alt+9</kbd> |
| Next lane that waits for you | <kbd>⌥⌘↓</kbd> | <kbd>Alt+↓</kbd> |
| Add, close a lane | <kbd>⌘N</kbd>, <kbd>⌥⌘W</kbd> | <kbd>Ctrl+N</kbd>, <kbd>Ctrl+Alt+W</kbd> |
| Stop the turn or the wait | <kbd>⌃Esc</kbd> | <kbd>Alt+Backspace</kbd>, on Linux <kbd>Ctrl+Esc</kbd> |
| Allow once, for this turn | <kbd>⌘Enter</kbd>, <kbd>⇧⌘Enter</kbd> | <kbd>Ctrl+Enter</kbd>, <kbd>Ctrl+Shift+Enter</kbd> |
| Reject | <kbd>⌥⌘Enter</kbd> | <kbd>Ctrl+Alt+Enter</kbd> |
| Scroll the transcript while writing | <kbd>PageUp</kbd>, <kbd>PageDown</kbd> | the same |
| To the transcript, back to the box | <kbd>⌘↑</kbd> (with the cursor at the start), <kbd>⌘↓</kbd> | <kbd>Ctrl+↑</kbd>, <kbd>Ctrl+↓</kbd> |
| Permission mode, model and effort | <kbd>⌘.</kbd>, <kbd>⌥⌘.</kbd> | <kbd>Ctrl+.</kbd>, <kbd>Ctrl+Alt+.</kbd> |

## Without a mouse

You can reach all parts of the window, and everything in them, with the keyboard.

Every action is a command. You find it in the Command Palette (**⇧⌘P**), and can give it a key in the Keyboard Shortcuts editor (**⌘K ⌘S**). Commands about a row, such as **Debug: Copy Value**, are in the palette while that row has the focus.

The default keys are VS Code's:

| Keys | What they do |
| --- | --- |
| **F6**, **⇧F6** | Go to the next part of the window, or to the one before: editor, panel, side bars, status bar, activity bar |
| **⌃Q** | Pick a view, a terminal or an output channel. Hold Control and press Q again for the next one |
| **⇧F10** or the Menu key | Open the context menu of what has the focus |
| **⌘K ⌘I** | Show what a hover says about it, and go there. Escape goes back |
| **⌥↑**, **⌥↓** in a list | Move the focus and keep the selection. **⇧⌘↩** adds the row to it |
| **⇧⌘O** in a terminal | Choose a link in its output, and open it |
| **⌥F5**, **⇧⌥F5** | Go to the next change of a file, or to the one before |
| **⌘K ⇧⌘N** | Go to the notifications. **⌘⌫** clears one, Escape closes the list |

On Windows and Linux, **Alt** with the underlined letter of a menu opens it, as **Alt+F** does with **File**. A terminal, an editor or a command that uses the same keys has them first.

Tab stops once in a list and once in a row of tabs; the arrow keys go on from there. If what has the focus goes away, such as a button that did its work or a side bar that you hide, the focus goes to what is nearby, or to the editor.

Some commands have no key until you give them one. **Agents: Go to Next Entry of the Thread** and **Go to Previous Entry of the Thread** go through what an agent did. **Test: Show the Menu of the Test at Cursor** is what a click beside the test opens.

Dividers move with **Increase Current View Size** and **Decrease Current View Size**, and with commands of the same kind for the width and the height. They act on what has the focus, and have no keys until you give them some.

## With a screen reader

The app notices that a screen reader runs. The editor and the terminal then keep their text ready for it, which costs them some speed. If it does not notice yours, set `editor.accessibilitySupport` to `on`, or use **Toggle Screen Reader Accessibility Mode**. `off` stops it from asking.

- **What happens elsewhere is announced**: how much a search has found, the keys of a shortcut that you have begun, where and why a program stopped in the debugger, how tests ended, and what went into a commit. Agents are announced when they have finished and when they ask for something, with the command and the files it is about. What streams in is not read out.
- **What is only drawn can be read as text.** **Open Accessible View** (**⌥F2**, on Linux **⇧⌥F2**) opens the output of a terminal, or what an agent proposes in a file, in an editor of its own.
- **⌃⇧M** (on Windows and Linux **Ctrl+M**) lets Tab leave the editor, and again lets it indent. **F6** leaves the editor at any time.

No state is shown by its colour alone. The setting `scm.diffDecorationsGutterPattern` says which of the bars beside changed lines are hatched.

## Zoom and font sizes

**Zoom In** (**⌘=**), **Zoom Out** (**⌘-**) and **Reset Zoom** make everything larger or smaller, in all windows. This is the setting `window.zoomLevel`, from -8 to 8. When there is little room, the side bars and the panel get narrower before the editor does.

Parts also have a size of their own:

| Setting | What it is for | Default |
| --- | --- | --- |
| `editor.fontSize` | The editor. **Increase Editor Font Size** and **Decrease Editor Font Size** change it until you close the window | `12` on macOS, `14` elsewhere |
| `terminal.integrated.fontSize` | The terminal. **Terminal: Increase Font Size**, **Decrease Font Size** and **Reset Font Size** change it | `12` on macOS, `14` elsewhere |
| `chat.fontSize`, `chat.editor.fontSize` | What agents write, and the code and commands in it | `13`, `12` |
| `debug.console.fontSize` | The Debug Console | `13` |
| `scm.inputFontSize` | The box for the commit message | `13` |
| `notebook.markup.fontSize`, `notebook.output.fontSize` | Notebooks | the editor's |

## Vim mode

Vim mode is on from the start. To edit without it, untick it on the Welcome tab of the first launch. **Toggle Vim Mode** in the Command Palette turns it on and off later, at once and in every window. No extension is needed. If you enable a Vim extension one day, the built-in mode steps aside and says so.

The status bar shows the mode, the keys of a command that has only begun, and the register a macro is recorded to. The cursor shows the mode as well: a block in Normal and Visual mode, half a block while an operator waits for its motion, an underline in Replace mode, and your usual caret in Insert mode.

Besides Vim's own keys there are these. They follow Neovim's defaults where it has them:

| Keys | What they do |
| --- | --- |
| `gd`, `gD`, `gri`, `grt`, `grr` | Go to the definition, declaration, implementation or type definition; list the references |
| `K` or `gh`, `grn`, `gra` | Hover, rename, code actions |
| `gO` | Go to a symbol in the file |
| `]d` `[d`, `]c` `[c` | Next and previous problem; next and previous change against Git, or between the sides of a diff |
| `gt` `gT`, `<C-w>` and `s` `v` `h` `j` `k` `l` `w` `c` `o`… | Tabs; split, move between and close editor groups |
| `<C-o>` `<C-i>` | Back and forward through your jumps, across files |
| `=` | The language's formatter if it has one, or else indentation |
| `gc` | Comment, with a motion, or `gcc` for the line |
| `ys`, `cs`, `ds`, and `S` in Visual mode | Put quotes, brackets or a tag around text, change them, or take them away, as in vim-surround |
| `<C-n>` `<C-p>`, `<C-y>` `<C-e>` in Insert mode | Complete; accept or close the suggestions |

The command line has `:w` `:wa` `:q` `:qa` `:wq` `:x` `:e` `:sp` `:vs` `:new` `:bn` `:bp` `:bd` `:tabe` `:on`, `:s` and `:g` with ranges and flags, `:noh`, `:reg`, `:marks`, `:sort` and line numbers. `:q` closes a tab, and the group with its last one. With unsaved changes it refuses; `:q!` drops them. `:qa` closes every tab in the window. Searches use JavaScript's regular expressions; `:set nopcre` changes to Vim's.

In the explorer, search results, source control, problems and other lists, `j` `k` `h` `l` `gg` `G` `o`, `<C-d>` and `<C-u>` move and open. In the explorer, `/` and the start of a name jumps to it. In palettes, where letters are text, use `<C-j>` and `<C-k>`, or `<C-n>` and `<C-p>`.

| Setting | What it does | Default |
| --- | --- | --- |
| `twominal.vim.enabled` | Vim mode is on | `true` |
| `twominal.vim.useSystemClipboard` | Yank to and put from the system clipboard when no register is named. `"+` and `"*` are the clipboard either way | `false` |
| `twominal.vim.leader` | The key that `<leader>` stands for | `\` |
| `twominal.vim.keymap` | Your mappings, for each mode | `{}` |
| `twominal.vim.timeout` | How long to wait for the rest of a mapping, in milliseconds | `1000` |
| `twominal.vim.handleKeys` | Which Ctrl keys Vim takes | `{}` |

```jsonc
"twominal.vim.leader": "<Space>",
"twominal.vim.keymap": {
  "normal": {
    "<leader>w": ":w<CR>",                                    // keys to press instead
    "<leader>f": { "command": "workbench.action.quickOpen" }, // a command, or a list of them
    "K": null                                                 // takes a default mapping away
  },
  "insert": { "jk": "<Esc>" }
},
"twominal.vim.handleKeys": { "<C-f>": false }                 // leaves Ctrl+F to the editor
```

The modes are `normal`, `visual`, `operatorPending` and `insert`. These settings count only in your user settings, not in a workspace's. For `keybindings.json` there are the context keys `vim.active` and `vim.mode`.

Good to know:

- On macOS, a key held down repeats while Vim mode is on, so that `j` held down keeps moving. The menu of accented letters comes back when you turn Vim mode off.
- A file opened at a selection, such as a search result, puts the cursor at its start in Normal mode, instead of selecting it.
- <kbd>⌘</kbd> shortcuts work as always. On Windows and Linux, <kbd>Ctrl+N</kbd> and <kbd>Ctrl+P</kbd> stay New File and Quick Open in Normal mode, unless `handleKeys` gives them to Vim.
- A macro does not record keys that are mapped to commands, such as `gd`.
- `.vimrc` files are not read.

## Terminal

**View › Terminal** shows the panel with your login shell. **Create New Terminal in Editor Area** opens one in a tab instead, and **Move Terminal into Editor Area** and **Move Terminal into Panel** take a terminal from one place to the other while its program runs.

A shell tells the app which commands it runs, in which folder, and how they end (shell integration). That works in bash, zsh, fish and PowerShell, if they start without special arguments. For this the app has the shell run a script of its own after your files; it changes none of them. The scripts are in `shell/` in the app's data folder. `"terminal.integrated.shellIntegration.enabled": false` turns it off.

## Fonts and ligatures

Code is shown in Cascadia Code, which comes with the app. Any installed font works too, and its ligatures appear if it has them. A ligature only changes how characters are drawn: each one keeps its column, and the cursor and selection still go through it character by character.

| Setting | What it does | Default |
| --- | --- | --- |
| `editor.fontFamily` | The font for the editor, diffs, Output and other code | Cascadia Code, then the system's monospaced fonts |
| `terminal.integrated.fontFamily` | The font for the terminal | the editor's |
| `editor.fontLigatures` | Ligatures everywhere but the terminal. VS Code's text form (`"'calt' on, 'ss01' on"`) works as well | `true` |
| `terminal.integrated.fontLigatures.enabled` | Ligatures in the terminal | `true` |
| `twominal.font.features` | Features of each font, such as stylistic sets | none |

**Preferences: Editor Font** and **Preferences: Terminal Font** in the Command Palette list the installed fonts, those for code first. Each one is shown in your own files while you go through the list.

**Preferences: Font Features** in the Command Palette lists the features the font you use has, and turns them on and off. It saves them by font, so each font keeps its own:

```json
"twominal.font.features": {
    "Cascadia Code": { "zero": true, "ss01": true },
    "Fira Code": { "ss02": true }
}
```

The names are OpenType feature tags: `zero` is the slashed zero, `ss01` to `ss20` are stylistic sets and `cv01` to `cv99` are character variants. A font's own page says what each of its sets changes.

In the terminal, a long run such as a line of dashes is drawn as plain characters when joining it would move it off the grid. The terminal does not join letters, which a few fonts do (Monaspace's "texture healing").

## Motion

The side bar, the panel, tabs, splits, palettes, notifications and the switch between dark and light are animated, each for less than 200 ms. Nothing waits for an animation: you can type or click straight away, and a change made halfway turns it around.

**Preferences: Motion** in the Command Palette chooses how much moves:

| Level | What it does |
| --- | --- |
| System | Reduced if the operating system asks for reduced motion, otherwise Full. This is the default |
| Full | Everything moves |
| Reduced | Parts fade instead of moving. Spinners and progress bars stand still |
| Off | Nothing is animated, and the caret does not blink |

| Setting | What it does | Default |
| --- | --- | --- |
| `twominal.motion.level` | The level: `system`, `full`, `reduced` or `off` | `system` |
| `editor.cursorSmoothCaretAnimation` | The editor's caret glides to its new place: `off`, `explicit` (only when you move it yourself) or `on` | `off` |
| `editor.smoothScrolling` | The editor scrolls smoothly | `false` |
| `terminal.integrated.smoothScrolling` | The terminal scrolls smoothly | `false` |

The three smooth settings need the Full level. If you imported VS Code's `workbench.reduceMotion`, System goes by it when it is `on` or `off`.

Carets stop blinking after 10 seconds without input, and start again with the next key or movement of the mouse. A terminal program that asks for a blinking cursor itself keeps it.

## Starting

While Twominal Code starts, its window shows the logo, the version and what it is doing, such as restoring the session. The splash screen is there only when the app starts: not in further windows, and in one window if several are reopened. `"twominal.splash.enabled": false` turns it off.

If the start fails, or takes longer than 15 seconds, the window says at which stage and offers two things, with or without the splash screen:

- **Open Logs** shows the log file in the file manager.
- **Restart in Safe Mode** starts the app again with every extension disabled and the same windows. Other windows save their unsaved changes first, as when you quit.

You can also start in safe mode yourself, while the app is not running, by giving the app (not `twc`) the option `--disable-extensions`. On macOS:

```sh
open -a "Twominal Code" --args --disable-extensions
```

The Extensions view still lists your extensions in safe mode, so you can disable or remove one that causes trouble.

## Unsaved changes

What you have not saved is kept in a backup: a second after you stop typing, and at least every five seconds while you go on. So after a crash, at most the last five seconds or so are missing. After a power loss it can be a little more, as a disk decides itself when it has written what it was given; but what is there is whole. A file is also backed up before it is saved, so it is whole in one place if the computer stops in between.

The next start opens every window that has unsaved changes, whatever `window.restoreWindows` says and whichever folder you start with. If a window's folder is gone, its changes come back in an empty window. If a file was changed on the disk in the meantime, saving asks before it overwrites that. If a backup cannot be written, such as on a full disk, Twominal Code warns you, and asks about unsaved files when you quit.

If the page of a window crashes, the window loads it again with your unsaved changes. Its terminals end. After three crashes within five minutes you are asked first.

## Where Twominal Code keeps its files

Your own files, in the config folder:

| | Folder |
| --- | --- |
| macOS | `~/Library/Application Support/com.twominal.code/User` |
| Linux | `~/.config/com.twominal.code/User` |
| Windows | `%APPDATA%\com.twominal.code\User` |

It holds `settings.json`, `keybindings.json`, `mcp.json` (tool servers for agents) and `snippets/`, as VS Code's `User` folder does.

The app's own state, in the data folder (on macOS the same folder as above, on Linux `~/.local/share/com.twominal.code`, on Windows `%APPDATA%\com.twominal.code`):

- `state.json`: recently opened folders and files, the windows to reopen, and whether the first-run setup was done. Under `workbench` it has the commands that you last ran from the palette (`recentCommands`) and when Twominal Code last looked for updates of extensions, with what it found (`extensionUpdates`)
- `workspaceStorage/<id>/state.json`: each workspace's layout, open editors and other state
- `workspaceStorage/<id>/agents/`: the workspace's agent threads, for each a `.json` file with its title and a `.jsonl` file with its transcript. `actions-without-thread.jsonl` has what agents did for inline assist and for extensions, one action per line. Handoffs are in `handoffs/`, each a `.md` file
- `agents/`: the agents you installed, and the last copy of the registry
- `extensions/`: the extensions you installed, each in a folder of its own, and `installed.json`, which lists them. A folder that is no longer used goes when the windows that loaded it are closed
- `extension-state/<id>.json` and `extension-storage/<id>/`: what an extension keeps for every workspace. The same two in `workspaceStorage/<id>/` are what it keeps for that workspace. They stay when you remove the extension
- `secrets.json`: what extensions keep secret, such as sign-in tokens. It is encrypted, and the key is in the system's keychain (Keychain on macOS, Credential Manager on Windows, the Secret Service on Linux). Without the keychain, extensions cannot keep secrets
- `machine-id`: a random number that extensions can ask for. It says nothing about you or your computer
- `accounts.json`: which extensions may use which of your accounts
- `trust.json`: the folders you trust
- `shell/`: the scripts with which the terminal knows where a command begins and ends. They are written again when they differ from those of the app
- `webview-ports.json`: the port on this computer (127.0.0.1) at which the pages of each extension are, so that their addresses stay the same
- `backups/<id>/`: unsaved changes (hot exit), kept until you save or revert
- `Workspaces/<id>/workspace.code-workspace`: workspaces made by adding a folder to a window, before you save them anywhere

While an agent works in a Git repository, the cache folder (on macOS `~/Library/Caches/com.twominal.code`, on Linux `~/.cache/com.twominal.code`, on Windows `%LOCALAPPDATA%\com.twominal.code`) has `git-snapshots/`: how the files were before and after its commands. Your repository's `.git` is not used for that. Worktrees that you give to threads are beside the repository, in `<repository>.worktrees/`.

Logs are in `~/Library/Logs/com.twominal.code` on macOS, and in a `logs` folder in the local data folder on Linux and Windows. `extensions/` in there has the logs that extensions write. **Output › Main** in the app shows the current log.

Deleting these folders resets the app. Apart from your files and those worktrees, nothing else on the computer is changed, and VS Code's own folders are only read. Agents keep files of their own, such as their sign-in and sessions, where their vendors decide.

Twominal Code itself sends none of your code or prompts anywhere. Only the agents and extensions that you installed may do that, and Git when you push.

It contacts the agent registry only when you open the Agents page, at most once a day unless you choose **Refresh**. Installing an agent downloads it from the address in the registry, from npm or with uv. What an agent sends to its vendor is up to the agent.

It contacts the extension registry when you search, open an extension's page or install one, for the names of the extensions a workspace recommends while the Extensions view is open, and once a day for updates if you have extensions from it. The registry learns which extensions you ask about, and nothing else about you or your files.

## Develop

Requires Rust, Node.js 22 or later with npm, and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

```sh
npm install
npm run tauri dev       # the app, reloading as the code changes
```

Both this and the build first run `npm run resources`, which puts together what comes with the app: VS Code's built-in extensions, from GitHub with Git, what their programs need, from npm, and Node.js, from nodejs.org. Each is fetched once, and again when its script in `scripts/` changes. It also builds the program that runs extensions. After changing that (`src/extension-host/node/`), run `npm run build:host` and restart the app.

Checks, as for every commit:

```sh
npm run check           # TypeScript
npm test                # front-end unit tests (vitest)
```

From `src-tauri/`:

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

`npm run compat` tries the 100 extensions that are downloaded most from Open VSX (SRS EXT-13), and writes the result into [docs/compatibility.md](docs/compatibility.md): each is started in a window without a screen, and its languages and views are used. It needs Docker, because these are the programs of many publishers: each runs in a container with no network, an empty home folder and none of your files. `npm run compat -- <id>` tries only those you name, and shows the log. `scripts/compat/extensions.json` has the list with its versions, and `npm run compat -- --list` makes it anew.

GitHub runs these checks with every change, on macOS, Windows and Linux (`.github/workflows/check.yml`). It also builds the installers, which you find with each run, and tries the installed app with the programs below, except for `npm run perf` and the agents that need an account.

`npm run perf` measures the app against the targets of SRS 5.1, and says which are met: how long it takes to start, typing, scrolling, animations, four agents at work, a text of 50 MB, and what it uses at rest. It builds the app as it is released, but under another name and with folders of its own, so your settings and the app you use stay as they are. This takes some 15 minutes, in which the window has to stay in front and the computer should be left alone. `npm run perf -- typing` runs only what you name, and `npm run perf -- --times 3 --docs` writes the result into [docs/performance.md](docs/performance.md), into the part of your system.

`npm run crash` ends the same build of the app, or parts of it, while it works, and looks at what is left (SRS 5.2): unsaved text, files that are being saved, the extension host, agents and the page of a window. It also starts the app without a network, except on Windows; your computer stays online. First of all, `day` does what somebody does in a day. All of it takes a few minutes. `npm run crash -- typing` runs only what you name.

`npm run access` opens each view in the same build of the app, and checks what the keyboard and screen readers need (SRS 5.4): names, roles and contrast, with axe-core; whether Tab and the arrow keys lead everywhere and the focus shows; whether all is in sight at high zoom; and whether every text can be translated. It needs the screen for a few minutes. `npm run access -- keys` runs only the checks you name, and `--view=Search` only looks at one view.

`npm run features` uses the same build as somebody does who tries it out: the parts of the window, the editor, files, terminals, Git, settings and keys, light and dark, fonts and ligatures, and motion. It looks at what is drawn, and at your disk. It needs the screen for a few minutes, too. `npm run features -- git` runs only what you name.

`npm run agents` has Claude, Gemini, GPT and Grok each make one small change in a folder made for it, and two of them send each other a message (SRS §7). **It uses your accounts:** it installs the agents, and you sign in to each when it asks for that. Each has a folder of its own for that, which is deleted at the end. Only Antigravity, which is used for Gemini, takes the sign-in that you have already. `npm run agents -- claude grok` runs only those you name, and `npm run agents -- scripted` does the same with two agents that need no account.

`npm run accept` says what is still open for version 1.0, and `npm run accept -- WB-5` which tests there are for a requirement.

[docs/architecture.md](docs/architecture.md) shows on one page how the code is laid out, and links to what there is to know about each part.

### Translate the interface

The app is in English so far. A language is one file, with the English texts as its keys:

```sh
npm run l10n -- de      # makes src/locales/de.json, or brings it up to date
npm run l10n            # says how far each language is
```

Write the translations into the file, and start the app again with `npm run tauri dev`. A text with nothing beside it stays English.

- `{0}`, `{1}` stand for values, such as a name. They may change places.
- A text with a number in it has one form for each that the language tells apart, such as `one`, `few` and `other`.
- A few keys end with a slash and a context, such as `Read {0}/request`, where an English word has two meanings. The context is not part of the translation.
- `›` stands between a category of settings and the one in it. Translate the first one the same everywhere, or it is there twice.

The app takes the first language of the system that it has. `twominal.language` picks one; the setting appears once there is a choice. Set it to `pseudo` to see every text marked and longer than in English. What is not marked cannot be translated: names, code, what extensions and agents write, and messages from the system and from Git. The names of settings follow from their keys and stay English, too. Languages written from right to left are not supported.

In the code, every text that people read is in `t("...")`, and `npm test` says if one is not. See [docs/workbench.md](docs/workbench.md#texts-and-languages).

## Build

```sh
npm run tauri build
```

This builds the installers for the system it runs on, in `src-tauri/target/release/bundle`:

| System | Installers | The app was tried on |
| --- | --- | --- |
| macOS | `.dmg` | macOS 26 and 27, Apple silicon |
| Windows | `.exe`, for the user who runs it, without administrator rights | Windows Server 2025, x64 |
| Linux | `.deb`, `.rpm` and `.AppImage` | Ubuntu 24.04, x64 and ARM. The `.rpm` was started on Fedora 45 |

A Linux package needs at least the glibc of the system it was built on. Those from GitHub need glibc 2.39 and WebKitGTK 4.1, as Ubuntu 24.04 has them. The installers are not signed yet, so macOS and Windows warn about them.

A tag such as `v1.0.0` makes a draft of a release on GitHub. [docs/acceptance.md](docs/acceptance.md#how-to-release) says what has to be done before.

The app's icons are generated from [`branding/app-icon.svg`](branding/app-icon.svg). See the [brand guide](branding/README.md).

## License

Twominal Code is open source, under the [MIT License](LICENSE). What you send to this repository is under it too.

The license is for the code. It does not cover the name **Twominal Code** or its `»_` mark, in `branding/`, `src/assets/logo.svg` and `src-tauri/icons/`. If you give others a version that you changed, give it a name and an icon of its own. Saying that it is based on Twominal Code is fine. The [brand guide](branding/README.md#using-the-name-and-the-mark) says more.

## Third-party software

Twominal Code includes open-source software, such as the Monaco editor and xterm.js. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The installed app has that file and `LICENSE` beside its `resources` folder.

## Trademarks

Visual Studio Code is a trademark of Microsoft Corporation. Twominal Code is not affiliated with or endorsed by Microsoft.
