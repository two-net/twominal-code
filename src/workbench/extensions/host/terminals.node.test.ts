// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Terminals of extensions (SRS EXT-6) with the real extension host. The
// shells are made up: the test says what they write. That the real ones
// write such marks is tested with them (src-tauri/src/terminal/shell.rs).

import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import type { TerminalSpawnOptions } from "../../../platform/ipc";
import { closeEntries } from "../../editor/editorActions";
import { editors, inputName } from "../../editor/editors";
import { layout } from "../../layout/layout";
import { notificationList } from "../../notifications/notifications";
import { workspaceMemento } from "../../session/session";
import { environmentChanges } from "../../terminal/environment";
import { linkSources } from "../../terminal/terminalInstance";
import { activeTerminal, allTerminals, contributedProfiles, createTerminal, everyTerminal, removeTerminal } from "../../terminal/terminalService";

let home: string;
let folder: string;
let path: string;
let opened: TestWindow;

const ext = async <T = unknown>(body: string, args: object = {}): Promise<T> => JSON.parse((await opened.run("run", `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder, ...args })) as string) as T;
const seen = <T = unknown[]>() => ext<T>("return seen.splice(0)");
const settled = { timeout: 20_000, interval: 20 };

/** A shell that does what the test says. */
interface Shell {
  id: number;
  options: TerminalSpawnOptions;
  typed: string;
  say(text: string): void;
  exit(code: number | null): void;
}
const shells: Shell[] = [];
const mark = (text: string) => `\x1b]633;${text}\x07`;
const prompt = mark("A") + "$ " + mark("B");
const runs = (shell: Shell, line: string) => `${mark(`E;${line};${shell.options.integration!.nonce}`)}${mark("C")}`;
const lastShell = () => shells.at(-1)!;

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-terminals-")));
  folder = join(home, "work");
  Object.assign(world.handlers, {
    terminal_spawn: ({ args }: { args: { options: TerminalSpawnOptions; onData: { onmessage(data: ArrayBuffer): void }; onExit: { onmessage(code: number | null): void } } }) => {
      const { options, onData, onExit } = args;
      const id = shells.length + 1;
      if (options.shell === "/not/there") throw { code: "ENOENT", message: "It is not there." };
      shells.push({ id, options, typed: "", say: (text) => onData.onmessage(new TextEncoder().encode(text).buffer as ArrayBuffer), exit: (code) => onExit.onmessage(code) });
      return { id, pid: 1000 + id, shell: options.shell ?? "/bin/zsh", args: options.args ?? [], integrated: !!options.integration };
    },
    terminal_write: ({ args }: { args: { id: number; data: string } }) => void (shells[args.id - 1]!.typed += args.data),
    terminal_resize: () => undefined,
    terminal_kill: () => undefined,
    terminal_process: () => ({ name: null, cwd: null }),
    terminal_which: ({ args }: { args: { programs: string[] } }) => args.programs.map((program) => program),
  });
  await mkdir(folder);
  ({ path } = await makeExtension(join(home, "extensions"), "shells", {
    manifest: { activationEvents: ["onCommand:run", "onTerminalProfile:shells.own"], contributes: { commands: [{ command: "run", title: "Run" }], terminal: { profiles: [{ id: "shells.own", title: "Own Shell", icon: "$(beaker)" }] } } },
    files: { "extension.js": RUNNER },
  }));
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(path)], settings: { "terminal.integrated.confirmOnKill": "never" }, launch: launchHost });
  await vi.waitFor(() => ext(""), settled);
}, 60_000);
afterAll(async () => {
  await opened?.dispose();
  await rm(home, { recursive: true, force: true });
});
beforeEach(async () => {
  for (const terminal of everyTerminal.peek()) removeTerminal(terminal);
  await ext("for (const key of Object.keys(kept)) { kept[key].dispose?.(); delete kept[key]; } seen.length = 0;");
});

const watch = `
  kept.a = vscode.window.onDidOpenTerminal((t) => seen.push(["opened", t.name]));
  kept.b = vscode.window.onDidCloseTerminal((t) => seen.push(["closed", t.name, t.exitStatus]));
  kept.c = vscode.window.onDidChangeActiveTerminal((t) => seen.push(["active", t?.name]));`;

describe("terminals that extensions make", () => {
  it("start with what was asked for, without being shown", async () => {
    await ext(watch);
    const made = await ext(
      `const t = kept.t = vscode.window.createTerminal({ name: "Build", shellPath: "/bin/bash", shellArgs: ["-l"], cwd: args.folder, env: { A: "1", B: null }, message: "Hello", iconPath: new vscode.ThemeIcon("beaker"), color: new vscode.ThemeColor("terminal.ansiRed") });
       const listed = vscode.window.terminals.includes(t);
       t.sendText("make");
       t.sendText("no enter", false);
       return [listed, t.name, await t.processId, t.creationOptions.shellPath, t.exitStatus];`,
    );
    expect(made).toEqual([true, "Build", 1000 + lastShell().id, "/bin/bash", null]);
    const { options } = lastShell();
    expect(options).toMatchObject({ shell: "/bin/bash", args: ["-l"], cwd: folder, env: { A: "1", B: null } });
    await vi.waitFor(() => expect(lastShell().typed).toBe("make\rno enter"), settled);
    expect([layout.panelVisible.peek(), everyTerminal.peek()[0]!.launch.icon, everyTerminal.peek()[0]!.launch.color]).toEqual([false, { codicon: "beaker", color: undefined }, "terminal.ansiRed"]);
    expect(await seen()).toEqual([["opened", "Build"], ["active", "Build"]]);
    expect(await ext("return kept.t.state")).toEqual({ isInteractedWith: true, shell: "bash" });

    await ext("kept.t.show(true)");
    await vi.waitFor(() => expect([layout.panelVisible.peek(), layout.activePanel.peek()]).toEqual([true, "terminal"]), settled);
    await ext("kept.t.hide()");
    await vi.waitFor(() => expect(layout.panelVisible.peek()).toBe(false), settled);
    await ext("kept.t.dispose()");
    await vi.waitFor(() => expect(everyTerminal.peek()).toEqual([]), settled);
    expect(await seen()).toEqual([["closed", "Build", { reason: 4 }], ["active", null]]);
  });

  it("leave the active one active, unless they are shown", async () => {
    const own = await createTerminal({ launch: { title: "Mine" } });
    await ext(`kept.t = vscode.window.createTerminal("Other"); await kept.t.processId`);
    expect([activeTerminal.peek()?.title.peek(), allTerminals.peek().length]).toEqual(["Mine", 2]);
    expect(await ext("return [vscode.window.activeTerminal.name, vscode.window.terminals.map((t) => t.name)]")).toEqual(["Mine", ["Mine", "Other"]]);
    await ext("kept.t.show()");
    await vi.waitFor(() => expect(activeTerminal.peek()?.title.peek()).toBe("Other"), settled);
    removeTerminal(own);
  });

  it("may be hidden, in an editor, or beside another one", async () => {
    await ext(`kept.hidden = vscode.window.createTerminal({ name: "Hidden", hideFromUser: true }); await kept.hidden.processId`);
    expect([everyTerminal.peek().length, allTerminals.peek().length]).toEqual([1, 0]);
    await ext("kept.hidden.show()");
    await vi.waitFor(() => expect(allTerminals.peek().length).toBe(1), settled);

    await ext(`kept.split = vscode.window.createTerminal({ name: "Split", location: { parentTerminal: kept.hidden } }); await kept.split.processId`);
    expect(allTerminals.peek().map((one) => one.title.peek())).toEqual(["Hidden", "Split"]);

    await ext(`kept.editor = vscode.window.createTerminal({ name: "In Editor", location: vscode.TerminalLocation.Editor }); await kept.editor.processId`);
    expect(editors.activeEntry.peek() && inputName(editors.activeEntry.peek()!.input)).toBe("In Editor");
    await vi.waitFor(async () => expect(await ext("const tab = vscode.window.tabGroups.activeTabGroup.activeTab; return [tab?.label, tab?.input instanceof vscode.TabInputTerminal, vscode.window.activeTerminal.name]")).toEqual(["In Editor", true, "In Editor"]), settled);
    const group = editors.activeGroup.peek();
    await closeEntries(group, group.editors.peek());
    await vi.waitFor(async () => expect(await ext("return [kept.editor.exitStatus, vscode.window.terminals.length]")).toEqual([{ reason: 3 }, 2]), settled);
  });

  it("say how they ended", async () => {
    await ext(`${watch} kept.t = vscode.window.createTerminal({ name: "T", shellPath: "/bin/sh" }); await kept.t.processId`);
    lastShell().exit(3);
    await vi.waitFor(async () => expect(await ext("return kept.t.exitStatus")).toEqual({ code: 3, reason: 2 }), settled);
    expect(notificationList.value.at(-1)?.message).toContain("exit code: 3");
    expect(await ext(`try { kept.t.sendText("x") } catch (error) { return error.message }`)).toBe("Terminal has already been disposed");
  });

  it("stay, with a message, if there is no such program", async () => {
    await ext(`kept.t = vscode.window.createTerminal({ name: "T", shellPath: "/not/there" })`);
    await vi.waitFor(() => expect(everyTerminal.peek()[0]?.exitCode.peek()).toBe(-1), settled);
  });
});

describe("extensions that are the program", () => {
  const pty = (more = "") => `
    const write = new vscode.EventEmitter(), close = new vscode.EventEmitter(), name = new vscode.EventEmitter(), size = new vscode.EventEmitter();
    Object.assign(kept, { write, close, name, size });
    kept.t = vscode.window.createTerminal({ name: "Own", ${more} pty: {
      onDidWrite: write.event, onDidClose: close.event, onDidChangeName: name.event, onDidOverrideDimensions: size.event,
      open: (size) => { seen.push(["open", size]); write.fire("hi\\r\\n"); write.fire("there"); },
      close: () => seen.push("close"), handleInput: (text) => seen.push(["input", text]), setDimensions: ({ columns, rows }) => seen.push(["size", columns, rows]),
    } });`;
  const shown = () => {
    const { active } = everyTerminal.peek()[0]!.xterm.buffer;
    return [0, 1].map((row) => active.getLine(row)?.translateToString(true));
  };

  it("get what is typed and fill the terminal", async () => {
    await ext(`${pty()} return await kept.t.processId`);
    await vi.waitFor(() => expect(shown()).toEqual(["hi", "there"]), settled);
    const [terminal] = everyTerminal.peek();
    terminal!.sendData("a");
    terminal!.sendData("\r");
    await vi.waitFor(async () => expect(await ext("return seen")).toEqual([["open", null], ["input", "a"], ["input", "\r"]]), settled);
    await seen();
    await ext(`kept.name.fire("Renamed"); kept.size.fire({ columns: 40, rows: 10 })`);
    await vi.waitFor(() => expect([terminal!.title.peek(), terminal!.xterm.cols, terminal!.xterm.rows]).toEqual(["Renamed", 40, 10]), settled);
    await vi.waitFor(async () => expect(await ext("return kept.t.name")).toBe("Renamed"), settled);
    expect(await seen()).toEqual([["size", 40, 10]]);
  });

  it("end by themselves, with or without a code", async () => {
    await ext(`${watch} ${pty()}`);
    await ext(`kept.write.fire("last"); kept.close.fire(4);`);
    await vi.waitFor(async () => expect(await ext("return kept.t.exitStatus")).toEqual({ code: 4, reason: 2 }), settled);
    expect(notificationList.value.at(-1)?.message).toBe("The terminal process terminated with exit code: 4.");
    await ext(pty());
    await ext("kept.close.fire()");
    await vi.waitFor(async () => expect(await ext("return kept.t.exitStatus")).toEqual({ reason: 2 }), settled);
    expect(await seen()).not.toContain("close");
  });

  it("hear that the user closed it", async () => {
    await ext(pty());
    await vi.waitFor(() => expect(everyTerminal.peek().length).toBe(1), settled);
    removeTerminal(everyTerminal.peek()[0]!);
    await vi.waitFor(async () => expect(await ext("return [seen.includes('close'), kept.t.exitStatus]")).toEqual([true, { reason: 3 }]), settled);
  });
});

describe("what shells run", () => {
  it("is told with its output and its end", async () => {
    await ext(`
      kept.a = vscode.window.onDidChangeTerminalShellIntegration(({ terminal, shellIntegration }) => seen.push(["shell", terminal.name, shellIntegration.cwd?.fsPath]));
      kept.b = vscode.window.onDidStartTerminalShellExecution(async ({ execution }) => { seen.push(["start", execution.commandLine, execution.cwd?.fsPath]); let text = ""; for await (const part of execution.read()) text += part; seen.push(["read", text]); });
      kept.c = vscode.window.onDidEndTerminalShellExecution(({ execution, exitCode }) => seen.push(["end", execution.commandLine.value, exitCode]));
      kept.t = vscode.window.createTerminal("T"); await kept.t.processId;`);
    const shell = lastShell();
    expect(await ext("return kept.t.shellIntegration")).toBeNull();
    shell.say(mark(`P;Cwd=${folder}`) + prompt);
    shell.say(`ls\r\n${runs(shell, "ls")}one\r\n`);
    shell.say(`two\r\n${mark("D;1")}${prompt}`);
    await vi.waitFor(async () => expect(await ext("return seen")).toHaveLength(4), settled);
    expect(await seen()).toEqual([["shell", "T", folder], ["start", { value: "ls", isTrusted: true, confidence: 2 }, folder], ["read", "one\r\ntwo\r\n"], ["end", "ls", 1]]);
  });

  it("can come from an extension", async () => {
    await ext(`kept.t = vscode.window.createTerminal("T"); await kept.t.processId;`);
    const shell = lastShell();
    shell.say(prompt);
    await vi.waitFor(async () => expect(await ext("return !!kept.t.shellIntegration")).toBe(true), settled);
    await ext(`
      kept.c = vscode.window.onDidEndTerminalShellExecution(({ execution, exitCode }) => seen.push([execution === kept.run, exitCode]));
      kept.run = kept.t.shellIntegration.executeCommand("echo", ["a b", "it's"]);
      (async () => { for await (const part of kept.run.read()) seen.push(part); })();`);
    await vi.waitFor(() => expect(shell.typed).toBe(`echo 'a b' 'it'\\''s'\r`), settled);
    shell.say(`${runs(shell, "echo")}a b it's\r\n${mark("D;0")}${prompt}`);
    await vi.waitFor(async () => expect(await ext("return seen")).toEqual(["a b it's\r\n", [true, 0]]), settled);
  });

  it("is not told where the shell does not say it", async () => {
    await ext(`kept.t = vscode.window.createTerminal({ name: "T", shellPath: "/bin/sh", strictEnv: true, env: { ONLY: "this" } }); await kept.t.processId;`);
    expect(lastShell().options).toMatchObject({ strictEnv: true, env: { ONLY: "this" }, changes: [] });
    expect(lastShell().options.integration).toBeUndefined();
  });
});

