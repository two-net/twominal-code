// The core of the API (SRS EXT-6): an extension in the real host, and the
// test in place of the window.
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Remote } from "../../protocol/rpc";
import type { DocumentData, EditorData, HostServices, QuickInputData, SettingsData, StatusBarData, WindowServices } from "../../protocol/services";
import { startTestHost, type TestHost } from "../testHost.node";
import { Uri } from "./basics";

let host: TestHost;
afterEach(() => host?.dispose());

type Options = NonNullable<Parameters<typeof startTestHost>[1]>;
/** Starts one extension whose commands are the functions of `commands`, a piece of JavaScript. */
async function start(commands: string, options: Options = {}, manifest: Record<string, unknown> = {}): Promise<void> {
  const program = `
    const vscode = require("vscode");
    const { window, workspace, env, l10n, commands, Uri, Range, Position, Selection } = vscode;
    const seen = [];
    exports.activate = (context) => {
      const all = {${commands}};
      for (const [id, run] of Object.entries(all)) commands.registerCommand(id, run);
      commands.registerCommand("seen", () => seen.splice(0));
    };`;
  host = await startTestHost({ one: { manifest: { activationEvents: ["*"], ...manifest }, files: { "extension.js": program, "l10n/bundle.l10n.de.json": JSON.stringify({ "Hello {0}": "Hallo {0}", "Open/verb": "Öffnen" }) } } }, options);
  await vi.waitFor(() => expect(host.stats.get("test.one")?.state).toBe("active"));
}
const run = (id: string, ...args: unknown[]) => host.rpc.remote.commands.run(id, args);

// Windows has no folder without a drive.
const ROOT = process.platform === "win32" ? "c:" : "";
const native = (path: string) => Uri.file(`${ROOT}${path}`).fsPath;
const file = Uri.file(`${ROOT}/w/a.ts`);
const document = (more: Partial<DocumentData> = {}): DocumentData => ({ uri: file, language: "typescript", version: 1, eol: "\n", lines: ["let one = 1;", "  two", ""], dirty: false, encoding: "utf8", ...more });
const editor = (more: Partial<EditorData> = {}): EditorData => ({ id: "e1", uri: file, selections: [[0, 4, 0, 7]], visibleRanges: [[0, 0, 2, 0]], options: { tabSize: 2, insertSpaces: true, cursorStyle: 1, lineNumbers: 1 }, column: 1, ...more });
const folder = { uri: Uri.file(`${ROOT}/w`), name: "w" };

