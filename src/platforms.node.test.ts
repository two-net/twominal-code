// The app is the same on macOS, Windows and Linux (SRS §5.6, PORT-2). What
// has to differ is here, with the reason. Whoever asks for the system in
// another place has to come by and say why.

import { describe, expect, it } from "vitest";
import { harnessKeys } from "./workbench/agents/harness/harnessKeys";
import type { DefaultKeybinding } from "./workbench/keybindings/defaults";
import defaultKeybindings from "./workbench/keybindings/defaultKeybindings.json";
import { native, program, textOf, using } from "./sources.node";

const CTRL = "Ctrl is what ⌘ is on macOS";
const PATHS = "drive letters, and \\ between folders";
const RUNNING = "shells, .cmd files and the end of programs on Windows";
const CASE = "names that differ only in case are two files on Linux";
const WORDS = "what the system calls its own things";

const WINDOW: Record<string, string> = {
  "base/os.ts": "the answer",
  "editor-core/textFile.ts": "line ends of new files",
  "editor-core/vim/keys.ts": CTRL,
  "extension-host/node/api/debug.ts": "named pipes on Windows",
  "extension-host/node/api/fileSystem.ts": "how links to folders are made",
  "extension-host/node/api/terminals.ts": RUNNING,
  "extension-host/node/debugAdapter.ts": RUNNING,
  "extension-host/node/replace.ts": "files that somebody has open cannot be replaced on Windows",
  "perf/features.ts": `${CTRL}, and ${RUNNING}`,
  "perf/measure.ts": RUNNING,
  "workbench/agents/Composer.tsx": CTRL,
  "workbench/agents/QueueView.tsx": CTRL,
  "workbench/agents/agentsService.ts": RUNNING,
  "workbench/agents/extensionAi.ts": RUNNING,
  "workbench/agents/follow.ts": CTRL,
  "workbench/clipboard.ts": "only Linux has a second clipboard for what is selected, and macOS one for the search",
  "workbench/context.ts": "isMac, isWindows and isLinux, which extensions ask for",
  "workbench/debug/adapters.ts": "where the system's debuggers come from",
  "workbench/debug/debugEditor.ts": CTRL,
  "workbench/debug/debugService.ts": "a launch configuration has parts for each system",
  "workbench/editor/editorSettings.ts": "defaults: fonts and their size",
  "workbench/explorer/ExplorerView.tsx": CTRL,
  "workbench/explorer/explorerModel.ts": `${CASE}, and Windows has names that it does not take`,
  "workbench/extensions/host/edits.ts": CASE,
  "workbench/extensions/host/messages.ts": "the dialogs of macOS take no filter for all files",
  "workbench/keybindings/contributed.ts": "extensions name keys for each system",
  "workbench/keybindings/defaults.ts": "VS Code has keys for each system",
  "workbench/keybindings/userKeybindings.ts": CTRL,
  "workbench/layout/Workbench.tsx": "a class for the style sheet",
  "workbench/layout/layout.ts": "the title bar is in the page on macOS, and the system's own elsewhere, with the menu bar beneath it",
  "workbench/quickinput/QuickInputWidget.tsx": CTRL,
  "workbench/scm/ScmView.tsx": CTRL,
  "workbench/scm/SourceView.tsx": CTRL,
  "workbench/scm/scmContribution.tsx": WORDS,
  "workbench/session/session.ts": "only macOS goes on without a window",
  "workbench/tasks/taskService.ts": `a task has parts for each system; ${PATHS}`,
  "workbench/terminal/environment.ts": "the login shells of macOS put their own folders first in PATH",
  "workbench/terminal/terminalContribution.ts": "defaults: the font, and what a right click does",
  "workbench/terminal/terminalInstance.ts": CTRL,
  "workbench/terminal/terminalService.ts": "settings for the shells of each system",
  "workbench/testing/testEditor.ts": CTRL,
  "workbench/ui/Tree.tsx": CTRL,
  "workbench/ui/listCommands.ts": CTRL,
  "workbench/ui/menuKeys.ts": "WebView2 gives no key to the menu bar",
  "workbench/ui/systemDrop.ts": "how the app finds out where dropped files are",
  "workbench/ui/systemWords.ts": WORDS,
  "workbench/video/videoPlayer.ts": "the web view of Linux does not tell when a picture of a video begins",
  "workbench/vim/controller.ts": CTRL,
  "workbench/vim/vimContribution.ts": CTRL,
  "workbench/window/windowContribution.ts": `one dialog for files and folders is there on macOS only; ${CTRL}`,
};

