// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Extensions and the window together (SRS EXT-6): the real host, the real
// editors and the disk. The test stands for the user, and for the Rust side.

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
import { executeCommand, registerCommand } from "../../commands";
import { configuration } from "../../config/configuration";
import { fileDecoration } from "../../decorations/decorations";
import { editors } from "../../editor/editors";
import { moveFile } from "../../files/fileOperations";
import { notificationList, statusMessage } from "../../notifications/notifications";
import { outputChannels } from "../../output/output";
import { startCommandsQuickAccess } from "../../quickinput/commandsQuickAccess";
import { currentQuickInput, quickInput } from "../../quickinput/quickinput";
import { statusbarItems } from "../../statusbar/statusbar";
import { activeTheme, registerColorTheme } from "../../themes/themeService";
import { followLink } from "../../ui/hover";

let home: string;
let folder: string;
let opened: TestWindow;

/** Runs a piece of JavaScript in the extension, and gives what it returns. */
const ext = (body: string, args: object = {}): Promise<unknown> => opened.run("run", body, args);
const settled = () => new Promise((done) => setTimeout(done, 30));
const path = (name: string) => join(folder, name);
const on = (name: string, text?: string) => writeFiles(folder, { [name]: text ?? "" });
const text = () => editors.activeCodeEditor()!.getModel()!.getValue();

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-window-")));
  folder = join(home, "project");
  await writeFiles(folder, { "a.ts": "let one = 1;\nlet two = 2;\n", ".vscode/settings.json": `{ "my.level": 3 }` });
  const { path } = await makeExtension(join(home, "extensions"), "one", { manifest: { activationEvents: ["*"], displayName: "One", capabilities: { untrustedWorkspaces: { supported: true } } }, files: { "extension.js": RUNNER } });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(path)], launch: launchHost });
  await vi.waitFor(async () => expect(await ext("return 1")).toBe(1), { timeout: 20_000, interval: 100 });
}, 40_000);
afterAll(async () => {
  await opened?.dispose();
  await rm(home, { recursive: true, force: true });
});
beforeEach(() => {
  world.dialogs.length = world.answers.length = world.opened.length = 0;
});