describe("documents", () => {
  it("are there when an extension starts, can be read, and follow what is typed", async () => {
    await start(
      `read: () => {
        const [doc] = workspace.textDocuments;
        return {
          name: doc.fileName, language: doc.languageId, lines: doc.lineCount, text: doc.getText(), part: doc.getText(new Range(0, 8, 1, 3)),
          offset: doc.offsetAt(new Position(1, 2)), position: doc.positionAt(15), beyond: doc.positionAt(999), inLineEnd: doc.positionAt(13),
          word: doc.getWordRangeAtPosition(new Position(0, 5)), none: doc.getWordRangeAtPosition(new Position(0, 8)) === undefined,
          own: doc.getWordRangeAtPosition(new Position(0, 8), /= \\d/), blank: doc.lineAt(1).firstNonWhitespaceCharacterIndex, valid: doc.validatePosition(new Position(0, 500)),
        };
      },
      follow: () => workspace.onDidChangeTextDocument(({ document, contentChanges, reason }) => seen.push([document.version, document.getText(), document.isDirty, contentChanges.length, reason]))  && undefined,`,
      { open: (window) => window.documents.onOpened(document()) },
    );
    const found = JSON.parse(JSON.stringify(await run("read"))) as Record<string, unknown>;
    expect(found).toMatchObject({ name: native("/w/a.ts"), language: "typescript", lines: 3, text: "let one = 1;\n  two\n", part: "= 1;\n  t", offset: 15, none: true, blank: 2 });
    expect(found.position).toEqual({ line: 1, character: 2 });
    expect(found.beyond).toEqual({ line: 2, character: 0 });
    expect(found.inLineEnd).toEqual({ line: 1, character: 0 });
    expect(found.word).toEqual([{ line: 0, character: 4 }, { line: 0, character: 7 }]);
    expect(found.own).toEqual([{ line: 0, character: 8 }, { line: 0, character: 11 }]);
    expect(found.valid).toEqual({ line: 0, character: 12 });

    await run("follow");
    const { documents } = host.rpc.remote;
    documents.onChanged(file, { version: 2, eol: "\n", dirty: true, changes: [{ range: [1, 2, 2, 0], offset: 15, length: 4, text: "2\n3\n" }, { range: [0, 0, 0, 3], offset: 0, length: 3, text: "const" }] });
    documents.onChanged(file, { version: 3, eol: "\r\n", dirty: false, changes: [], reason: "undo" });
    expect(await run("seen")).toEqual([
      [2, "const one = 1;\n  2\n3\n", true, 2, undefined],
      [3, "const one = 1;\r\n  2\r\n3\r\n", false, 0, 1],
    ]);
  });

  it("can be changed before they are saved, by listeners that are in time and not for an older version", async () => {
    await start(`
      first: () => { workspace.onWillSaveTextDocument((event) => event.waitUntil(Promise.resolve([vscode.TextEdit.insert(new Position(0, 0), event.reason + "!")]))); },
      broken: () => { workspace.onWillSaveTextDocument(() => { throw new Error("no"); }); },
      late: () => { workspace.onWillSaveTextDocument((event) => event.waitUntil(new Promise(() => {}))); },`);
    const { documents } = host.rpc.remote;
    documents.onOpened(document());
    await run("broken");
    await run("first");
    expect(await documents.willSave(file, 1)).toEqual([{ range: [0, 0, 0, 0], text: "1!" }]);
    await run("late");
    const before = Date.now();
    expect(await documents.willSave(file, 2)).toEqual([{ range: [0, 0, 0, 0], text: "2!" }]);
    expect(Date.now() - before).toBeLessThan(5000);
    expect(host.lines.some(({ level, text }) => level === "warn" && text.includes("too long"))).toBe(true);
  });

  it("can be made up by an extension", async () => {
    const opened: string[] = [];
    let providers = 0;
    await start(
      `open: async () => {
        workspace.registerTextDocumentContentProvider("made", { provideTextDocumentContent: (uri) => "text of " + uri.path });
        return (await workspace.openTextDocument(Uri.parse("made:/up"))).getText();
      }`,
      {
        services: {
          documents: {
            onContentProvider: (id) => void (providers = id),
            open: async (uri) => {
              const text = await host.rpc.remote.documents.content(providers, uri);
              host.rpc.remote.documents.onOpened(document({ uri, lines: text!.split("\n") }));
              opened.push(uri.toString());
              return uri;
            },
          },
        },
      },
    );
    expect(await run("open")).toBe("text of /up");
    expect(opened).toEqual(["made:/up"]);
  });
});

