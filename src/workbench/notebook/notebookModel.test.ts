// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { monaco } from "../../editor-core/monaco";
import { setEditorSettings } from "../../editor-core/settings";
import { CODE, MARKUP, type CellContent, type Output } from "../../extension-host/protocol/notebooks";
import { configuration } from "../config/configuration";
import { NotebookModel, textCell, type ModelChange } from "./notebookModel";
import { packNotebook, unpackNotebook } from "./notebookFile";

setEditorSettings(configuration);

const bytes = (text: string) => new TextEncoder().encode(text);
const output = (id: string, text: string): Output => ({ id, items: [{ mime: "text/plain", data: bytes(text) }] });
const code = (text: string, more: Partial<CellContent> = {}): CellContent => ({ ...textCell(CODE, text, "plaintext"), ...more });
let last: NotebookModel | undefined;
const open = (...cells: CellContent[]) => (last = new NotebookModel(monaco.Uri.file("/w/a.nb"), "test", { cells }));
const texts = ({ cells }: NotebookModel) => cells.peek().map(({ model }) => model.getValue());
const heard = (notebook: NotebookModel) => {
  const all: string[] = [];
  notebook.onDidChangeCells((changes) => all.push(...changes.map((change: ModelChange) => (change.kind === "cells" ? `cells ${change.start} -${change.removed.length} +${change.added.length}` : change.kind))));
  return { take: () => all.splice(0) };
};
afterEach(() => last?.dispose());