describe("links in terminals", () => {
  it("are found and opened by extensions", async () => {
    await ext(`kept.links = vscode.window.registerTerminalLinkProvider({
      provideTerminalLinks: ({ line, terminal }) => [...line.matchAll(/#\\d+/g)].map((m) => ({ startIndex: m.index, length: m[0].length, tooltip: "Issue", data: terminal.name + m[0] })),
      handleTerminalLink: (link) => seen.push(link.data),
    }); kept.t = vscode.window.createTerminal("T"); await kept.t.processId;`);
    await vi.waitFor(() => expect(linkSources.size).toBe(1), settled);
    const [terminal] = everyTerminal.peek();
    const [source] = linkSources;
    const links = await source!(terminal!, "see #12 and #7");
    expect(links.map(({ start, length, tooltip }) => [start, length, tooltip])).toEqual([[4, 3, "Issue"], [12, 2, "Issue"]]);
    links[1]!.open();
    await vi.waitFor(async () => expect(await ext("return seen")).toEqual(["T#7"]), settled);
    await ext("kept.links.dispose(); delete kept.links");
    await vi.waitFor(() => expect(linkSources.size).toBe(0), settled);
  });
});

describe("profiles of extensions", () => {
  it("start what the extension says", async () => {
    expect(contributedProfiles.value).toEqual([{ id: "shells.own", title: "Own Shell", extension: "test.shells", icon: "beaker", color: undefined }]);
    await ext(`kept.p = vscode.window.registerTerminalProfileProvider("shells.own", { provideTerminalProfile: () => new vscode.TerminalProfile({ name: "From Profile", shellPath: "/bin/own" }) })`);
    const terminal = await createTerminal({ profile: "Own Shell", focus: false });
    expect([terminal.title.peek(), terminal.launch.shell, terminal.launch.icon, activeTerminal.peek() === terminal, layout.panelVisible.peek()]).toEqual(["From Profile", "/bin/own", "beaker", true, true]);
  });

  it("fall back to the usual shell", async () => {
    const terminal = await createTerminal({ profile: "Own Shell", focus: false });
    expect(terminal.launch.shell).toBeUndefined();
    expect(notificationList.value.at(-1)?.message).toContain("No extension has the terminal profile");
  });
});