describe("editors", () => {
  it("are known by document, and edits say which version they are for", async () => {
    const calls: unknown[] = [];
    const services: Options["services"] = {
      editors: {
        edit: async (...args) => (calls.push(["edit", ...args]), true),
        onSetSelections: (...args) => void calls.push(["select", ...args]),
        onDecorationType: (key, options) => void calls.push(["type", key, options]),
        onDecorations: (...args) => void calls.push(["decorate", ...args]),
        insertSnippet: async (...args) => (calls.push(["snippet", ...args]), true),
      },
    };
    await start(
      `active: () => [window.activeTextEditor?.document.uri.path, window.activeTextEditor?.selection.active.character, window.visibleTextEditors.length, window.activeTextEditor?.options.tabSize],
      follow: () => { window.onDidChangeActiveTextEditor((e) => seen.push(["active", e?.document.uri.path])); window.onDidChangeTextEditorSelection((e) => seen.push(["selection", e.selections[0].start.line, e.kind])); },
      edit: () => window.activeTextEditor.edit((b) => { b.replace(new Range(0, 0, 0, 3), "var"); b.insert(new Position(2, 900), "end"); }),
      overlap: () => window.activeTextEditor.edit((b) => { b.delete(new Range(0, 0, 0, 3)); b.delete(new Range(0, 2, 0, 5)); }).then(() => "done", (e) => e.message),
      select: () => { window.activeTextEditor.selection = new Selection(1, 0, 1, 2); return window.activeTextEditor.selection.end.character; },
      snippet: () => window.activeTextEditor.insertSnippet(new vscode.SnippetString("a$0")),
      decorate: () => { const type = window.createTextEditorDecorationType({ color: new vscode.ThemeColor("errorForeground"), gutterIconPath: context.asAbsolutePath("a.svg") }); window.activeTextEditor.setDecorations(type, [{ range: new Range(0, 0, 0, 1), hoverMessage: "hi" }]); },`,
      {
        services,
        open: (window) => {
          window.documents.onOpened(document());
          window.editors.onEditors([editor()], "e1");
        },
      },
    );
    expect(await run("active")).toEqual([file.path, 7, 1, 2]);
    await run("follow");
    const { editors } = host.rpc.remote;
    editors.onSelections("e1", [[1, 1, 1, 1]], 2);
    editors.onEditors([], undefined);
    editors.onEditors([editor()], "e1");
    expect(await run("seen")).toEqual([["selection", 1, 2], ["active", undefined], ["active", file.path]]);
    expect(await run("edit")).toBe(true);
    expect(calls.pop()).toEqual(["edit", "e1", 1, [{ range: [0, 0, 0, 3], text: "var", forceMoveMarkers: false }, { range: [2, 0, 2, 0], text: "end", forceMoveMarkers: true }], { undoStopBefore: true, undoStopAfter: true }]);
    expect(await run("overlap")).toContain("Overlapping");
    expect(await run("select")).toBe(2);
    expect(calls.pop()).toEqual(["select", "e1", [[1, 0, 1, 2]]]);
    expect(await run("snippet")).toBe(true);
    expect(calls.pop()).toMatchObject(["snippet", "e1", 1, "a$0", [[1, 0, 1, 2]], { keepWhitespace: false }]);
    await run("decorate");
    const [type, decorate] = calls.slice(-2) as [unknown[], unknown[]];
    expect(type[2]).toMatchObject({ color: { id: "errorForeground" } });
    expect(String((type[2] as { gutterIconPath: unknown }).gutterIconPath)).toContain("/one/a.svg");
    expect(decorate.slice(1)).toEqual(["e1", type[1], [{ range: [0, 0, 0, 1], hover: [{ value: "hi" }] }]]);
  });

  it("have tabs, with events for what is different", async () => {
    const closed: unknown[] = [];
    const tab = (id: string, more = {}) => ({ id, label: id, input: { kind: "text" as const, uri: Uri.file(`/w/${id}`) }, dirty: false, pinned: false, preview: false, ...more });
    await start(
      `follow: () => { window.tabGroups.onDidChangeTabs((e) => seen.push([e.opened, e.closed, e.changed].map((l) => l.map((t) => t.label)))); },
      tabs: () => window.tabGroups.all.map((g) => [g.isActive, g.viewColumn, g.activeTab?.label, g.tabs.map((t) => [t.label, t.isDirty, t.input instanceof vscode.TabInputText && t.input.uri.path])]),
      close: () => window.tabGroups.close(window.tabGroups.activeTabGroup.tabs[0]),`,
      { services: { editors: { closeTabs: async (ids) => (closed.push(ids), true) } }, open: (window) => window.editors.onTabs([{ id: 1, column: 1, active: true, activeTab: "a", tabs: [tab("a")] }]) },
    );
    await run("follow");
    host.rpc.remote.editors.onTabs([{ id: 1, column: 1, active: true, activeTab: "b", tabs: [tab("a", { dirty: true }), tab("b")] }]);
    expect(await run("tabs")).toEqual([[true, 1, "b", [["a", true, "/w/a"], ["b", false, "/w/b"]]]]);
    expect(await run("seen")).toEqual([[["b"], [], ["a"]]]);
    expect(await run("close")).toBe(true);
    expect(closed).toEqual([["a"]]);
  });
});

