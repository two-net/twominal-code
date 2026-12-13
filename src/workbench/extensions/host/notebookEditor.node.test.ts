// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// The editor of notebooks (SRS EXT-15), drawn, with the real extension host.
// Nothing loads the page of its outputs: the test says what that says.

import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { executeCommand } from "../../commands";
import { contextKeyService } from "../../services";
import { closeEntries } from "../../editor/editorActions";
import { editors, inputDocument } from "../../editor/editors";
import { estimatedHeight } from "../../notebook/CellEditor";
import { NotebookInput } from "../../notebook/notebookInput";
import type { NotebookView } from "../../notebook/notebookView";
import { currentQuickInput } from "../../quickinput/quickinput";
import { trustedPaths } from "../../trust/trust";
import { configuration } from "../../config/configuration";

const native = vi.hoisted(() => ({ shown: [] as { text?: string; items?: { text?: string }[]; action?: () => void }[] }));
vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: async ({ items }: { items: never[] }) => ((native.shown = items), { popup: async () => undefined, close: async () => undefined }) } }));

let home: string;
let folder: string;
let opened: TestWindow;
const ext = async <T = unknown>(body: string, args: object = {}): Promise<T> => JSON.parse((await opened.run("run", `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder, ...args })) as string) as T;
const seen = <T = unknown[]>() => ext<T>("return seen.splice(0)");
const settled = { timeout: 20_000, interval: 20 };

const root = () => document.querySelector<HTMLElement>(".custom-editor.kept:not(.out-of-sight) .notebook-editor")!;
const all = (selector: string) => [...root().querySelectorAll<HTMLElement>(selector)];
const cellAt = (at: number) => all(".notebook-cell")[at]!;
const button = (within: HTMLElement, label: string) => {
  const found = [...within.querySelectorAll<HTMLElement>("button")].find((one) => one.getAttribute("aria-label") === label || one.title === label || one.textContent?.trim() === label);
  if (!found) throw new Error(`There is no button "${label}" in: ${[...within.querySelectorAll("button")].map((one) => one.getAttribute("aria-label") ?? one.textContent).join(", ")}`);
  return found;
};
const key = (name: string) => contextKeyService().getContextKeyValue(name);
const texts = (view: NotebookView) => view.notebook.cells.peek().map((cell) => cell.model.getValue());
const focusedAt = (view: NotebookView) => view.notebook.cells.peek().indexOf(view.focused.peek()!);

/** Opens a notebook, and waits until it is drawn. */
async function open(name: string): Promise<NotebookView> {
  const { input } = await editors.openFile(join(folder, name), { preview: false });
  const view = (await (input as NotebookInput).open())!;
  expect((input as NotebookInput).problem.peek()).toBeUndefined();
  await vi.waitFor(() => expect([view.page !== undefined, view.editors.peek().size]).toEqual([true, view.notebook.cells.peek().filter((cell) => cell.isCode).length]), settled);
  return view;
}

type Told = { type: string; zones?: { zone: string; text: boolean; items: { id: string; mime: string; renderer?: string; data: Uint8Array; more?: Uint8Array }[] }[] | string[]; [key: string]: unknown };
/** Plays the page of the notebook. */
async function page() {
  const frame = await vi.waitFor(() => {
    const found = root().querySelector<HTMLIFrameElement>("iframe.webview");
    expect(found?.src).toMatch(/^http/);
    return found!;
  }, settled);
  const token = /4000\/([0-9a-f]{32})\//.exec(frame.src)![1]!;
  const { port1, port2 } = new MessageChannel();
  const told: Told[] = [];
  port1.onmessage = ({ data }) => data.type === "message" && told.push(data.message);
  window.dispatchEvent(Object.assign(new Event("message"), { data: { webview: token }, source: frame.contentWindow, ports: [port2] }));
  port1.postMessage({ type: "ready" });
  const say = (message: object) => port1.postMessage({ type: "message", message });
  say({ type: "there" });
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  return {
    served: world.pages.get(token)!,
    told,
    say,
    link: (href: string) => port1.postMessage({ type: "link", href }),
    /** What it was told to show, with each place's last content. */
    shown: () => {
      const places: Record<string, string[]> = {};
      for (const one of told) {
        if (one.type === "show") for (const { zone, items } of one.zones as Exclude<Told["zones"], string[] | undefined>) places[zone] = items.map(({ mime, renderer, data, more }) => `${mime}${renderer ? `@${renderer}` : ""} ${decode(data)}${more ? `+${decode(more)}` : ""}`);
        if (one.type === "remove" || one.type === "hide") for (const zone of one.zones as string[]) delete places[zone];
      }
      return places;
    },
  };
}

const PROGRAM = `${RUNNER}
  const activate = exports.activate;
  exports.activate = (context) => {
    activate(context);
    const items = (one) => new vscode.NotebookCellOutput(Object.entries(one).map(([mime, text]) => vscode.NotebookCellOutputItem.text(text, mime)));
    vscode.workspace.registerNotebookSerializer("draw-nb", {
      deserializeNotebook(bytes) {
        const text = Buffer.from(bytes).toString();
        return new vscode.NotebookData((text ? JSON.parse(text) : []).map(({ kind = 2, text, language = "tlang", outputs = [] }) => Object.assign(new vscode.NotebookCellData(kind, text, language), { outputs: outputs.map(items) })));
      },
      serializeNotebook: (data) => Buffer.from(JSON.stringify(data.cells.map(({ kind, value, languageId }) => ({ kind, text: value, language: languageId })))),
    });
    kept.controller = vscode.notebooks.createNotebookController("kernel", "draw-nb", "Echo", async (cells, notebook, controller) => {
      for (const cell of cells) {
        const run = controller.createNotebookCellExecution(cell);
        run.start(1000);
        run.executionOrder = (kept.order = (kept.order ?? 0) + 1);
        await run.replaceOutput([items({ "text/plain": "ran " + cell.document.getText() })]);
        if (cell.document.getText().includes("wait")) await new Promise((done) => { kept.go = done; run.token.onCancellationRequested(done); });
        run.end(!cell.document.getText().includes("bad"), 3500);
      }
    });
    kept.controller.supportedLanguages = ["tlang", "other"];
    kept.controller.supportsExecutionOrder = true;
    const changed = new vscode.EventEmitter();
    kept.status = () => changed.fire();
    kept.word = "first";
    vscode.notebooks.registerNotebookCellStatusBarItemProvider("draw-nb", {
      onDidChangeCellStatusBarItems: changed.event,
      provideCellStatusBarItems(cell) {
        if (cell.kind !== 2) return [];
        const left = new vscode.NotebookCellStatusBarItem("$(star) " + kept.word + " " + cell.document.getText().length, vscode.NotebookCellStatusBarAlignment.Left);
        left.command = { command: "draw.press", title: "Press", arguments: [cell, 7] };
        left.tooltip = "Press it";
        return [left, new vscode.NotebookCellStatusBarItem("right", vscode.NotebookCellStatusBarAlignment.Right)];
      },
    });
    vscode.commands.registerCommand("draw.press", (cell, n) => seen.push(["pressed", cell.index, cell.document.getText(), n]));
    vscode.commands.registerCommand("draw.cell", (cell) => seen.push(["cell", cell.index, cell.notebook.notebookType]));
    vscode.commands.registerCommand("draw.bar", ({ notebookEditor }) => seen.push(["bar", notebookEditor.notebookUri.path.split("/").at(-1)]));
    kept.messages = vscode.notebooks.createRendererMessaging("draw.renderer");
    kept.messages.onDidReceiveMessage(({ editor, message }) => seen.push(["message", editor.notebook.uri.path.split("/").at(-1), message]));
    vscode.window.onDidChangeNotebookEditorSelection(({ notebookEditor, selections }) => seen.push(["selected", selections.map(({ start, end }) => [start, end])]));
    vscode.window.onDidChangeActiveNotebookEditor((editor) => seen.push(["active", editor?.notebook.uri.path.split("/").at(-1) ?? null]));
  };`;

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-notebook-editor-")));
  folder = join(home, "work");
  const file = (...cells: object[]) => JSON.stringify(cells);
  await writeFiles(folder, {
    "one.dnb": file({ text: "a" }, { kind: 1, text: "# Title", language: "markdown" }, { text: "b\nc", outputs: [{ "text/plain": "old", "application/vnd.draw": "{}" }] }),
    "two.dnb": file({ text: "1" }, { text: "2" }, { text: "3" }, { text: "4" }),
    "empty.dnb": "",
    "plain.txt": "text",
  });
  const path = (
    await makeExtension(join(home, "extensions"), "draw", {
      manifest: {
        activationEvents: ["onNotebook:draw-nb"],
        capabilities: { untrustedWorkspaces: { supported: true } },
        contributes: {
          languages: [{ id: "tlang", aliases: ["T Lang"] }, { id: "other", aliases: ["Other Lang"] }],
          breakpoints: [{ language: "tlang" }],
          notebooks: [{ type: "draw-nb", displayName: "Draw", selector: [{ filenamePattern: "*.dnb" }] }],
          notebookRenderer: [{ id: "draw.renderer", displayName: "Draws", entrypoint: "./renderer.js", mimeTypes: ["application/vnd.draw"], requiresMessaging: "optional" }],
          commands: [{ command: "draw.cell", title: "Of the Cell", icon: "$(star)" }, { command: "draw.bar", title: "Of the Notebook", icon: "$(star)" }],
          menus: {
            "notebook/cell/title": [{ command: "draw.cell", when: "notebookCellType == 'code'", group: "inline" }],
            "notebook/toolbar": [{ command: "draw.bar", when: "notebookType == 'draw-nb'", group: "navigation" }],
          },
        },
      },
      files: { "extension.js": PROGRAM, "renderer.js": "export const activate = () => ({});" },
    })
  ).path;
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(path)], launch: launchHost });
  await open("one.dnb");
  await vi.waitFor(() => ext(""), settled);
}, 60_000);
afterAll(async () => {
  await opened?.dispose();
  await rm(home, { recursive: true, force: true });
});
beforeEach(async () => {
  for (const group of editors.groups.value) {
    for (const { input } of group.editors.peek()) await inputDocument(input)?.revert();
    await closeEntries(group, [...group.editors.value]);
  }
  await ext("kept.word = 'first'; seen.length = 0;");
});

describe("the editor of a notebook", () => {
  it("draws the cells, and has the rest in its page", async () => {
    const view = await open("one.dnb");
    expect(all(".notebook-cell").map((cell) => cell.className)).toEqual(["notebook-cell code focused selected", "notebook-cell markup", "notebook-cell code"]);
    // Rendered text has no editor.
    expect(all(".notebook-cell").map((cell) => cell.querySelectorAll(".monaco-editor").length > 0)).toEqual([true, false, true]);
    const { shown, served } = await page();
    const [, title, code] = view.notebook.cells.peek();
    await vi.waitFor(() => expect(shown()).toEqual({ [`t${title!.handle}`]: ["text/markdown # Title"], [`o${code!.handle}`]: ["application/vnd.draw@draw.renderer {}"] }), settled);
    expect(served.html).toContain("draw.renderer");
    // It would run with the only kernel that there is.
    await vi.waitFor(() => expect(root().querySelector(".notebook-toolbar")!.textContent).toContain("Echo"), settled);
  });

  it("gives what is in the page the height that it has", async () => {
    const view = await open("one.dnb");
    const { say, shown } = await page();
    const zone = `t${view.notebook.cells.peek()[1]!.handle}`;
    await vi.waitFor(() => expect(shown()).toHaveProperty(zone), settled);
    say({ type: "sizes", sizes: [[zone, 123]] });
    await vi.waitFor(() => expect(cellAt(1).querySelector<HTMLElement>(".cell-space")!.style.height).toBe("123px"), settled);
  });

  it("runs a cell, and says how that went", async () => {
    const view = await open("two.dnb");
    const { shown } = await page();
    const [first] = view.notebook.cells.peek();
    await ext("kept.order = 0");
    button(cellAt(0), "Execute Cell").click();
    await vi.waitFor(() => expect(first!.summary.peek()?.success).toBe(true), settled);
    await vi.waitFor(() => expect([cellAt(0).querySelector(".cell-order")!.textContent, cellAt(0).querySelector(".cell-status")!.className, cellAt(0).querySelector(".cell-status")!.textContent]).toEqual(["[1]", "cell-status succeeded", "2.5s"]), settled);
    await vi.waitFor(() => expect(shown()).toEqual({ [`o${first!.handle}`]: ["text/plain ran 1"] }), settled);
  });

  it("stops a cell with the same button, and all with Interrupt", async () => {
    const view = await open("two.dnb");
    const [first, second] = view.notebook.cells.peek();
    first!.model.setValue("wait");
    second!.model.setValue("wait too");
    button(cellAt(0), "Execute Cell").click();
    await vi.waitFor(() => expect(first!.run.peek()?.state).toBe("running"), settled);
    await vi.waitFor(() => button(cellAt(0), "Stop Cell Execution").click(), settled);
    await vi.waitFor(() => expect(first!.run.peek()).toBeUndefined(), settled);
    button(root(), "Run All").click();
    await vi.waitFor(() => expect([first!.run.peek()?.state, second!.run.peek()?.state]).toEqual(["running", "waiting"]), settled);
    expect(key("notebookHasRunningCell")).toBe(true);
    await vi.waitFor(() => button(root(), "Interrupt").click(), settled);
    await vi.waitFor(() => expect([first!.run.peek(), second!.run.peek()]).toEqual([undefined, undefined]), settled);
  });

  it("has what extensions put in the bar of a cell", async () => {
    await open("one.dnb");
    const items = (at: number) => [...cellAt(at).querySelectorAll<HTMLElement>(".cell-status-item")].map((item) => item.textContent);
    await vi.waitFor(() => expect(items(0)).toEqual([" first 1", "right", "T Lang"]), settled);
    cellAt(0).querySelector<HTMLElement>("button.cell-status-item")!.click();
    await vi.waitFor(async () => expect(await seen()).toContainEqual(["pressed", 0, "a", 7]), settled);
    await ext("kept.word = 'second'; kept.status();");
    await vi.waitFor(() => expect(items(2)).toEqual([" second 3", "right", "T Lang"]), settled);
  });

  it("has the commands of extensions, with what they are about", async () => {
    await open("one.dnb");
    button(cellAt(2), "Of the Cell").click();
    expect([...cellAt(1).querySelectorAll("button")].map((one) => one.title)).not.toContain("Of the Cell");
    button(root().querySelector(".notebook-toolbar")!, "Of the Notebook").click();
    const heard: unknown[] = [];
    await vi.waitFor(async () => {
      heard.push(...(await seen()));
      expect(heard).toEqual(expect.arrayContaining([["cell", 2, "draw-nb"], ["bar", "one.dnb"]]));
    }, settled);
  });

  it("lets a renderer and its extension talk", async () => {
    await open("one.dnb");
    const { say, told } = await page();
    say({ type: "message", renderer: "draw.renderer", message: { bytes: new Uint8Array([1, 2]), text: "hello" } });
    await vi.waitFor(async () => expect(await ext("return seen.filter(([what]) => what === 'message').map(([, name, { bytes, text }]) => [name, text, bytes instanceof Uint8Array, [...bytes]])")).toEqual([["one.dnb", "hello", true, [1, 2]]]), settled);
    expect(await ext("return kept.messages.postMessage({ say: 'yes' })")).toBe(true);
    await vi.waitFor(() => expect(told).toContainEqual({ type: "message", renderer: "draw.renderer", message: { say: "yes" } }), settled);
  });

  it("goes on when its tab is out of sight", async () => {
    const view = await open("one.dnb");
    const frame = root().querySelector("iframe");
    await editors.openFile(join(folder, "plain.txt"), { preview: false });
    const kept = document.querySelector<HTMLElement>(".custom-editor.kept")!;
    expect([kept.className, kept.querySelector("iframe")]).toEqual(["custom-editor kept out-of-sight", frame]);
    expect(key("notebookType")).toBeUndefined();
    const again = await open("one.dnb");
    expect([again === view, root().querySelector("iframe") === frame]).toEqual([true, true]);
  });
});

describe("the commands of cells", () => {
  it("make, change, move and delete them", async () => {
    const view = await open("two.dnb");
    const go = (command: string, ...args: unknown[]) => executeCommand(command, ...args);
    await go("notebook.cell.insertCodeCellBelow");
    expect([texts(view), focusedAt(view), view.mode.peek(), view.notebook.cells.peek()[1]!.language.peek()]).toEqual([["1", "", "2", "3", "4"], 1, "edit", "tlang"]);
    await go("notebook.cell.changeToMarkdown");
    expect([view.notebook.cells.peek()[1]!.kind, focusedAt(view)]).toEqual([1, 1]);
    await go("notebook.cell.quitEdit");
    expect(view.mode.peek()).toBe("command");
    await go("notebook.cell.moveDown");
    await go("notebook.cell.moveDown");
    expect([texts(view), focusedAt(view)]).toEqual([["1", "2", "3", "", "4"], 3]);
    await go("notebook.cell.delete");
    expect([texts(view), focusedAt(view)]).toEqual([["1", "2", "3", "4"], 3]);
    await go("notebook.focusTop");
    await go("notebook.selectNextCell");
    await go("notebook.cell.copy");
    expect(world.clipboard).toBe("1\n\n2");
    await go("notebook.focusBottom");
    await go("notebook.cell.paste");
    expect([texts(view), view.selections.peek()]).toEqual([["1", "2", "3", "4", "1", "2"], [[4, 6]]]);
    await go("notebook.cell.joinSelected");
    expect(texts(view)).toEqual(["1", "2", "3", "4", "1\n2"]);
  });

  it("are not needed to move them: they can be dragged", async () => {
    const view = await open("two.dnb");
    const list = root().querySelector<HTMLElement>(".notebook-scroll")!;
    all(".notebook-cell").forEach((cell, i) => (cell.getBoundingClientRect = () => new DOMRect(0, i * 100, 500, 100)));
    const drag = (type: string, target: HTMLElement, clientY = 0) => target.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clientY, dataTransfer: { setData: () => undefined, setDragImage: () => undefined } }));
    const gutter = (at: number) => cellAt(at).querySelector<HTMLElement>(".cell-gutter")!;
    drag("dragstart", gutter(0));
    drag("dragover", list, 260);
    expect(view.dropAt.peek()).toBe(3);
    drag("drop", list, 260);
    expect([texts(view), view.dropAt.peek()]).toEqual([["2", "3", "1", "4"], undefined]);
    // Dropped nowhere, so what comes after is none of it.
    drag("dragstart", gutter(0));
    drag("dragend", gutter(0));
    drag("dragover", list, 360);
    expect([view.isDragging, view.dropAt.peek()]).toEqual([false, undefined]);
  });
  it("split a cell where the cursor is", async () => {
    const view = await open("one.dnb");
    const cell = view.notebook.cells.peek()[2]!;
    view.focus(cell, { mode: "edit" });
    view.editorOf(cell)!.setPosition({ lineNumber: 2, column: 1 });
    await executeCommand("notebook.cell.split");
    expect(texts(view)).toEqual(["a", "# Title", "b", "c"]);
    expect(view.notebook.cells.peek().map((one) => one.outputs.peek().length)).toEqual([0, 0, 0, 1]);
  });

  it("undo and redo what was done to the cells", async () => {
    const view = await open("two.dnb");
    view.takeFocus();
    expect([key("notebookCellListFocused"), key("notebookEditorFocused")]).toEqual([true, true]);
    await executeCommand("notebook.cell.delete");
    expect(texts(view)).toEqual(["2", "3", "4"]);
    await executeCommand("undo");
    expect(texts(view)).toEqual(["1", "2", "3", "4"]);
    await executeCommand("redo");
    expect(texts(view)).toEqual(["2", "3", "4"]);
    await executeCommand("editor.action.selectAll");
    expect(view.selections.peek()).toEqual([[0, 3]]);
  });

  it("take what extensions name", async () => {
    const view = await open("two.dnb");
    await ext("await vscode.commands.executeCommand('notebook.cell.execute', { ranges: [{ start: 1, end: 3 }], document: vscode.window.activeNotebookEditor.notebook.uri })");
    await vi.waitFor(() => expect(view.notebook.cells.peek().map((cell) => cell.outputs.peek().length)).toEqual([0, 1, 1, 0]), settled);
    await ext("await vscode.commands.executeCommand('notebook.clearAllCellsOutputs')");
    expect(view.notebook.cells.peek().some((cell) => cell.outputs.peek().length)).toBe(false);
  });

  it("change the language to one of the kernel's first", async () => {
    const view = await open("two.dnb");
    const done = executeCommand("notebook.cell.changeLanguage");
    const items = await vi.waitFor(() => {
      const { items } = currentQuickInput.value!;
      expect(items.value.length).toBeGreaterThan(2);
      return items.value as { label: string; description?: string }[];
    }, settled);
    expect(items.slice(0, 2).map(({ label }) => label)).toEqual(["T Lang", "Other Lang"]);
    currentQuickInput.value!.onAccept(items[1], { sideways: false });
    await done;
    expect(view.notebook.cells.peek()[0]!.language.peek()).toBe("other");
  });

  it("ask before one is deleted that runs", async () => {
    const view = await open("two.dnb");
    view.notebook.cells.peek()[0]!.model.setValue("wait");
    void executeCommand("notebook.cell.execute");
    await vi.waitFor(() => expect(view.notebook.cells.peek()[0]!.run.peek()?.state).toBe("running"), settled);
    world.answers.push("Cancel");
    await executeCommand("notebook.cell.delete");
    expect(texts(view).length).toBe(4);
    world.answers.push("Delete");
    await executeCommand("notebook.cell.delete");
    expect(texts(view)).toEqual(["2", "3", "4"]);
  });

  it("hide what is not wanted, which then has a line in its place", async () => {
    const view = await open("one.dnb");
    const { shown } = await page();
    const cell = view.notebook.cells.peek()[2]!;
    await vi.waitFor(() => expect(shown()).toHaveProperty(`o${cell.handle}`), settled);
    view.focus(cell);
    await executeCommand("notebook.cell.collapseCellOutput");
    await executeCommand("notebook.cell.collapseCellInput");
    await vi.waitFor(() => expect([...cellAt(2).querySelectorAll(".cell-collapsed")].map((one) => one.textContent!.trim())).toEqual(["b", "Outputs are collapsed"]), settled);
    await vi.waitFor(() => expect(shown()).not.toHaveProperty(`o${cell.handle}`), settled);
    expect([key("notebookCellInputIsCollapsed"), key("notebookCellOutputIsCollapsed")]).toEqual([true, true]);
    button(cellAt(2), "Expand Cell Input").click();
    await vi.waitFor(() => expect(cellAt(2).querySelector(".monaco-editor")).not.toBeNull(), settled);
  });
});

describe("outputs", () => {
  it("are copied, opened as a text, and shown in another form", async () => {
    const view = await open("one.dnb");
    const { shown } = await page();
    const cell = view.notebook.cells.peek()[2]!;
    view.focus(cell);
    await executeCommand("notebook.cellOutput.copy");
    expect(world.clipboard).toBe("old");
    button(cellAt(2), "Output Actions").click();
    await vi.waitFor(() => expect(native.shown.map(({ text }) => text).filter(Boolean)).toContain("Change Presentation"), settled);
    const forms = native.shown.find(({ text }) => text === "Change Presentation")!.items as { text: string; action(): void }[];
    expect(forms.map(({ text }) => text)).toEqual(["application/vnd.draw (Draws)", "text/plain"]);
    forms[1]!.action();
    await vi.waitFor(() => expect(shown()).toMatchObject({ [`o${cell.handle}`]: ["text/plain old"] }), settled);
    await executeCommand("notebook.cellOutput.openInTextEditor");
    expect(editors.activeEntry.peek()!.input).toMatchObject({ kind: "text" });
  });

  it("follow the links that renderers make for long ones", async () => {
    const view = await open("one.dnb");
    const { link, told } = await page();
    const { id } = view.notebook.cells.peek()[2]!.outputs.peek()[0]!;
    await vi.waitFor(() => expect(told.some(({ type }) => type === "show")).toBe(true), settled);
    link(`command:cellOutput.enableScrolling?${id}`);
    await vi.waitFor(() => expect(JSON.stringify(told)).toContain('"scrollable":true'), settled);
    link(`command:workbench.action.openLargeOutput?${id}`);
    await vi.waitFor(() => expect(editors.activeEntry.peek()!.input.kind).toBe("text"), settled);
  });

  it("can be pressed, which selects their cell", async () => {
    const view = await open("one.dnb");
    const { say } = await page();
    const [, title, code] = view.notebook.cells.peek();
    say({ type: "press", zone: `o${code!.handle}`, extend: false, toggle: false });
    await vi.waitFor(() => expect([focusedAt(view), view.mode.peek()]).toEqual([2, "command"]), settled);
    say({ type: "open", zone: `t${title!.handle}` });
    await vi.waitFor(() => expect([focusedAt(view), view.mode.peek(), view.editorOf(title) !== undefined]).toEqual([1, "edit", true]), settled);
  });
});

it("tells extensions what is selected and active, and does what they set", async () => {
  const view = await open("two.dnb");
  const heard: unknown[] = [];
  await vi.waitFor(async () => {
    heard.push(...(await seen()));
    expect(heard).toContainEqual(["active", "two.dnb"]);
  }, settled);
  view.focus(view.notebook.cells.peek()[2]!);
  await vi.waitFor(async () => {
    heard.push(...(await seen()));
    expect(heard).toContainEqual(["selected", [[2, 3]]]);
  }, settled);
  await ext("vscode.window.activeNotebookEditor.selections = [new vscode.NotebookRange(0, 2)]");
  await vi.waitFor(() => expect(view.selections.peek()).toEqual([[0, 2]]), settled);
  expect(await ext("const editor = await vscode.window.showNotebookDocument(vscode.workspace.notebookDocuments.find(({ uri }) => uri.path.endsWith('two.dnb')), { selections: [new vscode.NotebookRange(3, 4)] }); return [editor === vscode.window.activeNotebookEditor, editor.viewColumn, editor.selections.map(({ start, end }) => [start, end])]")).toEqual([true, 1, [[3, 4]]]);
});

describe("find", () => {
  const typeIn = (label: string, text: string) => {
    const input = root().querySelector<HTMLInputElement>(`.notebook-find input[aria-label="${label}"]`)!;
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return input;
  };
  const press = (input: HTMLElement, name: string, more: object = {}) => input.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...more }));
  const label = () => root().querySelector(".notebook-find .terminal-find-results")!.textContent;

  it("goes through the matches in all cells, also in the source of rendered text", async () => {
    const view = await open("one.dnb");
    view.notebook.cells.peek()[0]!.model.setValue("a title, a TITLE");
    view.takeFocus();
    await executeCommand("notebook.find");
    await vi.waitFor(() => expect(root().querySelector(".notebook-find")).not.toBeNull(), settled);
    const input = typeIn("Find", "title");
    await vi.waitFor(() => expect(label()).toBe("1 of 3"), settled);
    press(input, "Enter");
    press(input, "Enter");
    await vi.waitFor(() => expect([label(), focusedAt(view), view.editorOf(view.focused.peek())?.getSelection()?.toString()]).toEqual(["3 of 3", 1, "[1,3 -> 1,8]"]), settled);
    press(input, "Enter", { shiftKey: true });
    await vi.waitFor(() => expect([label(), focusedAt(view)]).toEqual(["2 of 3", 0]), settled);
    expect(document.activeElement).toBe(input);
    button(root(), "Match Case").click();
    await vi.waitFor(() => expect(label()).toMatch(/of 1$/), settled);
    press(input, "Escape");
    await vi.waitFor(() => expect(root().querySelector(".notebook-find")).toBeNull(), settled);
    expect(view.notebook.cells.peek().flatMap((cell) => cell.model.getAllDecorations()).filter(({ options }) => /findMatch/i.test(options.className ?? ""))).toEqual([]);
  });

  it("replaces one match or all of them", async () => {
    const view = await open("two.dnb");
    view.notebook.cells.peek()[0]!.model.setValue("x1 x2");
    view.notebook.cells.peek()[2]!.model.setValue("x3");
    await executeCommand("editor.action.startFindReplaceAction");
    await vi.waitFor(() => expect(root().querySelector(".notebook-find")).not.toBeNull(), settled);
    typeIn("Find", "x(\\d)");
    button(root(), "Use Regular Expression").click();
    await vi.waitFor(() => expect(label()).toMatch(/of 3$/), settled);
    const input = typeIn("Replace", "y$1$1");
    press(input, "Enter");
    press(input, "Enter");
    expect(texts(view)).toEqual(["y11 x2", "2", "x3", "4"]);
    await vi.waitFor(() => expect(label()).toBe("1 of 2"), settled);
    button(root(), "Replace All").click();
    expect(texts(view)).toEqual(["y11 y22", "2", "y33", "4"]);
  });
});

it("shows what a cell writes for another one, also one that an extension has just put in", async () => {
  const view = await open("one.dnb");
  const outputs = await ext(`
    const { notebook } = vscode.window.activeNotebookEditor;
    const edit = new vscode.WorkspaceEdit();
    edit.set(notebook.uri, [new vscode.NotebookEdit(new vscode.NotebookRange(1, 1), [new vscode.NotebookCellData(2, "new", "tlang")])]);
    await vscode.workspace.applyEdit(edit);
    const next = notebook.cellAt(1);
    const other = vscode.notebooks.createNotebookController("other", "draw-nb", "Other", async ([cell], _, controller) => {
      const run = controller.createNotebookCellExecution(cell);
      run.start();
      for (const text of ["1", "2"]) await run.appendOutput([new vscode.NotebookCellOutput([vscode.NotebookCellOutputItem.text(text)])], next);
      run.end(true);
    });
    await vscode.commands.executeCommand("notebook.selectKernel", { extension: "test.draw", id: "other" });
    await vscode.commands.executeCommand("notebook.cell.execute");
    other.dispose();
    return notebook.getCells().map((cell) => cell.outputs.map(({ items }) => Buffer.from(items[0].data).toString()));`);
  expect(view.selectedCells.map((cell) => cell.model.getValue())).toEqual(["a"]);
  expect(outputs).toEqual([[], ["1", "2"], [], ["old"]]);
});

it("runs no cell of a folder that is not trusted without asking", async () => {
  const view = await open("two.dnb");
  const order = () => view.notebook.cells.peek()[0]!.summary.peek()?.executionOrder;
  const trusted = trustedPaths.peek();
  trustedPaths.value = [];
  try {
    world.dialogs.length = 0;
    world.answers.push("Cancel");
    await executeCommand("notebook.cell.execute", { ranges: [{ start: 0, end: 1 }], document: view.notebook.resource });
    expect([world.dialogs.length, order()]).toEqual([1, undefined]);
  } finally {
    trustedPaths.value = trusted;
  }
  await executeCommand("notebook.cell.execute", { ranges: [{ start: 0, end: 1 }], document: view.notebook.resource });
  await vi.waitFor(() => expect(order()).toBeGreaterThan(0), settled);
  expect(world.dialogs).toHaveLength(1);
});

describe("comparison", () => {
  const drawn = () => document.querySelector<HTMLElement>(".notebook-diff");
  const parts = () => [...drawn()!.querySelectorAll(".changes-page-title, .changes-file-header, .notebook-diff-same, .notebook-diff-part")].map((one) => one.textContent!.trim());

  it("goes cell by cell, also when a file changes, and can be one of texts", async () => {
    const cells = (...all: object[]) => JSON.stringify(all);
    await writeFiles(folder, {
      "before.dnb": cells({ text: "same 1" }, { text: "same 2" }, { text: "print(value)", outputs: [{ "text/plain": "1" }] }, { text: "gone" }),
      "after.dnb": cells({ text: "same 1" }, { text: "same 2" }, { text: "print(values)", outputs: [{ "text/plain": "2" }] }, { kind: 1, text: "# New", language: "markdown" }),
    });
    await executeCommand("vscode.diff", join(folder, "before.dnb"), join(folder, "after.dnb"), "Two notebooks");
    await vi.waitFor(() => expect(drawn()).not.toBeNull(), settled);
    expect(parts()).toEqual(["3 of 5 cells are different", "2 cells are the same", "Cell 3T Lang", "Outputs", "Cell 4T Lang • Deleted", "Cell 4Markdown • Added"]);
    const tab = () => ext("const { input } = vscode.window.tabGroups.activeTabGroup.activeTab; return [input.constructor.name, input.notebookType ?? null, input.modified.path.split('/').at(-1)]");
    await vi.waitFor(async () => expect(await tab()).toEqual(["TabInputNotebookDiff", "draw-nb", "after.dnb"]), settled);
    drawn()!.querySelector<HTMLElement>(".notebook-diff-same")!.click();
    await vi.waitFor(() => expect(parts().slice(1, 4)).toEqual(["2 cells are the same", "Cell 1T Lang", "Cell 2T Lang"]), settled);

    await configuration.update("notebook.diff.ignoreOutputs", true);
    await vi.waitFor(() => expect(parts()).not.toContain("Outputs"), settled);
    await configuration.update("notebook.diff.ignoreOutputs", undefined);

    const input = editors.activeEntry.peek()!.input;
    if (input.kind !== "diff") throw new Error("This is no comparison.");
    input.modified.model.setValue(input.original.getValue());
    await vi.waitFor(() => expect(parts()[0]).toBe("The cells are the same"), settled);

    await executeCommand("notebook.diff.switchToText");
    await vi.waitFor(() => expect([drawn(), key("notebookDiff")]).toEqual([null, "text"]), settled);
    await vi.waitFor(async () => expect(await tab()).toEqual(["TabInputTextDiff", null, "after.dnb"]), settled);
    await executeCommand("notebook.diff.switchToNotebook");
    await vi.waitFor(() => expect(drawn()).not.toBeNull(), settled);

    // What the extension cannot read is still a text.
    input.modified.model.setValue("no notebook");
    await vi.waitFor(() => expect(document.querySelector(".custom-editor [role=alert]")?.textContent).toContain("cannot be compared cell by cell"), settled);
    expect(button(document.querySelector<HTMLElement>(".custom-editor [role=alert]")!, "Compare as Texts")).toBeDefined();
  });
});

it("guesses how high a cell is, also if the settings are wrong", async () => {
  const view = await open("one.dnb");
  const guess = () => estimatedHeight(view, view.notebook.cells.peek()[2]!);
  const usual = guess();
  expect(usual).toBeGreaterThan(40);
  await configuration.update("editor.fontSize", "big");
  expect(guess()).toBe(usual);
  await configuration.update("editor.fontSize", 28);
  expect(guess()).toBeGreaterThan(usual);
  await configuration.update("editor.fontSize", undefined);
});

it("has breakpoints in cells, as long as those are there", async () => {
  const { startDebug } = await import("../../debug/debugContribution");
  const { breakpoints } = await import("../../debug/debugService");
  const { describePlace } = await import("../../debug/cellBreakpoints");
  startDebug();
  const view = await open("one.dnb");
  const cell = view.notebook.cells.peek()[2]!;
  await ext("vscode.debug.onDidChangeBreakpoints(({ added, removed }) => seen.push(['breakpoints', added.length, removed.length])); vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(vscode.window.activeNotebookEditor.notebook.cellAt(2).document.uri, new vscode.Position(1, 0)))])");
  await vi.waitFor(() => expect(breakpoints.source.peek().map(({ path, line }) => [describePlace(path).name, line])).toEqual([["one.dnb (Cell 3)", 2]]), settled);
  expect(cell.model.getAllDecorations().some(({ options }) => options.glyphMarginClassName?.includes("debug-glyph"))).toBe(true);
  // It stays with its line, and goes with the cell.
  cell.model.setValue("new\nb\nc");
  view.editorOf(cell)!.focus();
  view.editorOf(cell)!.setPosition({ lineNumber: 1, column: 1 });
  await executeCommand("editor.debug.action.toggleBreakpoint");
  expect(breakpoints.source.peek().map(({ line }) => line)).toContain(1);
  view.focus(cell);
  await executeCommand("notebook.cell.delete");
  expect(breakpoints.source.peek()).toEqual([]);
});

it("marks no words of a notebook that is closed, and does not fail at it", async () => {
  const failed: unknown[] = [];
  const onFailed = (reason: unknown) => failed.push(reason);
  const others = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection").on("unhandledRejection", onFailed);
  try {
    const view = await open("one.dnb");
    const cell = view.notebook.cells.peek()[0]!;
    // Monaco keeps the word at the cursor, and looks for it in each editor that comes after.
    view.editorOf(cell)!.focus();
    view.editorOf(cell)!.setPosition({ lineNumber: 1, column: 2 });
    await new Promise((done) => setTimeout(done, 100));
    await closeEntries(editors.activeGroup.value, [...editors.activeGroup.value.editors.value]);
    await vi.waitFor(() => expect(cell.model.isDisposed()).toBe(true), settled);
    await open("two.dnb");
    await new Promise((done) => setTimeout(done, 50));
    expect(failed).toEqual([]);
  } finally {
    process.off("unhandledRejection", onFailed);
    for (const listener of others) process.on("unhandledRejection", listener);
  }
});

it("shows line numbers if the settings say so", async () => {
  const view = await open("two.dnb");
  await executeCommand("notebook.toggleLineNumbers");
  await vi.waitFor(() => expect(configuration.get("notebook.lineNumbers")).toBe("on"), settled);
  await vi.waitFor(() => expect([...view.editors.peek().values()].map((editor) => editor.getRawOptions().lineNumbers)).toEqual(["on", "on", "on", "on"]), settled);
});