const NATIVE: Record<string, string> = {
  "appearance.rs": "Linux draws the menu bar in the window, and its theme may have no letters for a dark one",
  "bin/twc.rs": "how the app is found and started",
  "launch.rs": "how the app starts itself again",
  "lib.rs": "macOS goes on without a window, and says by an event what to open",
  "menu.rs": "macOS has a menu for the app; Linux gives keys to the menu first, and has no menu commands for text",
  "pages.rs": "how a web view says that its page ended",
  "platform/accessibility.rs": "how the system says that a screen reader is on",
  "platform/agent_process.rs": RUNNING,
  "platform/agents/install.rs": "programs have another name on Windows",
  "platform/agents/registry.rs": "programs are built for each system",
  "platform/archive.rs": "who may run a file is kept on Unix",
  "platform/child.rs": RUNNING,
  "platform/dap.rs": RUNNING,
  "platform/dialog.rs": "one dialog for files and folders is there on macOS only",
  "platform/env.rs": RUNNING,
  "platform/extension_host.rs": "programs have another name on Windows",
  "platform/extensions/registry.rs": "programs are built for each system",
  "platform/fs.rs": "files that somebody has open cannot be replaced on Windows; hidden files; links",
  "platform/git.rs": RUNNING,
  "platform/git_snapshot.rs": "what stands between the paths of a list",
  "platform/git_worktree.rs": "files that somebody has open cannot be deleted on Windows",
  "platform/globs.rs": PATHS,
  "platform/key_repeat.rs": "macOS shows accents instead of repeating a key",
  "platform/pasteboard.rs": "files on the clipboard, and dropped files",
  "platform/paths.rs": PATHS,
  "platform/update.rs": "each system has its own installer, and its own file in a release",
  "platform/vscode_import.rs": "where VS Code keeps its settings",
  "platform/webview_server.rs": "how a port is taken again",
  "shell_command/mod.rs": "how a command gets on the PATH",
  "terminal.rs": RUNNING,
  "terminal/shell.rs": RUNNING,
  "workspace_windows.rs": "what a window needs from its web view; macOS has the title bar in the page; Windows puts a new one where its end may be out of sight, and takes the menu bar from its height",
};