describe("settings", () => {
  const layer = (values: Record<string, unknown>, overrides: SettingsData["overrides"] = {}): SettingsData => ({ values, overrides });
  it("are read from all layers, stay as they were for who holds them, and are written by the window", async () => {
    const updates: unknown[] = [];
    await start(
      `read: () => { const c = workspace.getConfiguration("a"); return [c.get("b"), c.b, c.get("none", 7), c.has("d.e"), workspace.getConfiguration().get("a.b"), workspace.getConfiguration("a", { languageId: "go" }).b]; },
      inspect: () => workspace.getConfiguration("a").inspect("b"),
      hold: () => { const held = workspace.getConfiguration("a"); workspace.onDidChangeConfiguration((e) => seen.push([held.b, workspace.getConfiguration("a").b, e.affectsConfiguration("a"), e.affectsConfiguration("a.b"), e.affectsConfiguration("z")])); },
      write: async () => { const c = workspace.getConfiguration("a"); await c.update("b", 5, true); await c.update("b", undefined); await workspace.getConfiguration("a", { languageId: "go" }).update("b", 6, vscode.ConfigurationTarget.Workspace, true); },
      frozen: () => { "use strict"; try { workspace.getConfiguration("a").b = 1; } catch (e) { return e instanceof TypeError; } },`,
      {
        services: { configuration: { update: async (...args) => void updates.push(args) } },
        open: (window) => window.configuration.onChanged({ defaults: layer({ a: { b: 1, d: { e: true } } }), user: layer({ a: { b: 2 } }, { go: { a: { b: 3 } } }), workspace: layer({}), folders: [] }),
      },
    );
    expect(await run("read")).toEqual([2, 2, 7, true, 2, 3]);
    expect(await run("inspect")).toMatchObject({ key: "a.b", defaultValue: 1, globalValue: 2, languageIds: ["go"] });
    await run("hold");
    host.rpc.remote.configuration.onChanged({ workspace: layer({ a: { b: 4 } }) });
    expect(await run("seen")).toEqual([[2, 4, true, true, false]]);
    await run("write");
    expect(updates).toEqual([
      ["a.b", 5, "user", {}],
      ["a.b", undefined, undefined, {}],
      ["a.b", 6, "workspace", { language: "go" }],
    ]);
    expect(await run("frozen")).toBe(true);
  });

  it("have a section for each language, as it stands in a file", async () => {
    await start(
      `section: () => { const all = workspace.getConfiguration(); return [all.get("[xml]"), all.has("[xml]"), all.get("[go]") ?? null, all.has("[go]")]; },
      inspect: () => workspace.getConfiguration().inspect("[xml]"),
      listen: () => void workspace.onDidChangeConfiguration((e) => seen.push([e.affectsConfiguration("[xml]"), e.affectsConfiguration("[go]"), e.affectsConfiguration("editor.tabSize")])),`,
      {
        open: (window) =>
          window.configuration.onChanged({
            objects: ["editor.quickSuggestions"],
            defaults: layer({ editor: { tabSize: 4 } }, { xml: { editor: { tabSize: 2, quickSuggestions: { strings: true } } } }),
            user: layer({}, { xml: { editor: { tabSize: 8 } } }),
            workspace: layer({}),
            folders: [],
          }),
      },
    );
    const own = { "editor.tabSize": 2, "editor.quickSuggestions": { strings: true } };
    expect(await run("section")).toEqual([{ ...own, "editor.tabSize": 8 }, true, null, false]);
    expect(await run("inspect")).toEqual({ key: "[xml]", defaultValue: own, globalValue: { "editor.tabSize": 8 } });
    await run("listen");
    host.rpc.remote.configuration.onChanged({ user: layer({}, { xml: { editor: { tabSize: 6 } } }) });
    expect(await run("seen")).toEqual([[true, false, true]]);
  });
});

