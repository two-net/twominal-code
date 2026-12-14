// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// What extensions hear and do about files, documents and editors, where it is
// easy to be a little different from VS Code (SRS EXT-6).

import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { monaco } from "../../../editor-core/monaco";
import { textFiles } from "../../../editor-core/textFiles";
import { executeCommand } from "../../commands";
import { configuration } from "../../config/configuration";
import { editors } from "../../editor/editors";
import { startCommandsQuickAccess } from "../../quickinput/commandsQuickAccess";
import { acceptQuickInput, currentQuickInput } from "../../quickinput/quickinput";

let home: string;
let folder: string;
let opened: TestWindow;

/** Runs a piece of JavaScript in the extension, and gives what it returns, as JSON does. */
const ext = async <T = unknown>(body: string, args: object = {}): Promise<T> => JSON.parse((await opened.run("run", `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder, ...args })) as string) as T;
const path = (name: string) => join(folder, name);
const settled = { timeout: 20_000, interval: 20 };

/** An extension that keeps files in memory, and writes down what is asked of it. */
const PROGRAM = `${RUNNER}
  const activate = exports.activate;
  exports.activate = (context) => {
    activate(context);
    const { workspace, FileSystemError, Uri } = vscode;
    const files = kept.files = new Map([["/", null]]);
    const changed = new vscode.EventEmitter();
    const found = (uri) => { if (!files.has(uri.path)) throw FileSystemError.FileNotFound(uri); return files.get(uri.path); };
    const under = (path) => [...files.keys()].filter((one) => one === path || one.startsWith(path + "/"));
    let time = 1;
    const provider = {
      onDidChangeFile: changed.event,
      watch: () => ({ dispose() {} }),
      stat: (uri) => { const file = found(uri); return { type: file ? 1 : 2, ctime: 0, mtime: file?.time ?? 0, size: file?.bytes.length ?? 0 }; },
      readDirectory: (uri) => (found(uri), under(uri.path === "/" ? "" : uri.path).filter((one) => one.lastIndexOf("/") === (uri.path === "/" ? 0 : uri.path.length) && one !== "/").map((one) => [one.split("/").at(-1), files.get(one) ? 1 : 2])),
      readFile: (uri) => found(uri).bytes,
      writeFile: (uri, bytes, { overwrite }) => { if (files.has(uri.path) && !overwrite) throw FileSystemError.FileExists(uri); files.set(uri.path, { bytes: Buffer.from(bytes), time: ++time }); },
      createDirectory: (uri) => void files.set(uri.path, null),
      delete: (uri) => { found(uri); for (const one of under(uri.path)) files.delete(one); },
      rename: (from, to) => { found(from); for (const one of under(from.path)) { files.set(to.path + one.slice(from.path.length), files.get(one)); files.delete(one); } },
    };
    workspace.registerFileSystemProvider("mem", provider, { isCaseSensitive: true });
    workspace.registerFileSystemProvider("loose", { ...provider, stat: (uri) => provider.stat(uri.with({ path: uri.path.toLowerCase() })), readFile: (uri) => provider.readFile(uri.with({ path: uri.path.toLowerCase() })) }, { isCaseSensitive: false });
    kept.mem = (path, text) => { if (text !== undefined) files.set(path, { bytes: Buffer.from(text), time: ++time }); return Uri.from({ scheme: "mem", path }); };
    const names = (list) => list.map((one) => one.fsPath ? one.path.split("/").at(-1) : one.oldUri.path.split("/").at(-1) + ">" + one.newUri.path.split("/").at(-1));
    for (const what of ["Create", "Rename", "Delete"]) {
      workspace["onWill" + what + "Files"](({ files }) => seen.push(["will " + what, names(files)]));
      workspace["onDid" + what + "Files"](({ files }) => seen.push([what, names(files)]));
    }
    workspace.onDidOpenTextDocument(({ uri }) => seen.push(["opened", uri.path.split("/").at(-1)]));
    workspace.onDidCloseTextDocument(({ uri, isDirty }) => seen.push(["closed", uri.path.split("/").at(-1), isDirty]));
    workspace.onDidSaveTextDocument(({ uri }) => seen.push(["saved", uri.path.split("/").at(-1)]));
  };`;
const seen = (what?: RegExp) => ext<unknown[][]>("return seen.splice(0)").then((all) => (what ? all.filter(([name]) => what.test(name as string)) : all));

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-documents-")));
  folder = join(home, "project");
  await writeFiles(folder, { "a.ts": "let a = 1;\n", "b.ts": "let b = 2;\n" });
  const { path } = await makeExtension(join(home, "extensions"), "one", { manifest: { activationEvents: ["*"], capabilities: { untrustedWorkspaces: { supported: true } } }, files: { "extension.js": PROGRAM } });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(path)], more: async () => startCommandsQuickAccess(), launch: launchHost });
  await vi.waitFor(async () => expect(await ext("return 1")).toBe(1), settled);
}, 40_000);
afterAll(async () => {
  await opened?.dispose();
  await rm(home, { recursive: true, force: true });
});
beforeEach(async () => {
  world.dialogs.length = world.answers.length = 0;
  await seen();
});

describe("changes of files", () => {
  it("are possible where an extension keeps them", async () => {
    expect(await ext(`
      const edit = new vscode.WorkspaceEdit();
      edit.createFile(kept.mem("/new.txt"), { contents: Buffer.from("new") });
      edit.renameFile(kept.mem("/old.txt", "old"), kept.mem("/moved.txt"));
      edit.deleteFile(kept.mem("/gone.txt", "gone"));
      return [await vscode.workspace.applyEdit(edit), [...kept.files].flatMap(([path, file]) => file ? [[path, file.bytes.toString()]] : [])];`)).toEqual([true, [["/new.txt", "new"], ["/moved.txt", "old"]]]);
    expect(await seen(/Create|Rename|Delete/)).toEqual([["will Create", ["new.txt"]], ["Create", ["new.txt"]], ["will Rename", ["old.txt>moved.txt"]], ["Rename", ["old.txt>moved.txt"]], ["will Delete", ["gone.txt"]], ["Delete", ["gone.txt"]]]);
  });

  it("of one kind are told together", async () => {
    expect(await ext(`
      const edit = new vscode.WorkspaceEdit();
      for (const name of ["1", "2"]) edit.createFile(vscode.Uri.file(args.folder + "/" + name));
      for (const name of ["1", "2"]) edit.deleteFile(vscode.Uri.file(args.folder + "/" + name));
      return vscode.workspace.applyEdit(edit);`)).toBe(true);
    expect(await seen(/Create|Delete/)).toEqual([["will Create", ["1", "2"]], ["Create", ["1", "2"]], ["will Delete", ["1", "2"]], ["Delete", ["1", "2"]]]);
    expect([existsSync(path("1")), existsSync(path("2"))]).toEqual([false, false]);
  });

  it("respect what is there already", async () => {
    const tried = (body: string) => ext(`const at = (name) => vscode.Uri.file(args.folder + "/" + name); const edit = new vscode.WorkspaceEdit(); ${body}; return vscode.workspace.applyEdit(edit);`);
    await writeFiles(folder, { one: "1", two: "2" });
    expect(await tried(`edit.createFile(at("one"))`)).toBe(false);
    expect(await tried(`edit.createFile(at("one"), { ignoreIfExists: true })`)).toBe(true);
    // Who says that it must not be overwritten hears that it is there.
    expect(await tried(`edit.createFile(at("one"), { ignoreIfExists: true, overwrite: false })`)).toBe(false);
    expect(await readFile(path("one"), "utf8")).toBe("1");
    expect(await tried(`edit.renameFile(at("one"), at("two"))`)).toBe(false);
    expect(await tried(`edit.renameFile(at("none"), at("none"))`)).toBe(false);
    expect(await tried(`edit.renameFile(at("one"), at("two"), { overwrite: true })`)).toBe(true);
    expect([existsSync(path("one")), await readFile(path("two"), "utf8")]).toEqual([false, "1"]);
  });

  it("take the open documents along", async () => {
    await ext(`await vscode.window.showTextDocument(kept.mem("/was.txt", "text"))`);
    editors.activeCodeEditor()!.executeEdits("test", [{ range: new monaco.Range(1, 1, 1, 1), text: "my " }]);
    await seen();
    await ext(`const edit = new vscode.WorkspaceEdit(); edit.renameFile(kept.mem("/was.txt"), kept.mem("/is.txt")); await vscode.workspace.applyEdit(edit);`);
    await vi.waitFor(async () => expect(await ext("const { document } = vscode.window.activeTextEditor; return [document.uri.toString(), document.getText(), document.isDirty]")).toEqual(["mem:/is.txt", "my text", true]), settled);
    expect(await seen(/opened|closed/)).toEqual(expect.arrayContaining([["closed", "was.txt", false], ["opened", "is.txt"]]));
    await textFiles.saveAll();
    expect(await ext(`return kept.files.get("/is.txt").bytes.toString()`)).toBe("my text");
  });
});

it("gives the content of files as what Node calls a buffer, and nothing to who gives up on a search", async () => {
  expect(await ext(`
    const { fs, findFiles } = vscode.workspace;
    const source = new vscode.CancellationTokenSource();
    const search = findFiles("**/*.ts", undefined, undefined, source.token);
    source.cancel();
    return [(await fs.readFile(vscode.Uri.file(args.folder + "/b.ts"))).toString(), (await fs.readFile(kept.mem("/text", "in memory"))).toString(), await search];`)).toEqual(["let b = 2;\n", "in memory", []]);
});

describe("documents", () => {
  it("without a file are unsaved from the start, and close when they get one", async () => {
    expect(await ext(`
      const empty = await vscode.workspace.openTextDocument();
      const planned = await vscode.workspace.openTextDocument(vscode.Uri.file(args.folder + "/planned.txt").with({ scheme: "untitled" }));
      kept.planned = planned;
      return [empty.isUntitled, empty.isDirty, planned.isUntitled, planned.isDirty];`)).toEqual([true, true, true, true]);
    await ext(`const editor = await vscode.window.showTextDocument(kept.planned); await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), "hello"));`);
    await seen();
    expect(await ext("return kept.planned.save()")).toBe(true);
    await vi.waitFor(async () => expect(await ext("return [kept.planned.isClosed, vscode.window.activeTextEditor.document.uri.scheme]")).toEqual([true, "file"]), settled);
    expect(await readFile(path("planned.txt"), "utf8")).toBe("hello");
    expect(await seen(/closed/)).toEqual([["closed", "planned.txt", false]]);
  });

  it("without changes are saved too, if the user says so", async () => {
    await ext(`await vscode.window.showTextDocument(vscode.Uri.file(args.folder + "/a.ts")); kept.will = vscode.workspace.onWillSaveTextDocument((event) => event.waitUntil(Promise.resolve([vscode.TextEdit.insert(new vscode.Position(0, 0), "// ")])));`);
    await seen();
    await executeCommand("workbench.action.files.save");
    expect(await readFile(path("a.ts"), "utf8")).toBe("// let a = 1;\n");
    expect(await seen(/saved/)).toEqual([["saved", "a.ts"]]);
    await ext("kept.will.dispose()");
  });

  it("have other ends of lines if an extension wants that before they are saved", async () => {
    await ext(`kept.will = vscode.workspace.onWillSaveTextDocument((event) => event.waitUntil(Promise.resolve([vscode.TextEdit.setEndOfLine(vscode.EndOfLine.CRLF)])));`);
    await executeCommand("workbench.action.files.save");
    expect(await readFile(path("a.ts"), "utf8")).toBe("// let a = 1;\r\n");
    expect(await ext("kept.will.dispose(); const { document } = vscode.window.activeTextEditor; return [document.eol, document.isDirty]")).toEqual([2, false]);
  });

  it("have the text that was there when line ends and text are changed together and undone (ARC-4)", async () => {
    await writeFiles(folder, { "ends.ts": "one\ntwo\n", "ends2.ts": "one\ntwo\n" });
    const steps = async (name: string) => {
      const { model } = textFiles.get(path(name))!;
      const texts = [model.getValue()];
      while (model.canUndo()) {
        await model.undo();
        texts.push(model.getValue());
      }
      return texts;
    };
    const texts = ["one\r\nxtwo\r\n", "one\nxtwo\n", "one\ntwo\n"];
    await ext(`await vscode.window.showTextDocument(vscode.Uri.file(args.folder + "/ends.ts")); kept.will = vscode.workspace.onWillSaveTextDocument((event) => event.waitUntil(Promise.resolve([vscode.TextEdit.insert(new vscode.Position(1, 0), "x"), vscode.TextEdit.setEndOfLine(vscode.EndOfLine.CRLF)])));`);
    await executeCommand("workbench.action.files.save");
    await ext("kept.will.dispose()");
    expect(await readFile(path("ends.ts"), "utf8")).toBe(texts[0]);
    expect(await steps("ends.ts")).toEqual(texts);

    await ext(`const editor = await vscode.window.showTextDocument(vscode.Uri.file(args.folder + "/ends2.ts")); await editor.edit((edit) => { edit.insert(new vscode.Position(1, 0), "x"); edit.setEndOfLine(vscode.EndOfLine.CRLF); });`);
    expect(await steps("ends2.ts")).toEqual(texts);
    await textFiles.saveAll();
  });

  it("are read and written in other encodings", async () => {
    await writeFiles(folder, { "cafe.txt": Buffer.from("café", "latin1") as never });
    expect(await ext(`
      const uri = vscode.Uri.file(args.folder + "/cafe.txt");
      const document = await vscode.workspace.openTextDocument(uri, { encoding: "cp1252" });
      const first = [document.getText(), document.encoding];
      const again = await vscode.workspace.openTextDocument(uri, { encoding: "utf8" });
      return [first, again === document, again.encoding, again.getText().length];`)).toEqual([["café", "cp1252"], true, "utf8", 4]);
    expect(await ext(`
      const { workspace } = vscode;
      const sixteen = await workspace.encode("a", { encoding: "utf16le" });
      const binary = await workspace.decode(new Uint8Array([0x89, 0x50, 0, 0, 0, 1, 0, 2, 0])).then(() => "text", ({ message }) => message);
      return [[...sixteen], await workspace.decode(sixteen), [...await workspace.encode("é", { encoding: "latin1" })], binary];`)).toEqual([[0xff, 0xfe, 0x61, 0], "a", [0xe9], expect.stringContaining("binary")]);
  });

  it("are one, whatever the case of their names, where that makes no difference", async () => {
    expect(await ext(`
      kept.mem("/case.txt", "text");
      const open = (address) => vscode.workspace.openTextDocument(vscode.Uri.parse(address));
      const first = await open("loose:/case.txt");
      const sensitive = await open("mem:/CASE.txt").then(() => "found", () => "not there");
      return [await open("loose:/CASE.txt") === first, first.uri.path, sensitive];`)).toEqual([true, "/case.txt", "not there"]);
  });
});

describe("editors", () => {
  it("stay what they are when a second one opens beside them", async () => {
    expect(await ext(`
      const first = await vscode.window.showTextDocument(vscode.Uri.file(args.folder + "/a.ts"), { viewColumn: 1 });
      const second = await vscode.window.showTextDocument(vscode.Uri.file(args.folder + "/b.ts"), { viewColumn: 2 });
      return [vscode.window.visibleTextEditors.includes(first), first.viewColumn, second.viewColumn, await first.edit((edit) => edit.insert(new vscode.Position(0, 0), "x"))];`)).toEqual([true, 1, 2, true]);
    await textFiles.saveAll();
  });

  it("are moved and closed with the groups that they are in", async () => {
    const names = () => ext("return vscode.window.tabGroups.all.map(({ tabs }) => tabs.map(({ label }) => label).at(-1))");
    expect(await names()).toEqual(["a.ts", "b.ts"]);
    await ext(`await vscode.commands.executeCommand("workbench.action.moveActiveEditorGroupLeft")`);
    await vi.waitFor(async () => expect(await names()).toEqual(["b.ts", "a.ts"]), settled);
    await ext(`await vscode.commands.executeCommand("workbench.action.closeEditorsInOtherGroups")`);
    await vi.waitFor(async () => expect(await names()).toEqual(["b.ts"]), settled);
  });

  it("have a cursor, whatever an extension selects, and snippets with the clipboard", async () => {
    world.clipboard = "pasted";
    expect(await ext(`
      const editor = await vscode.window.showTextDocument(vscode.Uri.file(args.folder + "/b.ts"));
      editor.selections = [];
      const { anchor, active } = editor.selection;
      await editor.insertSnippet(new vscode.SnippetString("[$CLIPBOARD]"), new vscode.Position(0, 0));
      return [editor.selections.length, anchor, active, editor.document.lineAt(0).text];`)).toEqual([1, { line: 0, character: 0 }, { line: 0, character: 0 }, "[pasted]let b = 2;"]);
    await textFiles.saveAll();
  });

  it("are not opened at a place that is none", async () => {
    const wrong = (where: string) => ext(`return vscode.commands.executeCommand("vscode.open", vscode.Uri.file(args.folder + "/a.ts"), ${where}).then(() => "opened", () => "refused")`);
    expect([await wrong("true"), await wrong(`"beside"`), await wrong("undefined"), await wrong("{ preview: false }")]).toEqual(["refused", "refused", "opened", "opened"]);
  });
});

describe("lists to pick from", () => {
  const labels = () => currentQuickInput.peek()!.items.peek().map(({ label, description }) => [label, description]);

  it("are driven by commands, and say when they are hidden", async () => {
    const picked = ext(`return vscode.window.showQuickPick(["one", "two", "three"], { canPickMany: true })`);
    await vi.waitFor(() => expect(currentQuickInput.peek()?.items.peek()).toHaveLength(3), settled);
    for (const command of ["quickOpenSelectNext", "quickPickManyToggle", "quickOpenSelectNext", "quickOpenSelectNext", "quickPickManyToggle"]) await executeCommand(`workbench.action.${command}`);
    await executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    expect(await picked).toEqual(["one", "three"]);

    expect(await ext(`
      const pick = vscode.window.createQuickPick();
      pick.onDidHide(() => seen.push(["hidden"]));
      pick.items = [{ label: "x" }];
      pick.show();
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      pick.show();
      pick.hide();
      seen.push(["after hide"]);
      await Promise.resolve();
      pick.dispose();
      return seen.splice(0).map(([what]) => what);`)).toEqual(["hidden", "after hide", "hidden"]);
  });

  it("show files by their names and places", async () => {
    const picked = ext(`return vscode.window.showQuickPick([{ label: "", resourceUri: vscode.Uri.file(args.folder + "/sub/file.ts") }, { label: "Mine", resourceUri: vscode.Uri.file(args.folder + "/a.ts") }]).then((item) => item.resourceUri.path.split("/").at(-1))`);
    await vi.waitFor(() => expect(currentQuickInput.peek()?.items.peek()).toHaveLength(2), settled);
    expect(labels()).toEqual([["file.ts", "sub"], ["Mine", "a.ts"]]);
    acceptQuickInput();
    expect(await picked).toBe("file.ts");
  });
});

describe("the settings of launches and tasks", () => {
  it("are in files of their own", async () => {
    await writeFiles(folder, { ".vscode/launch.json": `{\n  // Mine\n  "version": "0.2.0",\n  "configurations": [{ "name": "a", "type": "x", "request": "launch" }],\n}\n` });
    for (const tell of world.watches.values()) tell([{ path: path(".vscode/launch.json"), kind: "created" }]);
    const names = () => ext(`return vscode.workspace.getConfiguration("launch", vscode.Uri.file(args.folder)).get("configurations").map(({ name }) => name)`);
    await vi.waitFor(async () => expect(await names()).toEqual(["a"]), settled);
    expect(await ext(`
      const launch = vscode.workspace.getConfiguration("launch");
      kept.changed = vscode.workspace.onDidChangeConfiguration((event) => seen.push(["changed", event.affectsConfiguration("launch"), event.affectsConfiguration("tasks")]));
      await launch.update("configurations", [...launch.get("configurations"), { name: "b", type: "x", request: "launch" }], vscode.ConfigurationTarget.Workspace);
      await vscode.workspace.getConfiguration("tasks").update("tasks", [{ label: "t", type: "shell", command: "true" }], vscode.ConfigurationTarget.Workspace);
      kept.changed.dispose();
      return [vscode.workspace.getConfiguration("launch").get("configurations").length, vscode.workspace.getConfiguration("tasks").get("tasks")[0].label];`)).toEqual([2, "t"]);
    expect(await seen(/changed/)).toEqual([["changed", true, false], ["changed", false, true]]);
    // What is there is kept, and the settings have nothing of it.
    expect(await readFile(path(".vscode/launch.json"), "utf8")).toMatch(/^\{\n {2}\/\/ Mine\n {2}"version": "0\.2\.0",[^]*"name": "b"/);
    expect(JSON.parse(await readFile(path(".vscode/tasks.json"), "utf8"))).toEqual({ tasks: [{ label: "t", type: "shell", command: "true" }] });
    expect([existsSync(path(".vscode/settings.json")), configuration.get("launch")]).toEqual([false, undefined]);
  });
});
