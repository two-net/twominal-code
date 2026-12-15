// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// The editors that extensions have for files (SRS EXT-9) with the real
// extension host and the real disk. Nothing loads their pages here.

import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { h, render } from "preact";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { removeFolder, temporaryFolder } from "../../../temporary.node";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { backups } from "../../../editor-core/backups";
import { monaco } from "../../../editor-core/monaco";
import { textFiles } from "../../../editor-core/textFiles";
import { executeCommand } from "../../commands";
import { configuration } from "../../config/configuration";
import { settingValue } from "../../config/settingValue";
import { otherDocuments, unsaved } from "../../editor/documents";
import { closeEntries, saveFile } from "../../editor/editorActions";
import { editors, inputDocument, inputName, isDirty, typeOf } from "../../editor/editors";
import { moveFile } from "../../files/fileOperations";
import { notificationList } from "../../notifications/notifications";
import { currentQuickInput } from "../../quickinput/quickinput";
import { restoreEditors } from "../../session/session";
import { restartExtensions } from "./hostService";
import { RestartNote } from "./RunningExtensions";

vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: async () => ({ popup: async () => undefined, close: async () => undefined }) } }));

let home: string;
let folder: string;
let opened: TestWindow;

const ext = async <T = unknown>(body: string, args: object = {}): Promise<T> => JSON.parse((await opened.run("run", `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder, ...args })) as string) as T;
const seen = <T = unknown[]>() => ext<T>("return seen.splice(0)");
const settled = { timeout: 20_000, interval: 20 };
const at = (name: string) => join(folder, name);
const tabs = () => editors.groups.value.map((group) => group.editors.value.map(({ input }) => `${inputName(input)}${isDirty(input) ? "*" : ""} ${typeOf(input)}`));
const tabsAre = (...groups: string[][]) => vi.waitFor(() => expect(tabs()).toEqual(groups), settled);
/** An extension shows the file in an editor. */
const shows = (name: string) => vi.waitFor(async () => expect(await ext(`return !!kept.panels[args.name]`, { name })).toBe(true), settled);
const edit = (name: string, text: string) => ext(`kept.edit(args.name, args.text)`, { name, text });
const value = (name: string) => ext<string>(`return kept.documents[args.name]?.text`, { name });
const onDisk = (name: string) => readFile(at(name), "utf8");

const PROGRAM = `${RUNNER}
  const { readFile, writeFile } = require("node:fs/promises");
  const { basename } = require("node:path");
  const activate = exports.activate;
  kept.panels = {};
  kept.documents = {};
  const show = (document, panel) => {
    const name = basename(document.uri.path);
    seen.push(["shows", name, panel.viewType, panel.title, panel.active]);
    kept.panels[name] = panel;
    panel.webview.options = { enableScripts: true };
    panel.webview.html = "<p>" + name + "</p>";
    panel.onDidDispose(() => { seen.push(["closes", name]); if (kept.panels[name] === panel) delete kept.panels[name]; });
  };
  const changes = new vscode.EventEmitter();
  // A document with one text in it, that remembers what was done.
  kept.edit = (name, text) => {
    const document = kept.documents[name];
    const before = document.text;
    document.text = text;
    changes.fire({ document, label: "Write", undo: () => void (document.text = before), redo: () => void (document.text = text) });
  };
  kept.change = (name, text) => { kept.documents[name].text = text; changes.fire({ document: kept.documents[name] }); };
  const provider = {
    onDidChangeCustomDocument: changes.event,
    async openCustomDocument(uri, { backupId, untitledDocumentData }) {
      const name = basename(uri.path);
      const text = untitledDocumentData ? Buffer.from(untitledDocumentData).toString() : await readFile(backupId ? vscode.Uri.parse(backupId).fsPath : uri.fsPath, "utf8");
      seen.push(["opens", name, !!backupId]);
      return (kept.documents[name] = { uri, text, dispose: () => { seen.push(["drops", name]); delete kept.documents[name]; } });
    },
    resolveCustomEditor: show,
    async saveCustomDocument(document) { if (kept.refuse) throw new Error("The disk is full."); await writeFile(document.uri.fsPath, document.text); },
    saveCustomDocumentAs: (document, to) => writeFile(to.fsPath, document.text),
    async revertCustomDocument(document) { document.text = await readFile(document.uri.fsPath, "utf8"); },
    async backupCustomDocument(document, { destination }) {
      await writeFile(destination.fsPath, document.text);
      return { id: destination.toString(), delete: () => require("node:fs/promises").rm(destination.fsPath, { force: true }) };
    },
  };
  exports.activate = (context) => {
    activate(context);
    vscode.window.registerCustomEditorProvider("box.text", { resolveCustomTextEditor: show }, { supportsMultipleEditorsPerDocument: true });
    vscode.window.registerCustomEditorProvider("box.bytes", provider);
    vscode.window.registerCustomEditorProvider("box.look", { openCustomDocument: provider.openCustomDocument, resolveCustomEditor: show });
    vscode.window.registerCustomEditorProvider("box.broken", { openCustomDocument() { throw new Error("This is no picture."); }, resolveCustomEditor() {} });
  };`;

beforeAll(async () => {
  home = await temporaryFolder("editors");
  folder = join(home, "project");
  const editor = (viewType: string, pattern: string, priority?: string) => ({ viewType: `box.${viewType}`, displayName: `Box ${viewType}`, selector: [{ filenamePattern: pattern }], priority });
  const manifest = { activationEvents: ["*"], contributes: { customEditors: [editor("text", "*.box"), editor("bytes", "*.BYTES"), editor("look", "**/look/*"), editor("broken", "*.broken"), editor("option", "*.box", "option"), editor("first", "*.both"), editor("second", "*.both")] } };
  const { path } = await makeExtension(join(home, "extensions"), "box", { manifest, files: { "extension.js": PROGRAM } });
  await writeFiles(folder, { "a.txt": "a" });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(path)], settings: { "files.hotExit": "onExit" }, launch: launchHost });
  await vi.waitFor(() => ext(""), settled);
}, 60_000);

afterAll(async () => {
  await opened?.dispose();
  await removeFolder(home);
});

beforeEach(async () => {
  world.answers = ["Don't Save", "Don't Save"];
  for (const group of editors.groups.value) await closeEntries(group, [...group.editors.value]);
  for (const group of editors.groups.value.slice(1)) editors.removeGroup(group);
  Object.assign(world, { answers: [], dialogs: [] });
  await writeFiles(folder, { "one.box": "one", "two.box": "two", "one.bytes": "one", "two.bytes": "two", "look/it": "look", "no.broken": "no" });
  // The test before may have left a host that is only just starting.
  await vi.waitFor(() => ext("kept.refuse = false; seen.length = 0;"), settled);
});

describe("an editor for a text (EXT-9)", () => {
  it("opens the file, and edits the text that text editors have as well", async () => {
    await editors.openFile(at("one.box"));
    await shows("one.box");
    expect(await seen()).toEqual([["shows", "one.box", "box.text", "one.box", true]]);
    expect(tabs()).toEqual([["one.box box.text"]]);
    expect(await ext(`const { input } = vscode.window.tabGroups.activeTabGroup.activeTab; return [input instanceof vscode.TabInputCustom, input.viewType, input.uri.fsPath]`)).toEqual([true, "box.text", at("one.box")]);

    await ext(`const edit = new vscode.WorkspaceEdit(); edit.insert(vscode.Uri.file(args.path), new vscode.Position(0, 0), "this "); await vscode.workspace.applyEdit(edit)`, { path: at("one.box") });
    await tabsAre(["one.box* box.text"]);
    // Changes make it stay.
    expect(editors.activeEntry.value!.preview).toBe(false);
    await executeCommand("undo");
    await executeCommand("workbench.action.files.save");
    await ext(`const document = await vscode.workspace.openTextDocument(args.path); const edit = new vscode.WorkspaceEdit(); edit.insert(document.uri, new vscode.Position(0, 0), "that "); await vscode.workspace.applyEdit(edit)`, { path: at("one.box") });
    await tabsAre(["one.box* box.text"]);
    await executeCommand("workbench.action.files.save");
    await tabsAre(["one.box box.text"]);
    expect(await onDisk("one.box")).toContain("that ");
  });

  it("opens in a second group, with the same text", async () => {
    await editors.openFile(at("one.box"));
    await shows("one.box");
    editors.splitGroup(editors.activeGroup.value, "right");
    await vi.waitFor(async () => expect(await seen()).toContainEqual(["shows", "one.box", "box.text", "one.box", true]), settled);
    const [first, second] = editors.groups.value.map((group) => group.active.value!.input);
    expect(first).not.toBe(second);
    await vi.waitFor(() => expect(inputDocument(second!)).toBe(inputDocument(first!)), settled);
  });

  it("gives way to the text editor, and comes back", async () => {
    await editors.openFile(at("one.box"));
    await shows("one.box");
    await executeCommand("workbench.action.reopenTextEditor");
    expect(tabs()).toEqual([["one.box default"]]);
    await vi.waitFor(async () => expect(await seen()).toContainEqual(["closes", "one.box"]), settled);
    await executeCommand("workbench.action.reopenWithEditor", "box.text");
    await shows("one.box");
    expect(tabs()).toEqual([["one.box box.text"]]);
    // Opening it once more shows what is there.
    await editors.openFile(at("one.box"));
    expect(tabs()).toEqual([["one.box box.text"]]);
  });

  it("is the one that was asked for", async () => {
    await ext(`await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(args.path), "default")`, { path: at("one.box") });
    expect(tabs()).toEqual([["one.box default"]]);
    await ext(`await vscode.commands.executeCommand("vscode.openWith", vscode.Uri.file(args.path), "box.text", { viewColumn: vscode.ViewColumn.Two, preview: false })`, { path: at("one.box") });
    expect(tabs()).toEqual([["one.box default"], ["one.box box.text"]]);
  });

  it("follows the setting", async () => {
    await configuration.update("workbench.editorAssociations", { "*.box": "default", "two.box": "box.text", "*.txt": "box.text" });
    for (const name of ["one.box", "two.box", "a.txt"]) await editors.openFile(at(name), { preview: false });
    expect(tabs()).toEqual([["one.box default", "two.box box.text", "a.txt box.text"]]);
    await configuration.update("workbench.editorAssociations", undefined);
  });
});

describe("the choice of an editor", () => {
  const choose = async (label: string) => {
    const { items, onAccept } = await vi.waitFor(() => {
      const input = currentQuickInput.value;
      if (!input || input.busy.value || !input.items.value.some((item) => item.label === label)) throw new Error(`There is no ${label}.`);
      return input;
    }, settled);
    const labels = items.value.map((item) => [item.label, item.description].filter(Boolean).join(": "));
    onAccept(items.value.find((item) => item.label === label)!, { sideways: false });
    return labels;
  };

  it("is in a list, for once or for all such files", async () => {
    const once = executeCommand("explorer.openWith", at("one.box"));
    expect(await choose("Box option")).toEqual(["Box text: Default", "Box option", "Text Editor", "Configure default editor for '*.box'..."]);
    await once;
    expect(tabs()).toEqual([["one.box box.option"]]);

    const always = executeCommand("workbench.action.reopenWithEditor");
    expect(await choose("Configure default editor for '*.box'...")).toEqual(["Box text: Default", "Box option: Active", "Text Editor", "Configure default editor for '*.box'..."]);
    await choose("Text Editor");
    await always;
    expect(tabs()).toEqual([["one.box default"]]);
    expect(settingValue("workbench.editorAssociations", {})).toEqual({ "*.box": "default" });
    await editors.openFile(at("two.box"), { preview: false });
    expect(tabs()).toEqual([["one.box default", "two.box default"]]);
    await configuration.update("workbench.editorAssociations", undefined);
  });

  it("is the user's if several want to be the usual one, which is said once", async () => {
    await writeFiles(folder, { "a.both": "a", "b.both": "b" });
    const said = () => notificationList.value.filter(({ message }) => message.includes("are all default editors"));
    for (const name of ["a.both", "b.both"]) await editors.openFile(at(name), { preview: false });
    expect(tabs()).toEqual([["a.both box.first", "b.both box.first"]]);
    expect(said().map(({ message, actions }) => [message, actions.map(({ label }) => label)])).toEqual([["“Box first”, “Box second” are all default editors for '*.both'.", ["Keep “Box first”", "Choose..."]]]);
    const choosing = said()[0]!.actions[1]!.run();
    await choose("Box second");
    await choosing;
    expect(settingValue("workbench.editorAssociations", {})).toEqual({ "*.both": "box.second" });
    await configuration.update("workbench.editorAssociations", undefined);
  });
});

describe("an editor with documents of its own", () => {
  const open = async (name = "one.bytes") => {
    await editors.openFile(at(name));
    await shows(name);
    return editors.activeEntry.value!;
  };
  const isKept = () => vi.waitFor(() => expect([...world.backups.keys()]).toEqual([`custom:box.bytes:${monaco.Uri.file(at("one.bytes"))}`]), settled);

  it("saves, undoes and redoes", async () => {
    const { input } = await open();
    await edit("one.bytes", "1");
    await tabsAre(["one.bytes* box.bytes"]);
    await edit("one.bytes", "2");
    const { webview } = input as unknown as { webview: { history: { undo(): Promise<void>; redo(): Promise<void> } } };
    await vi.waitFor(async () => expect(await value("one.bytes")).toBe("2"), settled);
    await webview.history.undo();
    expect(await value("one.bytes")).toBe("1");
    await webview.history.redo();
    expect(await value("one.bytes")).toBe("2");
    await executeCommand("workbench.action.files.save");
    expect(await onDisk("one.bytes")).toBe("2");
    await tabsAre(["one.bytes box.bytes"]);
    // Back from what was saved is a change too, and back to it is none.
    await webview.history.undo();
    await tabsAre(["one.bytes* box.bytes"]);
    await webview.history.redo();
    await tabsAre(["one.bytes box.bytes"]);
  });

  it("says why it was not saved, and keeps the changes", async () => {
    await open();
    await edit("one.bytes", "1");
    await tabsAre(["one.bytes* box.bytes"]);
    await ext("kept.refuse = true");
    expect(await saveFile(unsaved.value[0]!)).toBe(false);
    expect(notificationList.value.map(({ message }) => message).join()).toContain("Failed to save 'one.bytes': The disk is full.");
    expect(tabs()).toEqual([["one.bytes* box.bytes"]]);
  });

  it("drops the changes", async () => {
    await open();
    await ext(`kept.change("one.bytes", "1")`);
    await tabsAre(["one.bytes* box.bytes"]);
    world.answers = ["Revert", "Revert"];
    await executeCommand("workbench.action.files.revert");
    await tabsAre(["one.bytes box.bytes"]);
    expect(await value("one.bytes")).toBe("one");
  });

  it("asks before it closes with changes", async () => {
    const entry = await open();
    await edit("one.bytes", "1");
    await tabsAre(["one.bytes* box.bytes"]);
    world.answers = ["Cancel"];
    expect(await closeEntries(editors.activeGroup.value, [entry])).toBe(false);
    world.answers = ["Save"];
    expect(await closeEntries(editors.activeGroup.value, [entry])).toBe(true);
    expect(await onDisk("one.bytes")).toBe("1");
    await vi.waitFor(async () => expect(await seen()).toContainEqual(["drops", "one.bytes"]), settled);
  });

  it("goes on with the file it is saved as", async () => {
    await open();
    await edit("one.bytes", "1");
    await tabsAre(["one.bytes* box.bytes"]);
    world.answers = [at("new.bytes")];
    await executeCommand("workbench.action.files.saveAs");
    await tabsAre(["new.bytes box.bytes"]);
    expect([await onDisk("one.bytes"), await onDisk("new.bytes")]).toEqual(["one", "1"]);
    await shows("new.bytes");
  });

  it("goes with its file, changes and all", async () => {
    await open();
    await edit("one.bytes", "1");
    await tabsAre(["one.bytes* box.bytes"]);
    await moveFile(at("one.bytes"), at("moved.bytes"));
    await tabsAre(["moved.bytes* box.bytes"]);
    await shows("moved.bytes");
    expect(await value("moved.bytes")).toBe("1");
    await executeCommand("workbench.action.files.save");
    await tabsAre(["moved.bytes box.bytes"]);
    expect(await onDisk("moved.bytes")).toBe("1");
  });

  it("is kept safe, and is back after the host was started again", async () => {
    await open();
    await edit("one.bytes", "1");
    await isKept();
    await edit("one.bytes", "2");
    await restartExtensions();
    await vi.waitFor(() => ext(""), settled);
    await shows("one.bytes");
    expect(await value("one.bytes")).toBe("2");
    expect(tabs()).toEqual([["one.bytes* box.bytes"]]);
    await executeCommand("workbench.action.files.save");
    expect(await onDisk("one.bytes")).toBe("2");
    await vi.waitFor(() => expect(world.backups.size).toBe(0), settled);
    // Nothing of it is left, also where the extension had it.
    const stores = async () => (await readdir(join(home, "data"), { recursive: true })).filter((path) => /backups[\\/]./.test(path));
    await vi.waitFor(async () => expect(await stores()).toEqual([]), settled);
  });

  /** A host that was killed had no time to delete the copies that it did not need any more. */
  const sweep = async () => {
    const data = join(home, "data");
    for (const path of await readdir(data, { recursive: true })) if (/backups[\\/]./.test(path)) await rm(join(data, path), { force: true });
  };

  it("has what was in the last backup after its host was killed, and says that the rest is lost (REL-2)", async () => {
    await open();
    await edit("one.bytes", "1");
    await isKept();
    // Nothing of this is in a backup when the host ends.
    await edit("one.bytes", "2");
    notificationList.value = [];
    const before = opened.host();
    await before!.dispose();
    await vi.waitFor(() => expect(opened.host()).not.toBe(before), settled);
    await vi.waitFor(() => ext(""), settled);
    await shows("one.bytes");
    expect([await value("one.bytes"), tabs()]).toEqual(["1", [["one.bytes* box.bytes"]]]);
    const said = notificationList.value.map(({ message }) => message);
    expect(said).toContain("The last changes to one.bytes were lost, as the extension host ended.");
    expect(said.filter((text) => text.includes("has been started again"))).toHaveLength(1);

    // With all of it in a backup, nothing is lost.
    await edit("one.bytes", "3");
    await otherDocuments.flush();
    notificationList.value = [];
    await opened.host()!.dispose();
    await vi.waitFor(async () => expect(await value("one.bytes")).toBe("3"), settled);
    expect(notificationList.value.filter(({ message }) => message.includes("were lost"))).toEqual([]);
    await restartExtensions();
    await sweep();
  });

  it("is there with its changes when a host that crashed too often is started by the user (REL-2)", async () => {
    await editors.openFile(at("two.box"), { preview: false });
    await shows("two.box");
    await open();
    await edit("one.bytes", "1");
    await isKept();
    for (let i = 0; i < 3; i++) {
      await vi.waitFor(() => ext(""), settled);
      await opened.host()!.dispose();
    }
    await vi.waitFor(() => expect(opened.extensionHost.state.value).toBe("failed"), settled);
    expect(opened.extensionHost.run).toBeUndefined();
    // The window and its texts do not need it.
    const file = textFiles.get(at("two.box"))!;
    file.model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "this " }]);
    await saveFile(file);
    expect(await onDisk("two.box")).toBe("this two");
    await tabsAre(["two.box box.text", "one.bytes* box.bytes"]);
    // Also where no notification says it any more.
    const note = document.createElement("div");
    render(h(RestartNote, {}), note);
    expect(note.textContent).toContain("Extensions have stopped");
    note.querySelector("button")!.click();
    await vi.waitFor(() => ext(""), settled);
    await vi.waitFor(() => expect(note.textContent).toBe(""), settled);
    render(null, note);
    await shows("one.bytes");
    expect(await value("one.bytes")).toBe("1");
    await sweep();
  });

  it("is kept for the time when its extension is there again", async () => {
    const key = "custom:gone.editor:file:///x/picture.gone";
    const editor = { type: "customEditor", data: { type: "gone.editor", extension: "gone.gone", resource: "file:///x/picture.gone", text: false } };
    world.backups.set(key, { key, meta: { document: { id: "x", editor } }, content: "" });
    notificationList.value = [];
    await restoreEditors(undefined);
    const [notice] = notificationList.value;
    expect(notice!.message).toContain("The unsaved changes to picture.gone are kept");
    expect(world.backups.has(key)).toBe(true);
    await notice!.actions[0]!.run();
    expect(world.backups.has(key)).toBe(false);
  });

  it("is back with its changes after the app ended", async () => {
    const entry = await open();
    await edit("one.bytes", "1");
    await isKept();
    const kept = [...world.backups.values()];
    const layout = editors.serialize();
    const [copy] = (await readdir(join(home, "data"), { recursive: true })).filter((path) => /backups[\\/]./.test(path));
    const text = await readFile(join(home, "data", copy!), "utf8");
    expect(text).toBe("1");
    world.answers = ["Don't Save"];
    await closeEntries(editors.activeGroup.value, [entry]);
    expect(world.backups.size).toBe(0);
    // The host removes the copy at the same time as the document.
    const dropped = async () => {
      await vi.waitFor(async () => expect(await seen()).toContainEqual(["drops", "one.bytes"]), settled);
      await vi.waitFor(async () => expect(await readdir(join(home, "data", copy!, ".."))).toEqual([]), settled);
    };
    await dropped();

    // As it was when the app ended; without a layout, it opens by itself.
    for (const editorsThen of [layout, undefined]) {
      await writeFile(join(home, "data", copy!), text);
      world.backups = new Map(kept.map((backup) => [backup.key, backup]));
      await restoreEditors({ version: 1, editors: editorsThen } as never);
      expect(tabs()).toEqual([["one.bytes* box.bytes"]]);
      await shows("one.bytes");
      expect(await seen()).toContainEqual(["opens", "one.bytes", true]);
      expect(await value("one.bytes")).toBe("1");
      world.answers = ["Don't Save"];
      await closeEntries(editors.activeGroup.value, [...editors.activeGroup.value.editors.value]);
      await dropped();
    }
    expect(backups.others.size).toBe(0);
  });

  it("saves by itself, if that is wanted", async () => {
    await configuration.update("files.autoSave", "afterDelay");
    await configuration.update("files.autoSaveDelay", 10);
    await open();
    await edit("one.bytes", "1");
    await vi.waitFor(async () => expect(await onDisk("one.bytes")).toBe("1"), settled);
    await tabsAre(["one.bytes box.bytes"]);
    await configuration.update("files.autoSave", undefined);
    await configuration.update("files.autoSaveDelay", undefined);
  });

  it("only looks at a file, and copies it", async () => {
    await editors.openFile(at("look/it"));
    await shows("it");
    expect(tabs()).toEqual([["it box.look"]]);
    world.answers = [at("copy")];
    await executeCommand("workbench.action.files.saveAs");
    await vi.waitFor(async () => expect(await onDisk("copy")).toBe("look"), settled);
  });

  it("says why it cannot show a file, and offers the usual editor", async () => {
    await editors.openFile(at("no.broken"));
    const button = await vi.waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>(".editor-placeholder button");
      if (!found) throw new Error("It says nothing.");
      return found;
    }, settled);
    expect(button.closest(".editor-placeholder")!.textContent).toContain("This is no picture.");
    button.click();
    await tabsAre(["no.broken default"]);
  });
});

it("leaves nothing behind", () => {
  expect([otherDocuments.all.value.length, textFiles.files.value.filter((file) => file.dirty.value).length]).toEqual([expect.any(Number), 0]);
});
