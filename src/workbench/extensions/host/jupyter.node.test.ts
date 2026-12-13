// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Files of Jupyter, as VS Code's own extension for them reads and writes them
// (SRS EXT-15). `npm run resources` builds it; without it there is nothing to
// check here.

import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { executeCommand } from "../../commands";
import { saveFile } from "../../editor/editorActions";
import { editors } from "../../editor/editors";
import { NotebookInput } from "../../notebook/notebookInput";
import { formOf, renderers, renderersFor } from "../../notebook/renderers";
import { currentQuickInput } from "../../quickinput/quickinput";

vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: async () => ({ popup: async () => undefined, close: async () => undefined }) } }));

const ROOT = join(process.cwd(), "src-tauri/resources/extensions");
const NAMES = ["ipynb", "notebook-renderers", "markdown-language-features", "markdown-math"];
const settled = { timeout: 20_000, interval: 50 };
let home: string;
let folder: string;
let opened: TestWindow;
const run = <T>(body: string, args?: unknown) => opened.run("run", body, args) as Promise<T>;

const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const CONTENT = {
  cells: [
    { cell_type: "markdown", id: "a1", metadata: {}, source: ["# Title\n", "Some *text*"] },
    { cell_type: "code", execution_count: 2, id: "b2", metadata: { tags: ["kept"] }, outputs: [{ name: "stdout", output_type: "stream", text: ["one\n", "two\n"] }, { data: { "image/png": image, "text/plain": ["<Figure>"] }, metadata: {}, output_type: "display_data" }], source: ["print(1)"] },
    { cell_type: "code", execution_count: 3, id: "c3", metadata: {}, outputs: [{ ename: "ValueError", evalue: "no", output_type: "error", traceback: ["\u001b[31mValueError\u001b[0m: no"] }], source: [] },
    { cell_type: "raw", id: "d4", metadata: {}, source: ["raw"] },
  ],
  metadata: { kernelspec: { display_name: "Python 3", language: "python", name: "python3" }, language_info: { name: "python", version: "3.12.0" } },
  nbformat: 4,
  nbformat_minor: 5,
};
// As Jupyter writes it, with one space.
const written = (content: object) => `${JSON.stringify(content, null, 1)}\n`;

describe.skipIf(!NAMES.every((name) => existsSync(join(ROOT, name))))("a file of Jupyter", () => {
  beforeAll(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), "twominal-jupyter-")));
    folder = join(home, "work");
    await writeFiles(folder, { "a.ipynb": written(CONTENT), "b.ipynb": written(CONTENT), "empty.ipynb": "" });
    const own = await makeExtension(join(home, "extensions"), "own", { manifest: { activationEvents: ["*"], contributes: { languages: [{ id: "python" }, { id: "raw" }] } }, files: { "extension.js": RUNNER } });
    opened = await startTestWindow({ home, folder, extensions: [...(await Promise.all(NAMES.map((name) => installedIn(join(ROOT, name), { kind: "builtin" })))), await installedIn(own.path)], launch: launchHost });
    await vi.waitFor(() => run("return 1"), settled);
  }, 60_000);
  afterAll(async () => {
    await opened.dispose();
    await rm(home, { recursive: true, force: true });
  });
  const open = async (name: string) => {
    const { input } = await editors.openFile(join(folder, name), { preview: false });
    const view = await (input as NotebookInput).open();
    expect((input as NotebookInput).problem.peek()).toBeUndefined();
    return view!;
  };

  it("has its cells and outputs", async () => {
    const { notebook } = await open("a.ipynb");
    expect(notebook.cells.peek().map(({ kind, language, model, summary }) => [kind, language.peek(), model.getValue(), summary.peek()?.executionOrder])).toEqual([
      [1, "markdown", "# Title\nSome *text*", undefined],
      [2, "python", "print(1)", 2],
      [2, "python", "", 3],
      [2, "raw", "raw", undefined],
    ]);
    const outputs = notebook.cells.peek().flatMap((cell) => cell.outputs.peek());
    expect(outputs.map(({ items }) => items.map(({ mime }) => mime))).toEqual([["application/vnd.code.notebook.stdout"], ["image/png", "text/plain"], ["application/vnd.code.notebook.error"]]);
    expect(outputs.map((output) => [formOf(output, { order: [], trusted: true })!.item.mime, formOf(output, { order: [], trusted: true })!.renderer?.id])).toEqual([["application/vnd.code.notebook.stdout", "vscode.builtin-renderer"], ["image/png", "vscode.builtin-renderer"], ["application/vnd.code.notebook.error", "vscode.builtin-renderer"]]);
  });

  it("is written as it was, but for what changed", async () => {
    const { notebook } = await open("b.ipynb");
    notebook.cells.peek()[2]!.model.setValue("x = 1\ny = 2");
    expect(await saveFile(notebook)).toBe(true);
    const expected = structuredClone(CONTENT) as { cells: { source: string[] }[] };
    expected.cells[2]!.source = ["x = 1\n", "y = 2"];
    expect(await readFile(join(folder, "b.ipynb"), "utf8")).toBe(written(expected));
  });

  it("can be empty", async () => {
    const { notebook } = await open("empty.ipynb");
    expect(notebook.cells.peek().length).toBeLessThanOrEqual(1);
  });

  it("is made with New File", async () => {
    const done = executeCommand("workbench.action.files.newFile");
    const items = (await vi.waitFor(() => {
      const found = currentQuickInput.value?.items.value;
      expect(found?.length).toBeGreaterThan(1);
      return found;
    }, settled)) as { label: string; separator?: string }[];
    expect(items.map(({ label, separator }) => [label, separator])).toEqual([["Text File", undefined], ["Jupyter Notebook", "Notebook"]]);
    currentQuickInput.value!.onAccept(items[1], { sideways: false });
    await done;
    const input = await vi.waitFor(() => {
      const found = editors.activeEntry.peek()?.input;
      expect(found).toBeInstanceOf(NotebookInput);
      expect((found as NotebookInput).resource.scheme).toBe("untitled");
      return found as NotebookInput;
    }, settled);
    expect([input.title, (await input.open())!.notebook.cells.peek().map(({ language }) => language.peek())]).toEqual(["Untitled-1.ipynb", ["python"]]);
  });

  it("has its text rendered by the app's Markdown, with pictures of cells", () => {
    expect(renderersFor("text/markdown").map(({ id }) => id)).toEqual(["vscode.markdown-it-renderer"]);
    expect(renderers.peek().filter((one) => one.extends === "vscode.markdown-it-renderer").map(({ id }) => id).sort()).toEqual(["vscode.markdown-it-cell-attachment-renderer", "vscode.markdown-it-katex-extension"]);
    for (const { file } of renderers.peek()) expect(existsSync(file)).toBe(true);
    expect(world.logged.filter((line) => /renderer|notebook/i.test(line))).toEqual([]);
  });
});
