// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Notebooks (SRS EXT-15) with the real extension host and the real disk.

import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { monaco } from "../../../editor-core/monaco";
import { otherDocuments, unsaved } from "../../editor/documents";
import { closeEntries, saveFile } from "../../editor/editorActions";
import { editors, inputDocument, isDirty } from "../../editor/editors";
import { interrupt, kernelOf, kernelsFor, runCells } from "../../notebook/kernels";
import { Notebook } from "../../notebook/notebookFile";
import { NotebookInput } from "../../notebook/notebookInput";
import { notebooks } from "../../notebook/notebooks";
import { currentQuickInput } from "../../quickinput/quickinput";

vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: async () => ({ popup: async () => undefined, close: async () => undefined }) } }));

let home: string;
let folder: string;
let opened: TestWindow;
let heardFirst: unknown[];

const ext = async <T = unknown>(body: string, args: object = {}): Promise<T> => JSON.parse((await opened.run("run", `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder, ...args })) as string) as T;
const seen = <T = unknown[]>() => ext<T>("return seen.splice(0)");
const settled = { timeout: 20_000, interval: 20 };
const at = (name: string) => join(folder, name);
const onDisk = async (name: string) => JSON.parse(await readFile(at(name), "utf8")) as unknown;
/** Opens a file in its editor, and gives the notebook. */
const open = async (name: string): Promise<Notebook> => {
  const { input } = await editors.openFile(at(name), { preview: false });
  expect(input).toBeInstanceOf(NotebookInput);
  const view = await (input as NotebookInput).open();
  expect((input as NotebookInput).problem.value).toBeUndefined();
  return view!.notebook;
};
const type = (notebook: Notebook, cell: number, text: string) => notebook.cells.peek()[cell]!.model.setValue(text);
/** The API's notebook. */
const theirs = (name: string) => ext<{ cells: unknown[]; dirty: boolean; version: number } | null>(`
  const found = vscode.workspace.notebookDocuments.find(({ uri }) => uri.path.endsWith(args.name));
  return found && { dirty: found.isDirty, version: found.version, cells: found.getCells().map((cell) => [cell.index, cell.kind, cell.document.languageId, cell.document.getText(), cell.metadata, cell.outputs.map(({ items }) => items.map(({ mime, data }) => mime + " " + Buffer.from(data).toString()))]) };`, { name });

const PROGRAM = `${RUNNER}
  const activate = exports.activate;
  const toCell = ({ kind = 2, text, language = "tlang", metadata, outputs = [], order }) => {
    const cell = new vscode.NotebookCellData(kind, text, language);
    cell.metadata = metadata;
    cell.outputs = outputs.map((one) => new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.text(one, "text/plain")]));
    if (order) cell.executionSummary = { executionOrder: order };
    return cell;
  };
  kept.waits = undefined;
  exports.activate = (context) => {
    activate(context);
    vscode.workspace.registerNotebookSerializer("test-nb", {
      deserializeNotebook(bytes) {
        const text = Buffer.from(bytes).toString();
        if (text.startsWith("broken")) throw new Error("This is no notebook.");
        const { cells, metadata } = text ? JSON.parse(text) : { cells: [] };
        const data = new vscode.NotebookData(cells.map(toCell));
        data.metadata = metadata;
        return data;
      },
      async serializeNotebook(data) {
        await kept.waits;
        return Buffer.from(JSON.stringify({
          cells: data.cells.map(({ kind, value, languageId, metadata, outputs, executionSummary }) => ({ kind, text: value, language: languageId, metadata, outputs: (outputs ?? []).map(({ items }) => Buffer.from(items[0].data).toString()), order: executionSummary?.executionOrder })),
          metadata: data.metadata,
        }));
      },
    }, { transientCellMetadata: { fold: true } });
    const { workspace } = vscode;
    const name = (uri) => uri.path.split("/").at(-1);
    workspace.onDidOpenNotebookDocument(({ uri }) => seen.push(["opened", name(uri)]));
    workspace.onDidCloseNotebookDocument(({ uri }) => seen.push(["closed", name(uri)]));
    workspace.onDidSaveNotebookDocument(({ uri }) => seen.push(["saved", name(uri)]));
    workspace.onDidChangeNotebookDocument(({ notebook, metadata, contentChanges, cellChanges }) => seen.push(["changed", metadata, contentChanges.map(({ range, addedCells, removedCells }) => [range.start, range.end, addedCells.map(({ document }) => document.getText()), removedCells.map(({ document }) => document.getText())]), cellChanges.map(({ cell, document, ...rest }) => [cell.index, document && "text", ...Object.keys(rest).filter((key) => rest[key] !== undefined)])]));
  };`;

const cell = (text: string, more: object = {}) => ({ kind: 2, text, language: "tlang", outputs: [], ...more });

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-notebooks-")));
  folder = join(home, "work");
  const file = (...cells: object[]) => JSON.stringify({ cells, metadata: { by: "Ada" } });
  await writeFiles(folder, {
    "one.tnb": file(cell("a = 1"), { kind: 1, text: "# Title", language: "markdown" }, cell("b = 2", { outputs: ["2"], order: 3 })),
    "two.tnb": file(cell("x")),
    "three.tnb": file(cell("x"), cell("y")),
    "broken.tnb": "broken",
    "run.tnb": file(cell("1"), cell("2"), cell("other", { language: "plaintext" })),
    "left.out.tnb": "{}",
  });
  const maker = await makeExtension(join(home, "extensions"), "maker", {
    manifest: {
      activationEvents: ["onNotebook:test-nb"],
      contributes: {
        languages: [{ id: "tlang", extensions: [".tl"] }],
        notebooks: [{ type: "test-nb", displayName: "Test Notebook", selector: [{ filenamePattern: "*.tnb", excludeFileNamePattern: "*.out.tnb" }] }],
      },
    },
    files: { "extension.js": PROGRAM },
  });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(maker.path)], launch: launchHost });
  // Nothing else starts the extension.
  await open("one.tnb");
  heardFirst = await seen();
}, 60_000);
afterAll(async () => {
  await opened.dispose();
  await rm(home, { recursive: true, force: true });
});
beforeEach(async () => void (await seen()));

describe("the file of a notebook", () => {
  it("is read by the extension, which then knows the notebook", async () => {
    const notebook = await open("one.tnb");
    expect(notebook.cells.peek().map(({ kind, language, model, summary }) => [kind, language.peek(), model.getValue(), summary.peek()?.executionOrder])).toEqual([[2, "tlang", "a = 1", undefined], [1, "markdown", "# Title", undefined], [2, "tlang", "b = 2", 3]]);
    expect(await theirs("one.tnb")).toEqual({ dirty: false, version: expect.any(Number), cells: [[0, 2, "tlang", "a = 1", {}, []], [1, 1, "markdown", "# Title", {}, []], [2, 2, "tlang", "b = 2", {}, [["text/plain 2"]]]] });
    expect(heardFirst).toEqual([["opened", "one.tnb"]]);
  });

  it("has its cells changed as texts, and is saved again", async () => {
    const notebook = await open("one.tnb");
    type(notebook, 0, "a = 10");
    expect(notebook.dirty.value).toBe(true);
    await vi.waitFor(async () => expect((await theirs("one.tnb"))!.cells[0]).toEqual([0, 2, "tlang", "a = 10", {}, []]), settled);
    expect((await theirs("one.tnb"))!.dirty).toBe(true);
    expect(await seen()).toEqual([["changed", null, [], [[0, "text"]]]]);
    expect(await saveFile(notebook)).toBe(true);
    expect([notebook.dirty.value, ((await onDisk("one.tnb")) as { cells: { text: string }[] }).cells.map(({ text }) => text)]).toEqual([false, ["a = 10", "# Title", "b = 2"]]);
    await vi.waitFor(async () => expect(await seen()).toContainEqual(["saved", "one.tnb"]), settled);
    expect((await theirs("one.tnb"))!.dirty).toBe(false);
  });

  it("is told of cells that come, go and move, which stay what they are", async () => {
    const notebook = await open("three.tnb");
    await seen();
    await ext(`kept.cell = vscode.workspace.notebookDocuments.find(({ uri }) => uri.path.endsWith("three.tnb")).cellAt(0)`);
    notebook.move(0, 1, 2);
    await vi.waitFor(async () => expect(await ext(`return [kept.cell.index, kept.cell.document.isClosed, kept.cell.document.getText(), kept.cell === kept.cell.notebook.cellAt(1)]`)).toEqual([1, false, "x", true]), settled);
    expect(await seen()).toEqual([["changed", null, [[0, 1, [], ["x"]], [1, 1, ["x"], []]], []]]);
    notebook.replace(1, 1, []);
    await vi.waitFor(async () => expect(await ext(`return [kept.cell.document.isClosed, kept.cell.index]`)).toEqual([true, -1]), settled);
    // Undone, the same text is open again.
    notebook.undo();
    await vi.waitFor(async () => expect((await theirs("three.tnb"))!.cells.length).toBe(2), settled);
    notebook.undo();
    expect(notebook.dirty.value).toBe(false);
  });

  it("is kept back from writing over what another program has written", async () => {
    const notebook = await open("two.tnb");
    type(notebook, 0, "mine");
    await writeFile(at("two.tnb"), JSON.stringify({ cells: [cell("theirs, and longer")] }));
    world.answers = [];
    const saving = saveFile(notebook);
    await saving.catch(() => undefined);
    expect([notebook.dirty.value, ((await onDisk("two.tnb")) as { cells: { text: string }[] }).cells[0]!.text]).toEqual([true, "theirs, and longer"]);
    await notebook.revert();
    expect([notebook.dirty.value, notebook.cells.peek()[0]!.model.getValue()]).toEqual([false, "theirs, and longer"]);
  });

  it("is read again when another program has written it", async () => {
    const notebook = await open("two.tnb");
    const first = notebook.cells.peek()[0];
    await writeFile(at("two.tnb"), JSON.stringify({ cells: [cell("theirs, and longer"), cell("more")] }));
    await notebook.diskChanged();
    expect([notebook.cells.peek().length, notebook.cells.peek()[0] === first, notebook.dirty.value]).toEqual([2, true, false]);
    await vi.waitFor(async () => expect((await theirs("two.tnb"))!.cells.length).toBe(2), settled);
  });

  it("says why it cannot be read", async () => {
    const { input } = await editors.openFile(at("broken.tnb"), { preview: false });
    expect(await (input as NotebookInput).open()).toBeUndefined();
    expect((input as NotebookInput).problem.value).toContain("This is no notebook.");
  });

  it("can be one that the extension leaves to others", async () => {
    const { input } = await editors.openFile(at("left.out.tnb"), { preview: false });
    expect(input.kind).toBe("text");
  });

  it("is let go of with its last tab", async () => {
    const notebook = await open("two.tnb");
    const [group] = editors.groups.peek();
    await closeEntries(group!, group!.editors.peek().filter(({ input }) => inputDocument(input) === notebook));
    expect(notebooks.get(notebook.resource)).toBeUndefined();
    await vi.waitFor(async () => expect(await seen()).toContainEqual(["closed", "two.tnb"]), settled);
  });

  it("is in a backup until its file is written (REL-1)", async () => {
    const notebook = await open("two.tnb");
    const { fs_write, backup_write, backup_delete } = world.handlers;
    const steps: string[] = [];
    const noted = (name: string, run: typeof fs_write) => (call: never) => (steps.push(name), run!(call));
    Object.assign(world.handlers, { fs_write: noted("write", fs_write), backup_write: noted("back up", backup_write), backup_delete: noted("delete backup", backup_delete) });
    const before = notebook.cells.peek()[0]!.model.getValue();
    for (const text of ["saved", before]) {
      type(notebook, 0, text);
      await notebook.save();
      await otherDocuments.flush();
    }
    Object.assign(world.handlers, { fs_write, backup_write, backup_delete });
    expect(steps).toEqual(["back up", "write", "delete backup", "back up", "write", "delete backup"]);
  });

  it("has what is not saved kept safe, and comes back with it", async () => {
    const notebook = await open("two.tnb");
    type(notebook, 0, "not saved");
    await otherDocuments.flush();
    const kept = [...world.backups.values()].find(({ key }) => key === notebook.key) as { content: string } | undefined;
    expect(kept?.content).toContain("not saved");
    const again = Notebook.fromBackup(notebook.resource, notebook.type, notebook.extension, kept!.content);
    expect([again.dirty.value, again.cells.peek()[0]!.model.getValue()]).toEqual([true, "not saved"]);
    again.dispose();
    await notebook.revert();
  });
});

describe("what extensions do with notebooks", () => {
  it("makes new ones, and changes them", async () => {
    await ext(`
      kept.made = await vscode.workspace.openNotebookDocument("test-nb", new vscode.NotebookData([new vscode.NotebookCellData(2, "one", "tlang")]));
      const edit = new vscode.WorkspaceEdit();
      edit.set(kept.made.uri, [
        vscode.NotebookEdit.insertCells(1, [new vscode.NotebookCellData(1, "two", "markdown")]),
        vscode.NotebookEdit.updateCellMetadata(0, { tags: ["x"] }),
        vscode.NotebookEdit.updateNotebookMetadata({ title: "New" }),
      ]);
      edit.insert(kept.made.cellAt(0).document.uri, new vscode.Position(0, 3), "!");
      seen.push(await vscode.workspace.applyEdit(edit));
    `);
    const address = await ext<string>("return kept.made.uri.toString()");
    const notebook = notebooks.get(monaco.Uri.parse(address))!;
    expect([notebook.isUntitled, notebook.name.value, notebook.metadata.value]).toEqual([true, "Untitled-1.tnb", { title: "New" }]);
    expect(notebook.cells.peek().map((one) => [one.model.getValue(), one.metadata.peek()])).toEqual([["one!", { tags: ["x"] }], ["two", {}]]);
    expect(await ext(`return [kept.made.metadata, kept.made.isUntitled, kept.made.cellCount, kept.made.cellAt(0).document.getText()]`)).toEqual([{ title: "New" }, true, 2, "one!"]);
    expect(unsaved.value).toContain(notebook);
    await notebook.revert();
  });

  it("opens a file without showing it", async () => {
    const tabs = editors.groups.peek()[0]!.editors.peek().length;
    expect(await ext(`
      const opened = await vscode.workspace.openNotebookDocument(vscode.Uri.file(args.folder + "/run.tnb"));
      return [opened.notebookType, opened.cellCount, opened.metadata];
    `)).toEqual(["test-nb", 3, { by: "Ada" }]);
    expect(editors.groups.peek()[0]!.editors.peek().length).toBe(tabs);
  });

  it("reads and writes notebooks of any type that an extension knows", async () => {
    expect(await ext(`
      const run = (name, ...args) => vscode.commands.executeCommand("vscode." + name, ...args);
      const data = await run("executeDataToNotebook", "test-nb", Buffer.from(JSON.stringify({ cells: [{ kind: 2, text: "x", language: "tlang" }] })));
      const bytes = await run("executeNotebookToData", "test-nb", data);
      const wrong = await run("executeDataToNotebook", "test-nb", "text").then(undefined, ({ message }) => message);
      const types = await run("resolveNotebookContentProviders");
      return [data instanceof vscode.NotebookData, data.cells[0].value, JSON.parse(Buffer.from(bytes).toString()).cells[0].text, wrong, types.find(({ viewType }) => viewType === "test-nb")];`)).toEqual([true, "x", "x", expect.stringContaining("Uint8Array"), { viewType: "test-nb", displayName: "Test Notebook", options: {}, filenamePattern: ["*.tnb"] }]);
  });

  it("changes a notebook before it is saved", async () => {
    const notebook = await open("one.tnb");
    await ext(`
      kept.before = vscode.workspace.onWillSaveNotebookDocument((event) => event.waitUntil((async () => {
        const edit = new vscode.WorkspaceEdit();
        edit.set(event.notebook.uri, [vscode.NotebookEdit.updateNotebookMetadata({ reason: event.reason })]);
        return edit;
      })()));`);
    type(notebook, 0, "a = 11");
    expect(await saveFile(notebook)).toBe(true);
    await ext("kept.before.dispose()");
    expect(((await onDisk("one.tnb")) as { metadata: unknown }).metadata).toEqual({ reason: 1 });
    expect(notebook.dirty.value).toBe(false);
  });
});

describe("kernels", () => {
  const start = () =>
    ext(`
      kept.ran = [];
      kept.kernel?.dispose();
      const kernel = kept.kernel = vscode.notebooks.createNotebookController("k", "test-nb", "Test Kernel");
      kernel.supportedLanguages = ["tlang"];
      kernel.supportsExecutionOrder = true;
      kernel.description = "for tests";
      let order = 0;
      kernel.executeHandler = async (cells, notebook, controller) => {
        kept.ran.push([cells.map(({ index }) => index), controller === kernel, notebook.uri.path.split("/").at(-1)]);
        for (const cell of cells) {
          const execution = kernel.createNotebookCellExecution(cell);
          execution.executionOrder = ++order;
          execution.start(1000);
          await execution.clearOutput();
          await execution.appendOutput(new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.text("out " + cell.document.getText())]));
          if (kept.hang) await new Promise((done) => execution.token.onCancellationRequested(done));
          execution.end(!execution.token.isCancellationRequested, 1500);
        }
      };`);

  it("are there for their type of notebook", async () => {
    await start();
    const notebook = await open("run.tnb");
    await vi.waitFor(() => expect(kernelsFor(notebook).map(({ data }) => [data.id, data.label, data.description, data.languages])).toEqual([["test.maker/k", "Test Kernel", "for tests", ["tlang"]]]), settled);
    expect(kernelOf(notebook)).toBeUndefined();
  });

  it("run the cells in their languages", async () => {
    const notebook = await open("run.tnb");
    await ext(`kept.selected = []; kept.kernel.onDidChangeSelectedNotebooks(({ notebook, selected }) => kept.selected.push([notebook.uri.path.split("/").at(-1), selected]))`);
    // The only one there is, so nobody is asked.
    await runCells(notebook, notebook.cells.peek());
    expect(currentQuickInput.value).toBeUndefined();
    await vi.waitFor(() => expect(notebook.cells.peek().map(({ summary, run, outputs }) => [summary.peek(), run.peek(), outputs.peek().map(({ items }) => Buffer.from(items[0]!.data).toString())])).toEqual([[{ executionOrder: 1, success: true, timing: { startTime: 1000, endTime: 1500 } }, undefined, ["out 1"]], [{ executionOrder: 2, success: true, timing: { startTime: 1000, endTime: 1500 } }, undefined, ["out 2"]], [undefined, undefined, []]]), settled);
    expect(await ext(`return [kept.ran, kept.selected]`)).toEqual([[[[0, 1], true, "run.tnb"]], [["run.tnb", true]]]);
    // The host's copy has the outputs as well, which were sent once.
    expect(await ext(`
      const notebook = vscode.workspace.notebookDocuments.find(({ uri }) => uri.path.endsWith("run.tnb"));
      return notebook.getCells().map((cell) => [cell.outputs.map(({ items }) => Buffer.from(items[0].data).toString()), cell.executionSummary?.executionOrder, cell.executionSummary?.success]);`)).toEqual([[["out 1"], 1, true], [["out 2"], 2, true], [[], null, null]]);
    expect(isDirty(editors.activeEntry.peek()!.input)).toBe(true);
  });

  it("are told when nobody waits any more", async () => {
    const notebook = await open("run.tnb");
    await ext("kept.hang = true");
    const running = runCells(notebook, [notebook.cells.peek()[0]!]);
    await vi.waitFor(() => expect(notebook.cells.peek()[0]!.run.peek()).toEqual({ state: "running", since: 1000 }), settled);
    await interrupt(notebook);
    await running;
    await vi.waitFor(() => expect([notebook.cells.peek()[0]!.run.peek(), notebook.cells.peek()[0]!.summary.peek()?.success]).toEqual([undefined, false]), settled);
    await ext("kept.hang = false");
  });

  it("are asked for if there are several", async () => {
    const notebook = await open("one.tnb");
    await ext(`kept.other = vscode.notebooks.createNotebookController("k2", "test-nb", "Another Kernel", () => { kept.ran.push("other"); });`);
    await vi.waitFor(() => expect(kernelsFor(notebook).length).toBe(2), settled);
    await ext("kept.ran = []");
    const running = runCells(notebook, [notebook.cells.peek()[0]!]);
    await vi.waitFor(() => expect(currentQuickInput.value).toBeDefined(), settled);
    const input = currentQuickInput.value!;
    expect(input.items.value.map((item) => (item as { label: string }).label)).toEqual(["Another Kernel", "Test Kernel", "Find Extensions for Kernels..."]);
    input.onAccept(input.items.value[0] as never, { sideways: false } as never);
    await running;
    expect(await ext("return kept.ran")).toEqual(["other"]);
    expect(kernelOf(notebook)?.data.label).toBe("Another Kernel");
    // One that is right for the notebook comes first.
    await ext(`kept.kernel.updateNotebookAffinity(vscode.workspace.notebookDocuments.find(({ uri }) => uri.path.endsWith("one.tnb")), vscode.NotebookControllerAffinity.Preferred)`);
    await vi.waitFor(() => expect(kernelsFor(notebook).map(({ data }) => data.label)).toEqual(["Test Kernel", "Another Kernel"]), settled);
    await ext("kept.other.dispose()");
    await vi.waitFor(() => expect(kernelOf(notebook)).toBeUndefined(), settled);
  });
});