describe("events", () => {
  it("come from an emitter that stands being wrapped, inherited and taken apart", async () => {
    await start(`emit: () => {
      const told = [];
      const emitter = new vscode.EventEmitter();
      emitter.event((value) => told.push(value));
      new Proxy(emitter, {}).fire("proxy");
      Object.create(emitter).fire("child");
      ({ fire: emitter.fire }).fire("nobody");
      emitter.dispose();
      emitter.fire("late");
      return told;
    },`);
    expect(await run("emit")).toEqual(["proxy", "child"]);
  });
});

describe("what the user sees", () => {
  const picks = () => {
    const shown: [number, QuickInputData][] = [];
    const updates: [number, QuickInputData][] = [];
    const services: Options["services"] = { quickInput: { onShow: (...args) => void shown.push(args), onUpdate: (...args) => void updates.push(args), onHide: () => undefined } };
    return { shown, updates, services };
  };

  it("answers messages with the item itself, and tells the window which one closes", async () => {
    const asked: unknown[][] = [];
    await start(
      `ask: async () => { const yes = { title: "Yes", n: 1 }; const no = { title: "No", isCloseAffordance: true }; const got = await window.showWarningMessage("Sure?", { modal: true, detail: "Really" }, yes, no); return got === yes; },
      plain: () => window.showInformationMessage("Hi", "A", "B"),`,
      { services: { messages: { show: async (...args) => (asked.push(args), asked.length === 1 ? 0 : undefined) } } },
    );
    expect(await run("ask")).toBe(true);
    expect(await run("plain")).toBeUndefined();
    expect(asked).toEqual([
      ["warning", "Sure?", { modal: true, detail: "Really", extension: "test.one", close: 1 }, ["Yes", "No"]],
      ["info", "Hi", { modal: false, extension: "test.one" }, ["A", "B"]],
    ]);
  });

  it("lets the user pick one or several, also from a list that comes late", async () => {
    const { shown, updates, services } = picks();
    await start(
      `one: () => window.showQuickPick(new Promise((done) => setTimeout(() => done(["a", "b"]), 20)), { placeHolder: "Which?" }),
      many: async () => (await window.showQuickPick([{ label: "x", picked: true }, { label: "y" }], { canPickMany: true })).map((i) => i.label),`,
      { services },
    );
    const { quickInput } = host.rpc.remote;
    const one = run("one");
    await vi.waitFor(() => expect(updates).toHaveLength(1));
    expect(shown[0]![1]).toMatchObject({ kind: "pick", placeholder: "Which?", busy: true, items: [] });
    expect(updates[0]![1]).toMatchObject({ busy: false, items: [{ label: "a" }, { label: "b" }] });
    quickInput.onActive(shown[0]![0], [1]);
    quickInput.onAccept(shown[0]![0]);
    expect(await one).toBe("b");

    const many = run("many");
    await vi.waitFor(() => expect(updates).toHaveLength(2));
    expect(updates[1]![1]).toMatchObject({ many: true, selected: [0] });
    quickInput.onSelected(shown[1]![0], [0, 1]);
    quickInput.onAccept(shown[1]![0]);
    expect(await many).toEqual(["x", "y"]);

    const left = run("one");
    await vi.waitFor(() => expect(shown).toHaveLength(3));
    quickInput.onHidden(shown[2]![0]);
    expect(await left).toBeUndefined();
  });

  it("checks what is typed before it takes it", async () => {
    const { shown, updates, services } = picks();
    await start(`type: () => window.showInputBox({ value: "a", validateInput: async (v) => v.length < 2 ? "Too short" : undefined }),`, { services });
    const { quickInput } = host.rpc.remote;
    const typed = run("type");
    await vi.waitFor(() => expect(updates.at(-1)?.[1].validation).toEqual({ message: "Too short", severity: 3 }));
    const [id] = shown[0]!;
    quickInput.onAccept(id);
    quickInput.onValue(id, "ab");
    await vi.waitFor(() => expect(updates.at(-1)?.[1].validation).toBeUndefined());
    quickInput.onAccept(id);
    expect(await typed).toBe("ab");
  });

  it("shows progress, status bar items and output", async () => {
    const calls: unknown[][] = [];
    const note = (name: string) => (...args: unknown[]) => void calls.push([name, ...args]);
    const items = new Map<string, StatusBarData>();
    await start(
      `work: () => window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Work", cancellable: true }, (progress, token) => new Promise((done) => { progress.report({ message: "half", increment: 50 }); token.onCancellationRequested(() => done("cancelled")); })),
      status: () => { const item = window.createStatusBarItem("lint", vscode.StatusBarAlignment.Right, 5); item.text = "$(check) ok"; item.command = "go"; item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground"); item.show(); globalThis.item = item; },
      off: () => globalThis.item.hide(),
      output: () => { const plain = window.createOutputChannel("Plain"); plain.appendLine("line"); plain.show(true); const log = window.createOutputChannel("Log", { log: true }); log.debug("not this"); log.warn("so %s", "it is"); log.dispose(); },`,
      {
        services: {
          progress: { onStart: note("start"), onReport: note("report"), onEnd: note("end") },
          statusBar: { onItem: (id, data) => void items.set(id, data), onRemove: (id) => void items.delete(id) },
          output: { onCreate: note("create"), onAppend: note("append"), onShow: note("show"), onDispose: note("dispose") },
        },
      },
    );
    const work = run("work");
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[0]![2]).toEqual({ place: "notification", title: "Work", cancellable: true, extension: "test.one" });
    host.rpc.remote.progress.onCancel(calls[0]![1] as number);
    expect(await work).toBe("cancelled");
    expect(calls.map(([name]) => name)).toEqual(["start", "report", "end"]);

    await run("status");
    expect([...items.values()]).toEqual([{ name: "one", text: "$(check) ok", command: { id: "go" }, background: "error", alignment: "right", priority: 5 }]);
    await run("off");
    expect(items.size).toBe(0);

    calls.length = 0;
    await run("output");
    expect(calls.map(([name]) => name)).toEqual(["create", "append", "show", "create", "append", "dispose"]);
    expect(calls[4]![2]).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} \[warning\] so it is\n$/);
  });
});