const ASKS = /\bisMac\(\)|\bisWindows\(\)|\bos\(\)|process\.platform/;
const ASKS_NATIVE = /\bcfg!?\((?:not\(|any\(|all\()*(?:windows|unix|target_os)|consts::OS/;

/** The lines that count, each with where it is. */
const lines = (what: RegExp, files = program): string[] =>
  files.flatMap(({ name, text }) =>
    text
      .split("\n")
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && what.test(line))
      .map((line) => `${name}: ${line.trim()}`),
  );

describe("the same on macOS, Windows and Linux (PORT-2)", () => {
  it("asks for the system only where it has to", () => {
    expect(using(program, ASKS)).toEqual(Object.keys(WINDOW).sort());
    expect(using(native, ASKS_NATIVE)).toEqual(Object.keys(NATIVE).sort());
  });

  it("asks in one way", () => {
    // The names that web views give themselves are for base/os.ts, and for "About".
    expect(using(program, /navigator\.(?:platform|userAgent|userAgentData)/)).toEqual(["base/os.ts", "workbench/window/windowContribution.ts"]);
  });

  it("has the same settings, which differ only in their defaults and texts", () => {
    const questions = lines(/\bkey: "[\w.]+".*(?:isMac|isWindows|os)\(\)/);
    // That it finds any: the font family, and the text of zooming with the wheel.
    expect(questions.length).toBeGreaterThan(1);
    expect(questions.filter((line) => !/^[^{]*\{ key: "[\w.]+", type: "\w+", (?:default: [^{}]*(?:isMac|isWindows|os)\(\)|default: \w+, description: isMac\(\) \?)/.test(line) && !/default: `/.test(line))).toEqual([]);
    expect(lines(/(?:isMac|isWindows|os)\(\).*registerSettings|\.\.\.\(!?(?:isMac|isWindows)\(\)/)).toEqual([]);
  });

  it("has the same commands, each with a key on all of them", () => {
    expect(lines(/if \(!?(?:isMac|isWindows)\(\)\) registerCommand/)).toEqual([]);
    const systems = ["mac", "win", "linux"] as const;
    const keys = new Map<string, Set<string>>();
    for (const { command, key } of [...(defaultKeybindings as DefaultKeybinding[]), ...harnessKeys]) {
      const found = keys.get(command) ?? new Set();
      keys.set(command, found);
      for (const system of systems) if (typeof key === "string" || key[system]) found.add(system);
    }
    const missing = [...keys].flatMap(([command, found]) => (found.size < systems.length ? [`${command}: ${systems.filter((system) => found.has(system)).join(", ")}`] : []));
    // So it is in VS Code. The command palette has them all.
    expect(missing.sort()).toEqual([
      "saveAll: mac, win",
      "workbench.action.closeOtherEditors: mac",
      "workbench.action.files.openFolder: win, linux",
      "workbench.action.quickOpenView: mac, win",
      "workbench.action.quit: mac, linux",
      "workbench.action.terminal.clear: mac",
      "workbench.action.terminal.resizePaneLeft: mac, linux",
      "workbench.action.terminal.resizePaneRight: mac, linux",
      "workbench.action.terminal.selectAll: mac",
    ]);
  });

  it("puts no path together by hand", () => {
    const made = lines(/\$\{[^}]*(?:[dD]ir|[fF]older|[rR]oot|[pP]ath|cwd|[hH]ome)\b[^}]*\}\/|(?:[dD]ir|[fF]older|[rR]oot|[pP]ath|cwd|[hH]ome)(?:\(\))?!? \+ "\//);
    expect([...new Set(made.map((line) => line.split(": ")[0]))].sort()).toEqual([
      // Shown to the user, with "/" everywhere.
      "agent-host/session.ts",
      // A path with nothing but "/", of a URI.
      "editor-core/textFiles.ts",
      // Only to look at a file, where Windows takes both; and the path of a URI.
      "extension-host/node/api/fileSystem.ts",
      // `asRelativePath`, as in VS Code.
      "extension-host/node/api/workspace.ts",
      // The address of a folder, and what it is called.
      "workbench/agents/context.ts",
      // A text with a variable.
      "workbench/debug/adapters.ts",
      // An address.
      "workbench/notebook/outputPage.ts",
      "workbench/testing/CoverageView.tsx",
    ]);
  });

  it("shows a path as the system writes it", () => {
    // Inside the app, Windows' letter for the drive is a small one. `shown()` makes it a large one again.
    const hints = lines(/\btitle=\{/).flatMap((line) => [...line.matchAll(/\btitle=(\{(?:[^{}]|\{[^{}]*\})*\})/g)].map(([, hint]) => `${line.split(": ")[0]}: ${hint}`));
    expect(hints.filter((hint) => /: .*\b(path|Path|fsPath)\b/.test(hint) && !/\b(shown|tildify|relativeLabel)\(/.test(hint))).toEqual([]);
  });

  it("is offered for the same files by Finder and by Explorer", () => {
    const { bundle } = JSON.parse(textOf("src-tauri/tauri.macos.conf.json")) as { bundle: { fileAssociations: { ext: string[]; name: string }[] } };
    const onMac = bundle.fileAssociations.find(({ name }) => name === "Source Code")!.ext;
    const onWindows = [...textOf("src-tauri/installer/windows.nsh").matchAll(/!insertmacro \$\{DO\} "([^"]+)"/g)].map(([, type]) => type!);
    expect(onWindows.filter((type) => !onMac.includes(type))).toEqual(["txt", "text", "json", "xml", "html", "htm", "svg", "pdf", "mp4", "m4v", "mov", "webm"]);
    expect(onMac.filter((type) => !onWindows.includes(type))).toEqual([]);
  });
});