describe("the environment of terminals", () => {
  it("is changed, and stays so for the workspace", async () => {
    await ext(`
      const all = context.environmentVariableCollection;
      all.description = "Tools of the test";
      all.replace("TOOL", "1"); all.prepend("PATH", "/tools:"); all.append("MORE", "x", { applyAtShellIntegration: true });
      all.getScoped({ workspaceFolder: vscode.workspace.workspaceFolders[0] }).replace("FOLDER", "yes");`);
    await vi.waitFor(() => expect(environmentChanges.peek().get("test.shells")?.mutators).toHaveLength(4), settled);
    await ext(`kept.t = vscode.window.createTerminal("T"); await kept.t.processId`);
    const { changes, integration } = lastShell().options;
    expect(changes).toEqual([
      { name: "TOOL", kind: "replace", value: "1" },
      { name: "PATH", kind: "prepend", value: "/tools:" },
      { name: "FOLDER", kind: "replace", value: "yes" },
    ]);
    expect(integration!.env).toContain("+ MORE x");
    expect(await ext("return [...context.environmentVariableCollection].map(([name, { type, value, options }]) => [name, type, value, options])")).toEqual([
      ["TOOL", 1, "1", { applyAtProcessCreation: true, applyAtShellIntegration: false }],
      ["PATH", 3, "/tools:", { applyAtProcessCreation: true, applyAtShellIntegration: false }],
      ["MORE", 2, "x", { applyAtProcessCreation: false, applyAtShellIntegration: true }],
    ]);

    // Another host knows it, and an extension can take it back.
    await opened.extensionHost.restart();
    await opened.extensionHost.whenReady();
    expect(await ext("const { description, persistent } = context.environmentVariableCollection; return [description, persistent, context.environmentVariableCollection.get('TOOL').value]")).toEqual(["Tools of the test", true, "1"]);
    expect(workspaceMemento.get("terminal.environment")).toHaveProperty(["test.shells"]);
    await ext("context.environmentVariableCollection.clear(); context.environmentVariableCollection.getScoped({ workspaceFolder: vscode.workspace.workspaceFolders[0] }).clear()");
    await vi.waitFor(() => expect([environmentChanges.peek().size, workspaceMemento.get("terminal.environment")]).toEqual([0, undefined]), settled);
  });

  it("is as it was for the next host, if the extension says so", async () => {
    await ext(`context.environmentVariableCollection.persistent = false; context.environmentVariableCollection.replace("NOW", "1");`);
    await vi.waitFor(() => expect(environmentChanges.peek().size).toBe(1), settled);
    await ext(`kept.t = vscode.window.createTerminal({ name: "Own", pty: { onDidWrite: new vscode.EventEmitter().event, open() {}, close() {} } })`);
    await createTerminal({ launch: { title: "Real" }, reveal: false });
    await vi.waitFor(() => expect(everyTerminal.peek().length).toBe(2), settled);
    await opened.extensionHost.restart();
    await opened.extensionHost.whenReady();
    // Nobody fills the terminal of the extension any more. The others go on, and the new host knows them.
    expect([environmentChanges.peek().size, everyTerminal.peek().map((one) => one.title.peek())]).toEqual([0, ["Real"]]);
    expect(await ext("return vscode.window.terminals.map((t) => [t.name, t.creationOptions.name])")).toEqual([["Real", "Real"]]);
  });
});