describe("documents and editors", () => {
  it("open, with what the host then knows of them", async () => {
    await on("a.ts", "let one = 1;\nlet two = 2;\n");
    const found = await ext(
      `const editor = await vscode.window.showTextDocument(vscode.Uri.file(args.path), { selection: new vscode.Range(1, 4, 1, 7) });
       return { same: editor === vscode.window.activeTextEditor, name: editor.document.fileName, selection: editor.document.getText(editor.selection), column: editor.viewColumn, language: editor.document.languageId,
         tab: vscode.window.tabGroups.activeTabGroup.activeTab.label, word: editor.document.getText(editor.document.getWordRangeAtPosition(new vscode.Position(0, 5))) };`,
      { path: path("a.ts") },
    );
    expect(found).toEqual({ same: true, name: path("a.ts"), selection: "two", column: 1, language: "typescript", tab: "a.ts", word: "one" });
    expect(editors.activeCodeEditor()!.getModel()!.uri.fsPath).toBe(path("a.ts"));
  });

  it("follow typing, and can be edited, undone and saved", async () => {
    await ext(`kept.listening = [vscode.workspace.onDidChangeTextDocument((e) => seen.push([e.contentChanges.length, e.document.isDirty, e.reason])), vscode.workspace.onDidSaveTextDocument((d) => seen.push(["saved", d.isDirty]))];`);
    editors.activeCodeEditor()!.executeEdits("test", [{ range: new monaco.Range(1, 1, 1, 1), text: "// x\n" }]);
    expect(await ext("return [vscode.window.activeTextEditor.document.getText(), vscode.window.activeTextEditor.document.isDirty]")).toEqual(["// x\nlet one = 1;\nlet two = 2;\n", true]);
    expect(await ext(`const editor = vscode.window.activeTextEditor; return editor.edit((b) => { b.replace(new vscode.Range(0, 0, 1, 0), ""); b.insert(new vscode.Position(3, 0), "end"); });`)).toBe(true);
    expect(text()).toBe("let one = 1;\nlet two = 2;\nend");
    expect(await ext("const { document } = vscode.window.activeTextEditor; return [document.getText(), await document.save(), document.isDirty]")).toEqual(["let one = 1;\nlet two = 2;\nend", true, false]);
    expect(await readFile(path("a.ts"), "utf8")).toBe("let one = 1;\nlet two = 2;\nend");
    editors.activeCodeEditor()!.getModel()!.undo();
    expect(text()).toBe("// x\nlet one = 1;\nlet two = 2;\n");
    expect(await ext("return vscode.window.activeTextEditor.document.getText()")).toBe(text());
    expect(JSON.parse(JSON.stringify(await ext("kept.listening.forEach((l) => l.dispose()); return seen.splice(0)")))).toEqual([[1, true, null], [2, true, null], [0, false, null], ["saved", false], [2, true, 1]]);
    await textFiles.saveAll();
  });

  it("take selections, options, snippets and decorations", async () => {
    await ext(`const editor = vscode.window.activeTextEditor; editor.selections = [new vscode.Selection(0, 2, 0, 0), new vscode.Selection(1, 0, 1, 3)]; editor.options = { tabSize: 8, insertSpaces: false };`);
    await settled();
    const editor = editors.activeCodeEditor()!;
    expect(editor.getSelections()!.map((s) => [s.startLineNumber, s.startColumn, s.endColumn, s.getDirection()])).toEqual([[1, 1, 3, 1], [2, 1, 4, 0]]);
    expect(editor.getModel()!.getOptions()).toMatchObject({ tabSize: 8, insertSpaces: false });
    expect(await ext("const e = vscode.window.activeTextEditor; return [e.options.tabSize, e.options.insertSpaces, e.selections.length]")).toEqual([8, false, 2]);

    expect(await ext(`const e = vscode.window.activeTextEditor; return e.insertSnippet(new vscode.SnippetString("f(\${1:x})$0"), new vscode.Range(0, 0, 0, 4))`)).toBe(true);
    expect(editor.getModel()!.getLineContent(1)).toBe("f(x)");
    expect(editor.getModel()!.getValueInRange(editor.getSelection()!)).toBe("x");

    await ext(`kept.type = vscode.window.createTextEditorDecorationType({ backgroundColor: "red", after: { contentText: "!" }, light: { color: "blue" } });
      vscode.window.activeTextEditor.setDecorations(kept.type, [{ range: new vscode.Range(0, 0, 0, 1), hoverMessage: "**hi**" }, new vscode.Range(1, 0, 1, 2)]);`);
    await settled();
    const own = () => editor.getModel()!.getAllDecorations().filter(({ options }) => options.className?.startsWith("ext-decoration"));
    expect(own().map(({ range, options }) => [range.startLineNumber, options.afterContentClassName?.endsWith("-after"), (options.hoverMessage as { value: string }[] | null)?.[0]?.value])).toEqual([[1, true, "**hi**"], [2, true, undefined]]);
    await ext("kept.type.dispose()");
    await settled();
    expect(own()).toEqual([]);
  });

  it("apply edits to files that are open or not, in one step", async () => {
    await on("b.ts", "b\n");
    const done = await ext(
      `const edit = new vscode.WorkspaceEdit(); const b = vscode.Uri.file(args.b); const c = vscode.Uri.file(args.c);
       edit.insert(b, new vscode.Position(0, 0), "1"); edit.insert(b, new vscode.Position(0, 1), "2"); edit.createFile(c, { contents: Buffer.from("made") }); edit.insert(c, new vscode.Position(0, 0), "un");
       return vscode.workspace.applyEdit(edit)`,
      { b: path("b.ts"), c: path("c.ts") },
    );
    expect(done).toBe(true);
    const b = textFiles.get(path("b.ts"))!;
    expect([b.model.getValue(), b.dirty.peek()]).toEqual(["1b2\n", true]);
    expect(textFiles.get(path("c.ts"))!.model.getValue()).toBe("unmade");
    // They have tabs, and the editor still shows what it did.
    expect(editors.activeGroup.peek().editors.peek().map(({ input }) => input.kind === "text" && input.file.name.peek())).toEqual(["a.ts", "b.ts", "c.ts"]);
    expect(editors.activeCodeEditor()!.getModel()!.uri.fsPath).toBe(path("a.ts"));
    b.model.undo();
    expect(b.model.getValue()).toBe("b\n");
    expect(await ext("const edit = new vscode.WorkspaceEdit(); edit.deleteFile(vscode.Uri.file(args.none)); return vscode.workspace.applyEdit(edit)", { none: path("none") })).toBe(false);
    await textFiles.saveAll();
  });

  it("show what an extension makes up, and what it says is new", async () => {
    await ext(`kept.text = "one"; kept.changed = new vscode.EventEmitter(); kept.provider = vscode.workspace.registerTextDocumentContentProvider("made", { onDidChange: kept.changed.event, provideTextDocumentContent: (uri) => uri.path + " " + kept.text });`);
    expect(await ext(`const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse("made:/x.md")); await vscode.window.showTextDocument(doc); return [doc.getText(), doc.languageId]`)).toEqual(["/x.md one", "markdown"]);
    expect(editors.activeCodeEditor()!.getOption(monaco.editor.EditorOption.readOnly)).toBe(true);
    await ext(`kept.text = "two!"; kept.changed.fire(vscode.Uri.parse("made:/x.md"))`);
    await vi.waitFor(() => expect(text()).toBe("/x.md two!"));
    await ext("kept.provider.dispose()");
    await expect(ext(`await vscode.workspace.openTextDocument(vscode.Uri.parse("made:/y.md"))`)).rejects.toThrow(/made/);
  });

  it("read and write the file system of an extension", async () => {
    await ext(`kept.files = new Map([["/f.txt", Buffer.from("first")]]); kept.time = 1; kept.events = new vscode.EventEmitter();
      vscode.workspace.registerFileSystemProvider("mem", { onDidChangeFile: kept.events.event, watch: () => new vscode.Disposable(() => {}),
        stat: (uri) => { const f = kept.files.get(uri.path); if (!f) throw vscode.FileSystemError.FileNotFound(uri); return { type: 1, ctime: 0, mtime: kept.time, size: f.length }; },
        readFile: (uri) => kept.files.get(uri.path), writeFile: (uri, bytes) => { kept.time++; kept.files.set(uri.path, Buffer.from(bytes)); }, readDirectory: () => [], createDirectory() {}, delete() {}, rename() {} });
      await vscode.window.showTextDocument(vscode.Uri.parse("mem:/f.txt"));`);
    expect(text()).toBe("first");
    const file = textFiles.byUri("mem:/f.txt")!;
    file.model.setValue("second");
    await file.save();
    expect(await ext(`return kept.files.get("/f.txt").toString()`)).toBe("second");
    await ext(`kept.time++; kept.files.set("/f.txt", Buffer.from("third")); kept.events.fire([{ type: 1, uri: vscode.Uri.parse("mem:/f.txt") }])`);
    await vi.waitFor(() => expect(file.model.getValue()).toBe("third"));
  });

  it("are saved with what extensions change, and as untitled files where they say", async () => {
    await ext(`kept.will = vscode.workspace.onWillSaveTextDocument((e) => e.waitUntil(Promise.resolve([vscode.TextEdit.insert(new vscode.Position(0, 0), "saved " + e.reason + " ")])));`);
    await ext(`const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(args.b)); const edit = new vscode.WorkspaceEdit(); edit.insert(doc.uri, new vscode.Position(0, 0), "x"); await vscode.workspace.applyEdit(edit); await doc.save();`, { b: path("b.ts") });
    expect(await readFile(path("b.ts"), "utf8")).toBe("saved 1 xb\n");
    await ext("kept.will.dispose()");
    const untitled = await ext(`const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(args.n).with({ scheme: "untitled" })); const edit = new vscode.WorkspaceEdit(); edit.insert(doc.uri, new vscode.Position(0, 0), "new"); await vscode.workspace.applyEdit(edit); return [doc.isUntitled, doc.languageId, await doc.save()]`, { n: path("sub/n.ts") });
    expect(untitled).toEqual([true, "typescript", true]);
    expect(await readFile(path("sub/n.ts"), "utf8")).toBe("new");
  });
});