describe("files", () => {
  it("are read and written on the disk, with the errors of the API", async () => {
    await start(`
      trip: async (folder) => {
        const at = (name) => Uri.joinPath(Uri.file(folder), name);
        const { fs } = workspace;
        const fails = (what) => what.then(() => "done", (e) => [e instanceof vscode.FileSystemError, e.code]);
        await fs.writeFile(at("new/deep/a.txt"), new TextEncoder().encode("text"));
        await fs.copy(at("new"), at("copy"));
        await fs.rename(at("copy/deep/a.txt"), at("b.txt"));
        return {
          text: new TextDecoder().decode(await fs.readFile(at("b.txt"))), list: await fs.readDirectory(at("")), size: (await fs.stat(at("b.txt"))).size,
          none: await fails(fs.stat(at("none"))), there: await fails(fs.rename(at("new"), at("b.txt"))), full: await fails(fs.delete(at("new"))), gone: await fails(fs.delete(at("new"), { recursive: true })), writable: fs.isWritableFileSystem("file"),
        };
      }`);
    const folder = join(host.folder, "files");
    await mkdir(folder);
    expect(await run("trip", folder)).toEqual({ text: "text", list: expect.arrayContaining([["b.txt", 1], ["new", 2], ["copy", 2]]), size: 4, none: [true, "FileNotFound"], there: [true, "FileExists"], full: [true, "Unknown"], gone: "done", writable: true });
    expect(await readFile(join(folder, "b.txt"), "utf8")).toBe("text");
  });

  it("can be an extension's own, for other extensions and for the window", async () => {
    const schemes: unknown[] = [];
    await start(
      `provide: () => { const files = new Map([["/a", new Uint8Array([1, 2])]]); const emitter = new vscode.EventEmitter(); globalThis.change = () => emitter.fire([{ type: 1, uri: Uri.parse("mem:/a") }]);
        workspace.registerFileSystemProvider("mem", { onDidChangeFile: emitter.event, watch: () => ({ dispose() {} }), stat: (uri) => { if (!files.has(uri.path)) throw vscode.FileSystemError.FileNotFound(uri); return { type: 1, ctime: 0, mtime: 0, size: files.get(uri.path).length }; }, readFile: (uri) => files.get(uri.path), writeFile: (uri, content) => void files.set(uri.path, content), readDirectory: () => [], createDirectory() {}, delete() {}, rename() {} }); },
      copy: async (to) => { await workspace.fs.copy(Uri.parse("mem:/a"), Uri.file(to)); },
      watch: () => { const w = workspace.createFileSystemWatcher(new vscode.RelativePattern(Uri.parse("mem:/"), "*")); w.onDidChange((uri) => seen.push(uri.toString())); globalThis.change(); },`,
      { services: { files: { onProvider: (...args) => void schemes.push(args), onProviderChanges: () => undefined } } },
    );
    await run("provide");
    expect(schemes).toEqual([["mem", { readonly: false }]]);
    const { files } = host.rpc.remote;
    await files.write(Uri.parse("mem:/b"), new Uint8Array([3]), { create: true, overwrite: true });
    expect(await files.read(Uri.parse("mem:/b"))).toEqual(new Uint8Array([3]));
    await expect(files.stat(Uri.parse("mem:/none"))).rejects.toMatchObject({ code: "FileNotFound" });
    await run("copy", join(host.folder, "copied"));
    expect([...(await readFile(join(host.folder, "copied")))]).toEqual([1, 2]);
    await run("watch");
    expect(await run("seen")).toEqual(["mem:/a"]);
  });

  it("tells watchers of what matches, and asks before files are renamed", async () => {
    const watched: unknown[] = [];
    await start(
      `watch: () => { for (const glob of ["**/*.ts", new vscode.RelativePattern("${ROOT}/w/sub", "*.js"), new vscode.RelativePattern("${ROOT}/other", "**/*")]) { const w = workspace.createFileSystemWatcher(glob, false, true); w.onDidCreate((uri) => seen.push(["created", uri.path])); w.onDidChange(() => seen.push("no")); w.onDidDelete((uri) => seen.push(["deleted", uri.path])); } },
      rename: () => { workspace.onWillRenameFiles((e) => { const edit = new vscode.WorkspaceEdit(); edit.insert(e.files[0].newUri, new Position(0, 0), e.files[0].oldUri.path); e.waitUntil(Promise.resolve(edit)); }); },`,
      { init: { workspace: { folders: [folder], trusted: true } }, services: { files: { onWatch: (...args) => void watched.push(args) } } },
    );
    await run("watch");
    expect(watched).toEqual([[expect.any(Number), native("/other"), true]]);
    const { files } = host.rpc.remote;
    files.onChanged([{ type: 2, uri: file }, { type: 1, uri: file }, { type: 3, uri: Uri.file(`${ROOT}/w/sub/b.js`) }, { type: 3, uri: Uri.file(`${ROOT}/w/sub/deep/b.js`) }, { type: 2, uri: Uri.file(`${ROOT}/elsewhere/c.ts`) }, { type: 2, uri: Uri.file(`${ROOT}/other/d`) }]);
    expect(await run("seen")).toEqual([["created", file.path], ["deleted", Uri.file(`${ROOT}/w/sub/b.js`).path], ["created", Uri.file(`${ROOT}/other/d`).path]]);
    await run("rename");
    expect(await files.willRun("rename", [{ from: file, to: Uri.file(`${ROOT}/w/b.ts`) }])).toMatchObject([{ kind: "text", range: [0, 0, 0, 0], text: file.path }]);
  });
});