describe("a notebook", () => {
  it("undoes what happened to its cells, with the very same cells", () => {
    const notebook = open(code("a"), code("b"), code("c"));
    const [, b] = notebook.cells.peek();
    const changes = heard(notebook);
    expect(notebook.dirty.value).toBe(false);
    notebook.replace(1, 1, []);
    expect([texts(notebook), notebook.dirty.value, changes.take()]).toEqual([["a", "c"], true, ["cells 1 -1 +0"]]);
    notebook.undo();
    expect([texts(notebook), notebook.dirty.value, changes.take()]).toEqual([["a", "b", "c"], false, ["cells 1 -0 +1"]]);
    expect(notebook.cells.peek()[1]).toBe(b);
    notebook.redo();
    expect([texts(notebook), notebook.canRedo.value, notebook.canUndo.value]).toEqual([["a", "c"], false, true]);
  });

  it("moves cells up and down in one step", () => {
    const notebook = open(code("a"), code("b"), code("c"), code("d"));
    notebook.move(0, 2, 3);
    expect(texts(notebook)).toEqual(["c", "a", "b", "d"]);
    notebook.move(3, 1, 0);
    expect(texts(notebook)).toEqual(["d", "c", "a", "b"]);
    // Into itself is nowhere.
    notebook.move(1, 2, 2);
    notebook.undo();
    notebook.undo();
    expect([texts(notebook), notebook.canUndo.value, notebook.dirty.value]).toEqual([["a", "b", "c", "d"], false, false]);
  });

  it("puts several edits into one step", () => {
    const notebook = open(code("a"));
    notebook.edit(() => {
      notebook.replace(1, 0, [code("b")]);
      notebook.setMetadata({ a: 1 });
      notebook.setLanguage(notebook.cells.peek()[0]!, "markdown");
    });
    expect([notebook.metadata.value, notebook.cells.peek()[0]!.language.value]).toEqual([{ a: 1 }, "markdown"]);
    notebook.undo();
    expect([texts(notebook), notebook.metadata.value, notebook.cells.peek()[0]!.language.value, notebook.canUndo.value]).toEqual([["a"], {}, "plaintext", false]);
  });

  it("knows what is saved, also after undoing", () => {
    const notebook = open(code("a"), code("b"));
    const cell = notebook.cells.peek()[0]!;
    cell.model.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "x" }]);
    expect(notebook.dirty.value).toBe(true);
    const state = notebook.state;
    // This comes while it is being written.
    notebook.replace(2, 0, [code("c")]);
    notebook.markSaved(state);
    expect(notebook.dirty.value).toBe(true);
    notebook.undo();
    expect(notebook.dirty.value).toBe(false);
    notebook.markUnsaved();
    expect(notebook.dirty.value).toBe(true);
    notebook.markSaved();
    expect(notebook.dirty.value).toBe(false);
  });

  it("is not changed by what is not in the file", () => {
    const notebook = open(code("a"));
    const cell = notebook.cells.peek()[0]!;
    notebook.options.value = { transientOutputs: true, transientCellMetadata: ["shown"] };
    notebook.output(cell, { kind: "replace", outputs: [output("1", "x")] });
    notebook.setCellMetadata(cell, { shown: true });
    expect(notebook.dirty.value).toBe(false);
    notebook.setCellMetadata(cell, { shown: true, name: "a" });
    expect(notebook.dirty.value).toBe(true);
    notebook.options.value = {};
    notebook.undo();
    expect(notebook.dirty.value).toBe(true);
  });

  it("adds up what a kernel puts out", () => {
    const notebook = open(code("a"));
    const cell = notebook.cells.peek()[0]!;
    const changes = heard(notebook);
    const stream = (text: string) => ({ mime: "application/vnd.code.notebook.stdout", data: bytes(text) });
    notebook.output(cell, { kind: "append", outputs: [{ id: "1", items: [stream("a"), stream("b")] }] }, 7);
    notebook.output(cell, { kind: "appendItems", output: "1", items: [stream("c")] });
    expect(cell.outputs.value.map(({ items }) => items.map(({ data }) => new TextDecoder().decode(data)))).toEqual([["abc"]]);
    expect([changes.take(), notebook.dirty.value, notebook.canUndo.value]).toEqual([["outputs", "outputs"], true, false]);
    notebook.clearOutputs();
    expect(cell.outputs.value).toEqual([]);
    notebook.undo();
    expect(cell.outputs.value.length).toBe(1);
  });

  it("takes what the file has now, and leaves the cells that are the same", () => {
    const notebook = open(code("a"), code("b", { outputs: [output("1", "x")] }), textCell(MARKUP, "c"));
    const [a, b, c] = notebook.cells.peek();
    const changes = heard(notebook);
    // Read again, outputs have other ids.
    notebook.update({ cells: [code("a"), code("b", { outputs: [output("2", "x")] }), textCell(MARKUP, "c")] });
    expect([changes.take(), notebook.dirty.value]).toEqual([[], false]);
    notebook.update({ cells: [code("a"), code("new"), code("b2", { outputs: [output("3", "x")] }), textCell(MARKUP, "c")] });
    expect([texts(notebook), notebook.dirty.value, notebook.canUndo.value]).toEqual([["a", "new", "b2", "c"], false, false]);
    const now = notebook.cells.peek();
    expect([now[0] === a, now[3] === c, now[1] === b]).toEqual([true, true, true]);
    expect(changes.take()[0]).toBe("cells 1 -1 +2");
  });

  it("lets go of cells that nothing can bring back", async () => {
    const notebook = open(code("a"), code("b"));
    const [, b] = notebook.cells.peek();
    notebook.replace(1, 1, []);
    await Promise.resolve();
    expect(b!.model.isDisposed()).toBe(false);
    notebook.update({ cells: [code("a")] });
    await Promise.resolve();
    expect(b!.model.isDisposed()).toBe(true);
  });

  it("keeps its outputs in a copy of what is not saved", () => {
    const notebook = { cells: [code("a", { outputs: [{ id: "1", items: [{ mime: "image/png", data: new Uint8Array([0, 255, 128]) }], metadata: { data: 1 } }], metadata: { data: "x" } })], metadata: { n: 1 } };
    const found = unpackNotebook(packNotebook({ version: { mtime: 1, size: 2 }, notebook }));
    expect(found).toEqual({ version: { mtime: 1, size: 2 }, notebook });
  });
});