describe("files", () => {
  it("are found, and changes are heard of", async () => {
    await on("lib/x.js");
    await on("node_modules/y.js");
    const find = (args: string) => ext(`return (await vscode.workspace.findFiles(${args})).map((uri) => vscode.workspace.asRelativePath(uri)).sort()`);
    expect(await find(`"**/*.js"`)).toEqual(["lib/x.js", "node_modules/y.js"]);
    expect(await find(`"**/*.js", "**/node_modules/**"`)).toEqual(["lib/x.js"]);
    expect(await find(`new vscode.RelativePattern(vscode.workspace.workspaceFolders[0], "lib/*")`)).toEqual(["lib/x.js"]);
    expect(await find(`"**/*.js", null, 1`)).toHaveLength(1);
    await ext(`const w = vscode.workspace.createFileSystemWatcher("**/*.js"); w.onDidCreate((uri) => seen.push("created " + vscode.workspace.asRelativePath(uri))); w.onDidDelete((uri) => seen.push("deleted " + vscode.workspace.asRelativePath(uri)));`);
    for (const tell of world.watches.values()) tell([{ kind: "added", path: path("lib/z.js") }, { kind: "changed", path: path("lib/z.ts") }, { kind: "deleted", path: path("lib/x.js") }]);
    expect(await ext("return seen.splice(0)")).toEqual(["created lib/z.js", "deleted lib/x.js"]);
  });

  it("are moved with the changes that extensions make for that", async () => {
    await on("from.ts", "");
    await ext(
      `vscode.workspace.onWillRenameFiles((e) => { const edit = new vscode.WorkspaceEdit(); edit.insert(vscode.Uri.file(args.a), new vscode.Position(0, 0), "// " + vscode.workspace.asRelativePath(e.files[0].newUri) + "\\n"); e.waitUntil(Promise.resolve(edit)); });
       vscode.workspace.onDidRenameFiles((e) => seen.push(e.files.map((f) => vscode.workspace.asRelativePath(f.oldUri))));`,
      { a: path("a.ts") },
    );
    await moveFile(path("from.ts"), path("to/there.ts"));
    expect(existsSync(path("to/there.ts"))).toBe(true);
    // As in VS Code, it is the user who saves that.
    expect(await ext(`const d = await vscode.workspace.openTextDocument(args.a); return [d.lineAt(0).text, d.isDirty, await d.save()]`, { a: path("a.ts") })).toEqual(["// to/there.ts", true, true]);
    expect(await ext("return seen.splice(0)")).toEqual([["from.ts"]]);
  });

  it("get marks beside their names", async () => {
    await ext(`kept.marks = new vscode.EventEmitter(); kept.mark = "A"; kept.marking = vscode.window.registerFileDecorationProvider({ onDidChangeFileDecorations: kept.marks.event, provideFileDecoration: (uri) => uri.path.endsWith("a.ts") ? { badge: kept.mark, tooltip: "marked", propagate: true } : undefined });`);
    await vi.waitFor(() => expect(fileDecoration(path("a.ts"))).toMatchObject({ letter: "A", tooltip: "marked" }));
    expect(fileDecoration(folder, true)).toMatchObject({ bubble: true });
    await ext(`kept.mark = "B"; kept.marks.fire(vscode.Uri.file(args.a))`, { a: path("a.ts") });
    await vi.waitFor(() => expect(fileDecoration(path("a.ts"))?.letter).toBe("B"));
    await ext("kept.marking.dispose()");
    await settled();
    expect(fileDecoration(path("a.ts"))).toBeUndefined();
  });
});