describe("the workspace and the app", () => {
  it("knows its folders, what is in them, and when they are trusted", async () => {
    const edits: Parameters<WindowServices["documents"]["applyEdit"]>[] = [];
    await start(
      `folders: () => [workspace.workspaceFolders.map((f) => f.name), workspace.getWorkspaceFolder(Uri.file("${ROOT}/w/sub/x")).name, workspace.getWorkspaceFolder(Uri.file("${ROOT}/no")) === undefined, workspace.asRelativePath("${ROOT}/w/sub/x"), workspace.asRelativePath(Uri.file("${ROOT}/w/y"), false), workspace.asRelativePath("${ROOT}/no/z"), workspace.isTrusted],
      follow: () => { workspace.onDidChangeWorkspaceFolders((e) => seen.push([e.added.map((f) => f.name), e.removed.map((f) => f.name)])); workspace.onDidGrantWorkspaceTrust(() => seen.push(workspace.isTrusted)); },
      apply: () => { const edit = new vscode.WorkspaceEdit(); edit.createFile(Uri.file("${ROOT}/w/n"), { contents: new Uint8Array([65]) }); edit.replace(Uri.file("${ROOT}/w/n"), new Range(0, 0, 0, 1), "B"); edit.renameFile(Uri.file("${ROOT}/w/n"), Uri.file("${ROOT}/w/m")); return workspace.applyEdit(edit); },
      update: () => [workspace.updateWorkspaceFolders(0, 5), workspace.updateWorkspaceFolders(0, 0, { uri: Uri.file("${ROOT}/w") })],`,
      { init: { workspace: { folders: [folder, { uri: Uri.file(`${ROOT}/w/sub`), name: "sub" }], trusted: false } }, services: { documents: { applyEdit: async (...args) => (edits.push(args), true) } } },
    );
    expect(await run("folders")).toEqual([["w", "sub"], "sub", true, "sub/x", "y", `${ROOT}/no/z`, false]);
    await run("follow");
    host.rpc.remote.workspace.onFolders([folder]);
    host.rpc.remote.workspace.onTrusted();
    expect(await run("seen")).toEqual([[[], ["sub"]], true]);
    expect(await run("apply")).toBe(true);
    expect(edits[0]![0]).toMatchObject([{ kind: "file", options: { contents: new Uint8Array([65]) } }, { kind: "text", text: "B" }, { kind: "file" }]);
    expect(await run("update")).toEqual([false, false]);
  });

  it("gives an extension its secrets, translations, and what the app says of itself", async () => {
    const kept = new Map<string, string>();
    await start(
      `secret: async () => { context.secrets.onDidChange((e) => seen.push(e.key)); await context.secrets.store("token", "x"); return [await context.secrets.get("token"), await context.secrets.get("none")]; },
      said: () => [l10n.t("Hello {0}", "you"), l10n.t("Hello {name}", { name: "you" }), l10n.t({ message: "Open", comment: "verb" }), env.appName, env.isTelemetryEnabled, env.machineId, env.shell, env.uiKind],`,
      {
        init: { app: { name: "Test", version: "0", uriScheme: "test", language: "de", sessionId: "s", machineId: "m", windowId: "w1" } },
        services: { secrets: { get: async (extension, key) => kept.get(`${extension}/${key}`), store: async (extension, key, value) => void kept.set(`${extension}/${key}`, value) } },
      },
      { l10n: "./l10n" },
    );
    expect(await run("secret")).toEqual(["x", undefined]);
    expect([...kept.keys()]).toEqual(["test.one/token"]);
    const { secrets } = host.rpc.remote as Remote<HostServices>;
    secrets.onChanged("test.other", "a");
    secrets.onChanged("test.one", "b");
    expect(await run("seen")).toEqual(["b"]);
    expect(await run("said")).toEqual(["Hallo you", "Hello you", "Öffnen", "Test", false, "m", "/bin/sh", 1]);
  });
});