describe("what the user sees and answers", () => {
  it("are messages, with and without a choice", async () => {
    const chosen = ext(`return vscode.window.showWarningMessage("Really?", { title: "Yes", own: 1 }, { title: "No" })`);
    await vi.waitFor(() => expect(notificationList.peek().at(-1)).toMatchObject({ message: "Really?", severity: "warning", source: "One" }));
    const notice = notificationList.peek().at(-1)!;
    notice.actions[0].run();
    expect(await chosen).toEqual({ title: "Yes", own: 1 });
    expect(await ext(`return (await vscode.window.showInformationMessage("Done")) === undefined`)).toBe(true);
    world.answers.push("Delete");
    expect(await ext(`return vscode.window.showErrorMessage("Delete it?", { modal: true, detail: "For good." }, "Delete")`)).toBe("Delete");
    expect(world.dialogs.at(-1)).toEqual({ message: "Delete it?\n\nFor good.", title: "Twominal Code", kind: "error", buttons: { OkCancelCustom: ["Delete", "Cancel"] } });
    world.answers.push("Cancel");
    expect(await ext(`return (await vscode.window.showErrorMessage("Delete it?", { modal: true }, "Delete")) ?? "none"`)).toBe("none");
  });

  it("are lists to pick from", async () => {
    const pick = ext(`return vscode.window.showQuickPick([{ label: "One", n: 1 }, { label: "More", kind: -1 }, { label: "Two", n: 2 }], { title: "Pick", placeHolder: "Which?" })`);
    await vi.waitFor(() => expect(currentQuickInput.peek()?.items.peek()).toHaveLength(2));
    const session = currentQuickInput.peek()!;
    expect([session.look!.peek().title, session.look!.peek().placeholder, session.items.peek()[1]!.separator]).toEqual(["Pick", "Which?", "More"]);
    session.onValueChange("tw");
    expect(session.items.peek().map(({ label }) => label)).toEqual(["Two"]);
    session.onAccept(session.items.peek()[0], { sideways: false });
    expect(await pick).toEqual({ label: "Two", n: 2 });
    expect(currentQuickInput.peek()).toBeUndefined();
  });

  it("are never answered by an extension for them (SEC-1)", async () => {
    const run = vi.fn();
    const command = registerCommand({ id: "test.allow", title: "Allow It", userOnly: true, run });
    startCommandsQuickAccess();
    const tries = (id: string) => ext("return vscode.commands.executeCommand(args.id).then(() => 'ran', (error) => error.message)", { id });
    expect(await tries("test.allow")).toContain("Only you can run the command 'test.allow'");
    followLink("command:test.allow", true);
    // Nor by way of the palette.
    quickInput.show(">Allow It");
    await vi.waitFor(() => expect(currentQuickInput.peek()?.items.peek()[0]?.label).toBe("Allow It"));
    expect(await tries("workbench.action.acceptSelectedQuickOpenItem")).toContain("Only you can run");
    expect(run).not.toHaveBeenCalled();
    // The user can, and an extension its own list.
    await executeCommand("workbench.action.acceptSelectedQuickOpenItem");
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    const pick = ext(`return vscode.window.showQuickPick(["One"])`);
    await vi.waitFor(() => expect(currentQuickInput.peek()?.items.peek()).toHaveLength(1));
    expect(await tries("workbench.action.acceptSelectedQuickOpenItem")).toBe("ran");
    expect(await pick).toBe("One");
    command.dispose();
  });

  it("are boxes to type in, with what is wrong about it", async () => {
    const name = ext(`return vscode.window.showInputBox({ prompt: "Name", value: "x", validateInput: (text) => (text.length < 3 ? "Too short" : undefined) })`);
    await vi.waitFor(() => expect(currentQuickInput.peek()?.validation.peek()).toBe("Too short"));
    const session = currentQuickInput.peek()!;
    session.onValueChange("long");
    await vi.waitFor(() => expect(session.validation.peek()).toBeUndefined());
    session.onAccept(undefined, { sideways: false });
    expect(await name).toBe("long");
  });

  it("are progress, the status bar and output", async () => {
    const working = ext(`return vscode.window.withProgress({ location: 15, title: "Work", cancellable: true }, (progress, token) => new Promise((done) => { progress.report({ message: "half", increment: 50 }); token.onCancellationRequested(() => done("stopped")); }))`);
    await vi.waitFor(() => expect(notificationList.peek().at(-1)).toMatchObject({ message: "Work: half", progress: 50 }));
    notificationList.peek().at(-1)!.actions[0].run();
    expect(await working).toBe("stopped");
    await vi.waitFor(() => expect(notificationList.peek().some(({ message }) => message.startsWith("Work"))).toBe(false));

    await ext(`kept.item = vscode.window.createStatusBarItem("id", vscode.StatusBarAlignment.Right, 5); Object.assign(kept.item, { text: "$(sync) Hi", tooltip: new vscode.MarkdownString("**Bold** [link](x)"), command: "run", color: new vscode.ThemeColor("errorForeground") }); kept.item.show(); kept.message = vscode.window.setStatusBarMessage("For now");`);
    await settled();
    expect(statusbarItems.peek().find(({ id }) => id.endsWith(".id"))).toMatchObject({ text: "$(sync) Hi", tooltip: { value: "**Bold** [link](x)" }, command: "run", alignment: "right", priority: 5, color: { id: "errorForeground" } });
    expect(statusMessage.peek()).toBe("For now");
    await ext("kept.item.dispose(); kept.message.dispose()");
    await settled();
    expect(statusbarItems.peek().some(({ id }) => id.endsWith(".id"))).toBe(false);
    expect(statusMessage.peek()).toBeUndefined();

    await ext(`kept.out = vscode.window.createOutputChannel("Mine"); kept.out.appendLine("a"); kept.out.append("b"); kept.out.appendLine("c");`);
    await settled();
    expect(outputChannels.peek().find(({ name }) => name === "Mine")!.lines.peek()).toEqual(["a", "bc"]);
    await ext("kept.out.dispose()");
    await settled();
    expect(outputChannels.peek().some(({ name }) => name === "Mine")).toBe(false);
  });
});

describe("the rest", () => {
  it("is settings, read and written in their layers", async () => {
    expect(await ext(`return [vscode.workspace.getConfiguration("my").get("level"), vscode.workspace.getConfiguration("editor").get("tabSize")]`)).toEqual([3, 4]);
    await ext(`vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("my") && seen.push(vscode.workspace.getConfiguration("my").get("level"))); await vscode.workspace.getConfiguration("my").update("level", 4); await vscode.workspace.getConfiguration().update("my.level", 5, true);`);
    expect(await ext("return seen.splice(0)")).toEqual([4]);
    expect(JSON.parse(await readFile(path(".vscode/settings.json"), "utf8"))).toEqual({ "my.level": 4 });
    // No telemetry, also if somebody turned it on (SEC-3).
    await configuration.update("telemetry.telemetryLevel", "all", "user");
    await configuration.update("my.level", 4, "workspace");
    expect(await ext(`const t = vscode.workspace.getConfiguration("telemetry"); return [t.get("telemetryLevel"), t.get("enableTelemetry"), t.inspect("telemetryLevel").globalValue ?? null, vscode.env.isTelemetryEnabled]`)).toEqual(["off", false, null, false]);
    await configuration.update("telemetry.telemetryLevel", undefined, "user");
    expect(await ext(`const i = vscode.workspace.getConfiguration("my").inspect("level"); await vscode.workspace.getConfiguration("my").update("level", undefined); return [i.globalValue, i.workspaceValue, vscode.workspace.getConfiguration("my").get("level")]`)).toEqual([5, 4, 5]);
  });

  it("is the theme, for which the app has a setting for each appearance", async () => {
    const theme = `vscode.workspace.getConfiguration("workbench").get("colorTheme")`;
    const before = await ext(`return ${theme}`);
    expect(before).toBe(activeTheme.peek().id);
    await ext(`kept.theme = vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("workbench.colorTheme") && seen.push(${theme}))`);
    const added = registerColorTheme({ ...activeTheme.peek(), id: "Other", label: "Other Theme" });
    await ext(`await vscode.workspace.getConfiguration("workbench").update("colorTheme", "Other", true)`);
    await vi.waitFor(async () => expect(await ext("return seen")).toContain("Other"));
    expect(activeTheme.peek().id).toBe("Other");
    expect(configuration.get("workbench.colorTheme")).toBeUndefined();
    await expect(ext(`await vscode.workspace.getConfiguration("workbench").update("colorTheme", "None", true)`)).rejects.toThrow("no theme 'None'");
    await ext(`await vscode.workspace.getConfiguration("workbench").update("colorTheme", args.before, true); kept.theme.dispose(); seen.length = 0;`, { before });
    expect(activeTheme.peek().id).toBe(before);
    added.dispose();
  });

  it("is the clipboard, links, secrets and the window", async () => {
    expect(await ext(`await vscode.env.clipboard.writeText("copied"); return vscode.env.clipboard.readText()`)).toBe("copied");
    expect(await ext(`return vscode.env.openExternal(vscode.Uri.parse("https://example.com/a b?x=1&y=%C3%BC#top"))`)).toBe(true);
    expect(world.opened).toEqual(["https://example.com/a%20b?x=1&y=%C3%BC#top"]);
    expect(await ext(`await context.secrets.store("token", "s"); const all = [await context.secrets.get("token"), await context.secrets.keys()]; await context.secrets.delete("token"); return [...all, (await context.secrets.get("token")) === undefined]`)).toEqual(["s", ["token"], true]);
    const [machine, shell, kind] = (await ext("return [vscode.env.machineId, vscode.env.shell, vscode.window.activeColorTheme.kind]")) as unknown[];
    expect(machine).toBe((await readFile(join(home, "data", "machine-id"), "utf8")).trim());
    expect([shell, [1, 2].includes(kind as number)]).toEqual(["/bin/sh", true]);
  });
});
