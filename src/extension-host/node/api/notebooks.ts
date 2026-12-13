// Notebooks as extensions see them (SRS EXT-15): copies of those that are
// open in the window, with their cells. Serializers read and write files,
// and controllers (kernels) run cells.

import type * as vscode from "vscode";
import { changeOutputs, type CellData, type CellRange, type ContentOptions, type HostNotebooks, type KernelData, type Metadata, type NotebookChange, type NotebookEditorData, type NotebookState, type Output, type OutputChange, type StatusItem, type Summary } from "../../protocol/notebooks";
import { cancelled } from "../../protocol/rpc";
import type { EditData, UriLike } from "../../protocol/services";
import { packMessage, unpackMessage } from "../../protocol/webviews";
import { fromWorkspaceEdit, tokenFor } from "../convert";
import { fromItem, fromNotebook, fromOutput, idOf, toOutput } from "../convertNotebooks";
import type { Extension } from "../extension";
import type { Host } from "../host";
import type { KeptLists } from "../kept";
import { registerReference } from "../references";
import { isUri, NotebookRange, WorkspaceEdit } from "./basics";
import type { BuiltInCommand } from "./commands";
import { askListeners, callWaiting, type Document, type Documents } from "./documents";
import { NotebookCellStatusBarAlignment, NotebookControllerAffinity, NotebookEditorRevealType } from "./enums";
import { CancellationTokenSource, Disposable, EventEmitter, NO_CANCELLATION } from "./events";
import { NotebookCellData, NotebookCellOutput, NotebookData } from "./objects";

/** How long all extensions together may hold up a save. Writing a notebook takes longer than a text, so this does too. */
const SAVE_LIMIT = 5000;

const toRanges = (ranges: readonly CellRange[]): NotebookRange[] => ranges.map(([start, end]) => new NotebookRange(start, end));
const fromRanges = (ranges: readonly vscode.NotebookRange[]): CellRange[] => ranges.map(({ start, end }) => [start, end]);

// ---- Notebooks ----

class Cell {
  metadata: Metadata;
  outputs: readonly Output[];
  summary: Summary | undefined;
  /** What extensions have of the outputs. The same objects as long as they are the same. */
  private known = new Map<Output, NotebookCellOutput>();
  private list: readonly vscode.NotebookCellOutput[] | undefined;
  readonly handle: number;
  readonly kind: vscode.NotebookCellKind;
  readonly api: vscode.NotebookCell;

  constructor(
    data: CellData,
    readonly document: Document,
    notebook: Notebook,
  ) {
    ({ handle: this.handle, kind: this.kind, outputs: this.outputs, summary: this.summary } = data);
    this.metadata = data.metadata ?? {};
    const cell = this;
    this.api = Object.freeze<vscode.NotebookCell>({
      get index() {
        return notebook.cells.indexOf(cell);
      },
      notebook: notebook.api,
      kind: this.kind,
      document: document.api,
      get metadata() {
        return cell.metadata;
      },
      get outputs() {
        return cell.apiOutputs;
      },
      get executionSummary() {
        return cell.summary;
      },
    });
  }

  get apiOutputs(): readonly vscode.NotebookCellOutput[] {
    this.list ??= this.outputs.map((output) => {
      const api = this.known.get(output) ?? toOutput(output);
      this.known.set(output, api);
      return api;
    });
    return this.list;
  }

  setOutputs(outputs: readonly Output[]): void {
    this.outputs = outputs;
    this.list = undefined;
    for (const output of this.known.keys()) if (!outputs.includes(output)) this.known.delete(output);
  }

  get content(): vscode.NotebookCellData {
    const data = new NotebookCellData(this.kind, this.document.text(), this.document.language);
    return Object.assign(data, { metadata: this.metadata, outputs: this.outputs.map(toOutput), executionSummary: this.summary });
  }
}

class Notebook {
  cells: Cell[] = [];
  metadata: Metadata;
  dirty: boolean;
  version = 0;
  closed = false;
  readonly uri: vscode.Uri;
  readonly type: string;
  readonly api: vscode.NotebookDocument;

  constructor(data: NotebookState, save: (uri: vscode.Uri) => Promise<boolean>) {
    this.uri = data.uri as vscode.Uri;
    this.type = data.type;
    this.metadata = data.metadata ?? {};
    this.dirty = data.dirty;
    const notebook = this;
    this.api = Object.freeze<vscode.NotebookDocument>({
      get uri() {
        return notebook.uri;
      },
      notebookType: this.type,
      get version() {
        return notebook.version;
      },
      get isDirty() {
        return notebook.dirty;
      },
      get isUntitled() {
        return notebook.uri.scheme === "untitled";
      },
      get isClosed() {
        return notebook.closed;
      },
      get metadata() {
        return notebook.metadata;
      },
      get cellCount() {
        return notebook.cells.length;
      },
      cellAt: (index) => notebook.cells[Math.min(Math.max(0, Math.floor(index) || 0), notebook.cells.length - 1)]?.api as vscode.NotebookCell,
      getCells: (range) => (range ? notebook.inside(range) : notebook.cells).map(({ api }) => api),
      save: () => (notebook.closed ? Promise.reject(new Error("Notebook has been closed")) : save(notebook.uri)),
    });
  }

  private inside({ start, end }: vscode.NotebookRange): Cell[] {
    return this.cells.slice(Math.max(0, start), Math.max(0, end));
  }
  byHandle(handle: number): Cell | undefined {
    return this.cells.find((cell) => cell.handle === handle);
  }

  get content(): vscode.NotebookData {
    return Object.assign(new NotebookData(this.cells.map((cell) => cell.content)), { metadata: this.metadata });
  }
}

// ---- Editors ----

class Editor {
  selections: NotebookRange[];
  visible: NotebookRange[];
  column: number | undefined;
  readonly api: vscode.NotebookEditor;

  constructor(
    readonly id: string,
    readonly notebook: Notebook,
    data: NotebookEditorData,
    host: Host,
  ) {
    this.selections = toRanges(data.selections);
    this.visible = toRanges(data.visible);
    this.column = data.column;
    const editor = this;
    const select = (ranges: readonly vscode.NotebookRange[]) => {
      if (!Array.isArray(ranges) || !ranges.every(NotebookRange.is)) throw new Error("Illegal argument: selections must be an array of NotebookRange");
      editor.selections = toRanges(fromRanges(ranges));
      host.window.notebooks.onSetSelections(id, fromRanges(ranges));
    };
    this.api = Object.freeze<vscode.NotebookEditor>({
      notebook: notebook.api,
      get selection() {
        return editor.selections[0] ?? new NotebookRange(0, 0);
      },
      set selection(range) {
        select([range]);
      },
      get selections() {
        return editor.selections;
      },
      set selections(ranges) {
        select(ranges);
      },
      get visibleRanges() {
        return editor.visible;
      },
      get viewColumn() {
        return editor.column;
      },
      revealRange: ({ start, end }, type = NotebookEditorRevealType.Default) => host.window.notebooks.onReveal(id, [start, end], type),
    });
  }
}

// ---- Kernels ----

class Kernel {
  readonly selected = new Set<string>();
  readonly selectionChanged = new EventEmitter<{ readonly notebook: vscode.NotebookDocument; readonly selected: boolean }>();
  handler: vscode.NotebookController["executeHandler"];
  private sending = false;
  disposed = false;
  readonly api: vscode.NotebookController;

  constructor(
    readonly handle: number,
    readonly extension: Extension,
    private readonly data: KernelData,
    id: string,
    handler: vscode.NotebookController["executeHandler"] | undefined,
    private readonly owner: Notebooks,
  ) {
    const kernel = this;
    const { window } = owner.host;
    this.handler = handler ?? (() => console.warn(`The kernel ${data.id} has nothing that runs cells.`));
    let interrupt: vscode.NotebookController["interruptHandler"];
    const field = <K extends keyof KernelData>(key: K) => ({ enumerable: true, get: () => data[key], set: (value: KernelData[K]) => ((data[key] = value), kernel.send()) });
    const api = {
      id,
      notebookType: data.type,
      onDidChangeSelectedNotebooks: extension.event(this.selectionChanged.event),
      get executeHandler() {
        return kernel.handler;
      },
      set executeHandler(value) {
        kernel.handler = value ?? kernel.handler;
      },
      get interruptHandler() {
        return interrupt;
      },
      set interruptHandler(value) {
        interrupt = value;
        data.interrupts = !!value;
        kernel.send();
      },
      createNotebookCellExecution: (cell: vscode.NotebookCell) => owner.createExecution(kernel, cell),
      updateNotebookAffinity: (notebook: vscode.NotebookDocument, affinity: vscode.NotebookControllerAffinity) => window.notebooks.onAffinity(handle, notebook.uri, affinity === NotebookControllerAffinity.Preferred),
      dispose: () => {
        if (kernel.disposed) return;
        kernel.disposed = true;
        owner.forget(kernel);
        window.notebooks.onKernelGone(handle);
      },
    };
    for (const [name, key] of [["label", "label"], ["description", "description"], ["detail", "detail"], ["supportedLanguages", "languages"], ["supportsExecutionOrder", "order"]] as const) Object.defineProperty(api, name, field(key));
    this.api = api as unknown as vscode.NotebookController;
    // At once: the extension may name it in a command that it runs next.
    window.notebooks.onKernel(handle, { ...data });
  }

  /** Extensions set one thing after the other, which goes out together. */
  private send(): void {
    if (this.sending) return;
    this.sending = true;
    queueMicrotask(() => {
      this.sending = false;
      if (!this.disposed) this.owner.host.window.notebooks.onKernel(this.handle, { ...this.data });
    });
  }
}

/** A cell that runs. */
class Execution {
  private state: "waiting" | "running" | "ended" = "waiting";
  private order: number | undefined;
  readonly source = new CancellationTokenSource();
  readonly api: vscode.NotebookCellExecution;

  constructor(
    readonly cell: Cell,
    readonly notebook: Notebook,
    owner: Notebooks,
    private readonly ended: () => void,
  ) {
    const execution = this;
    const { window } = owner.host;
    const tell = (state: Parameters<typeof window.notebooks.onRun>[2]) => window.notebooks.onRun(notebook.uri, cell.handle, state);
    const change = (change: OutputChange, other?: vscode.NotebookCell): Promise<void> => {
      if (execution.state === "waiting") throw new Error("Must call start before modifying cell output");
      if (execution.state === "ended") throw new Error("Cannot modify cell output after calling resolve");
      return owner.sendOutput(notebook, other ? owner.cellOf(other) : cell, change);
    };
    const list = <T>(one: T | readonly T[]): readonly T[] => (Array.isArray(one) ? (one as readonly T[]) : [one as T]);
    this.api = Object.freeze<vscode.NotebookCellExecution>({
      cell: cell.api,
      token: this.source.token,
      get executionOrder() {
        return execution.order;
      },
      set executionOrder(order) {
        execution.order = order;
        tell({ kind: "order", order });
      },
      start: (time) => {
        if (execution.state !== "waiting") throw new Error("Cell execution has already started");
        execution.state = "running";
        tell({ kind: "started", time });
      },
      end: (success, time) => {
        if (execution.state === "ended") throw new Error("Cannot resolve a cell execution twice");
        execution.state = "ended";
        ended();
        tell({ kind: "ended", success, time });
      },
      clearOutput: (other) => change({ kind: "replace", outputs: [] }, other),
      replaceOutput: (outputs, other) => change({ kind: "replace", outputs: list(outputs).map(fromOutput) }, other),
      appendOutput: (outputs, other) => change({ kind: "append", outputs: list(outputs).map(fromOutput) }, other),
      replaceOutputItems: (items, output) => change({ kind: "replaceItems", output: idOf(output), items: list(items).map(fromItem) }, owner.holderOf(notebook, output)),
      appendOutputItems: (items, output) => change({ kind: "appendItems", output: idOf(output), items: list(items).map(fromItem) }, owner.holderOf(notebook, output)),
    });
    tell({ kind: "waiting" });
  }

  /** The notebook is gone, or the host ends it. */
  drop(): void {
    if (this.state === "ended") return;
    this.state = "ended";
    this.source.cancel();
    this.ended();
  }
}

// ---- All of it ----

interface Serializer {
  extension: Extension;
  serializer: vscode.NotebookSerializer;
}
interface StatusProvider {
  extension: Extension;
  provider: vscode.NotebookCellStatusBarItemProvider;
}

export class Notebooks {
  private readonly all = new Map<string, Notebook>();
  private readonly serializers = new Map<string, Serializer>();
  private readonly kernels = new Map<number, Kernel>();
  private readonly executions = new Map<Cell, Execution>();
  /** Cells that were given to a kernel and cancelled before it came to them. */
  private readonly notWanted = new WeakSet<Cell>();
  private readonly providers = new Map<number, StatusProvider>();
  private readonly messaging = new Map<string, EventEmitter<{ readonly editor: vscode.NotebookEditor; readonly message: unknown }>>();
  private readonly willSave = new Set<{ extension: Extension; listener: (event: vscode.NotebookDocumentWillSaveEvent) => unknown }>();
  /** What the window has not answered yet. */
  private readonly sent = new Map<number, OutputChange>();
  private editors = new Map<string, Editor>();
  private activeId: string | undefined;
  private last = 0;

  readonly opened = new EventEmitter<vscode.NotebookDocument>();
  readonly closed = new EventEmitter<vscode.NotebookDocument>();
  readonly changed = new EventEmitter<vscode.NotebookDocumentChangeEvent>();
  readonly saved = new EventEmitter<vscode.NotebookDocument>();
  readonly activeChanged = new EventEmitter<vscode.NotebookEditor | undefined>();
  readonly visibleChanged = new EventEmitter<readonly vscode.NotebookEditor[]>();
  readonly selectionChanged = new EventEmitter<vscode.NotebookEditorSelectionChangeEvent>();
  readonly rangesChanged = new EventEmitter<vscode.NotebookEditorVisibleRangesChangeEvent>();

  constructor(
    readonly host: Host,
    private readonly documents: Documents,
    private readonly kept: KeptLists,
  ) {
    // What the menus of a cell give to their commands.
    registerReference("notebookCell", (data) => {
      const { uri, handle } = data as { uri: UriLike; handle: number };
      return this.get(uri)?.byHandle(handle)?.api;
    });
    // The text of a cell is a document, and a change of it is one of the notebook.
    documents.changed.event(({ document, contentChanges }) => {
      if (!contentChanges.length) return;
      const found = this.cellAt(document.uri);
      if (!found) return;
      const { notebook, cell } = found;
      notebook.version++;
      this.changed.fire(Object.freeze({ notebook: notebook.api, metadata: undefined, contentChanges: [], cellChanges: [{ cell: cell.api, document, metadata: undefined, outputs: undefined, executionSummary: undefined }] }));
    });
  }

  get(uri: { toString(): string }): Notebook | undefined {
    return this.all.get(uri.toString());
  }
  /** The notebook that a text is a cell of. */
  cellAt(uri: { toString(): string }): { notebook: Notebook; cell: Cell } | undefined {
    const address = uri.toString();
    for (const notebook of this.all.values()) {
      const cell = notebook.cells.find(({ document }) => document.uri.toString() === address);
      if (cell) return { notebook, cell };
    }
    return undefined;
  }
  cellOf(api: vscode.NotebookCell): Cell {
    const cell = this.get(api.notebook.uri)?.cells.find((one) => one.api === api);
    if (!cell) throw new Error("The cell is not in an open notebook.");
    return cell;
  }
  /** The cell that has an output, if it is another one than the one that runs. */
  holderOf(notebook: Notebook, output: vscode.NotebookCellOutput): vscode.NotebookCell | undefined {
    return notebook.cells.find(({ outputs }) => outputs.some(({ id }) => id === idOf(output)))?.api;
  }
  forget(kernel: Kernel): void {
    this.kernels.delete(kernel.handle);
  }

  sendOutput(notebook: Notebook, cell: Cell, change: OutputChange): Promise<void> {
    const number = ++this.last;
    this.sent.set(number, change);
    return this.host.window.notebooks.output(notebook.uri, cell.handle, change, number).finally(() => this.sent.delete(number));
  }

  // ---- From the window ----

  readonly service: HostNotebooks = {
    read: async (type, content, cancel) => {
      const { extension, serializer } = await this.serializerOf(type);
      return fromNotebook(await extension.run(() => serializer.deserializeNotebook(content, tokenFor(cancel))));
    },
    write: async (uri, cancel) => {
      const notebook = this.found(uri);
      const { extension, serializer } = await this.serializerOf(notebook.type);
      const bytes = await extension.run(() => serializer.serializeNotebook(notebook.content, tokenFor(cancel)));
      if (!(bytes instanceof Uint8Array)) throw new Error("The serializer gave no bytes.");
      return bytes;
    },
    onOpened: (data) => {
      const notebook = new Notebook(data, (uri) => this.host.window.notebooks.save(uri));
      // Who hears of a cell's text finds the notebook that it is in.
      this.all.set(notebook.uri.toString(), notebook);
      const documents = this.addCells(notebook, 0, 0, data.cells);
      for (const { api } of documents) this.documents.opened.fire(api);
      this.opened.fire(notebook.api);
    },
    onClosed: (uri) => {
      const notebook = this.get(uri);
      if (!notebook) return;
      for (const cell of notebook.cells) {
        this.executions.get(cell)?.drop();
        this.documents.service.onClosed(cell.document.uri);
      }
      this.all.delete(uri.toString());
      notebook.closed = true;
      for (const kernel of this.kernels.values()) kernel.selected.delete(uri.toString());
      this.closed.fire(notebook.api);
    },
    onChanged: (uri, changes, dirty) => this.change(uri, changes, dirty),
    onDirty: (uri, dirty) => {
      const notebook = this.get(uri);
      if (notebook) notebook.dirty = dirty;
    },
    willSave: (uri, reason) => this.askBeforeSave(uri, reason),
    onSaved: (uri) => {
      const notebook = this.get(uri);
      if (!notebook) return;
      notebook.dirty = false;
      this.saved.fire(notebook.api);
    },

    onEditors: (visible, active) => this.setEditors(visible, active),
    onSelections: (id, selections) => {
      const editor = this.editors.get(id);
      if (!editor) return;
      editor.selections = toRanges(selections);
      this.selectionChanged.fire(Object.freeze({ notebookEditor: editor.api, selections: editor.selections }));
    },
    onVisible: (id, ranges) => {
      const editor = this.editors.get(id);
      if (!editor) return;
      editor.visible = toRanges(ranges);
      this.rangesChanged.fire(Object.freeze({ notebookEditor: editor.api, visibleRanges: editor.visible }));
    },

    onKernel: (handle, uri, selected) => {
      const kernel = this.kernels.get(handle);
      const notebook = this.get(uri);
      if (!kernel || !notebook || kernel.selected.has(uri.toString()) === selected) return;
      if (selected) kernel.selected.add(uri.toString());
      else kernel.selected.delete(uri.toString());
      kernel.selectionChanged.fire(Object.freeze({ notebook: notebook.api, selected }));
    },
    run: async (handle, uri, handles) => {
      const kernel = this.kernels.get(handle);
      const notebook = this.found(uri);
      if (!kernel) throw new Error("The kernel is not there any more.");
      const cells = handles.flatMap((one) => notebook.byHandle(one) ?? []);
      for (const cell of cells) this.notWanted.delete(cell);
      await kernel.extension.run(() => kernel.handler.call(kernel.api, cells.map(({ api }) => api), notebook.api, kernel.api));
    },
    interrupt: async (handle, uri) => {
      const kernel = this.kernels.get(handle);
      const notebook = this.found(uri);
      const interrupt = kernel?.api.interruptHandler;
      if (kernel && interrupt) await kernel.extension.run(() => interrupt.call(kernel.api, notebook.api));
    },
    onCancelled: (uri, handles) => {
      const notebook = this.get(uri);
      for (const handle of handles) {
        const cell = notebook?.byHandle(handle);
        if (!cell) continue;
        const execution = this.executions.get(cell);
        if (execution) execution.source.cancel();
        else this.notWanted.add(cell);
      }
    },
    statusItems: async (id, uri, handle, cancel) => {
      const entry = this.providers.get(id);
      const cell = this.get(uri)?.byHandle(handle);
      if (!entry || !cell) return { items: [] };
      const found = await entry.extension.run(() => entry.provider.provideCellStatusBarItems(cell.api, tokenFor(cancel)));
      const kept = this.kept.make<never>(entry.extension);
      const items = [found ?? []].flat().map((item): StatusItem => {
        const command = typeof item.command === "string" ? { id: item.command, title: "" } : kept.command(item.command);
        return { text: String(item.text), right: item.alignment === NotebookCellStatusBarAlignment.Right, priority: item.priority, tooltip: item.tooltip, command, label: item.accessibilityInformation?.label };
      });
      return { items, kept: kept.id };
    },
    onRendererMessage: (renderer, id, message) => {
      const editor = this.editors.get(id);
      if (editor) this.messaging.get(renderer)?.fire(Object.freeze({ editor: editor.api, message: unpackMessage(message) }));
    },
  };

  private found(uri: UriLike): Notebook {
    const notebook = this.get(uri);
    if (!notebook) throw new Error(`${uri.toString()} is not open.`);
    return notebook;
  }

  private async serializerOf(type: string): Promise<Serializer> {
    for (const event of [`onNotebookSerializer:${type}`, `onNotebook:${type}`]) await this.host.activator.activateByEvent(event);
    const found = this.serializers.get(type);
    if (!found) throw new Error(`No extension reads and writes notebooks of the type '${type}'.`);
    return found;
  }

  /** Gives the texts that are new. `moving`: cells that were taken out just now, which stay what they are. */
  private addCells(notebook: Notebook, start: number, removed: number, added: readonly CellData[], moving?: ReadonlyMap<number, Cell>): Document[] {
    const opened: Document[] = [];
    const cells = added.map((data) => {
      const known = moving?.get(data.handle);
      if (known) return known;
      const document = this.documents.add(data.document);
      opened.push(document);
      return new Cell(data, document, notebook);
    });
    notebook.cells.splice(start, removed, ...cells);
    return opened;
  }

  private change(uri: UriLike, changes: readonly NotebookChange[], dirty: boolean): void {
    const notebook = this.get(uri);
    if (!notebook) return;
    notebook.version++;
    notebook.dirty = dirty;
    let metadata: Metadata | undefined;
    const contentChanges: vscode.NotebookDocumentContentChange[] = [];
    const byCell = new Map<Cell, { -readonly [K in keyof vscode.NotebookDocumentCellChange]: vscode.NotebookDocumentCellChange[K] }>();
    const of = (handle: number) => {
      const cell = notebook.byHandle(handle);
      if (!cell) return undefined;
      const known = byCell.get(cell) ?? { cell: cell.api, document: undefined, metadata: undefined, outputs: undefined, executionSummary: undefined };
      byCell.set(cell, known);
      return { cell, change: known };
    };
    const opened: Document[] = [];
    const gone = new Map<number, Cell>();
    for (const one of changes) {
      if (one.kind === "cells") {
        const removed = notebook.cells.slice(one.start, one.start + one.removed);
        for (const cell of removed) gone.set(cell.handle, cell);
        opened.push(...this.addCells(notebook, one.start, one.removed, one.added, gone));
        contentChanges.push(Object.freeze({ range: new NotebookRange(one.start, one.start + one.removed), addedCells: notebook.cells.slice(one.start, one.start + one.added.length).map(({ api }) => api), removedCells: removed.map(({ api }) => api) }));
      } else if (one.kind === "metadata") {
        metadata = notebook.metadata = one.metadata ?? {};
      } else {
        const found = of(one.cell);
        if (!found) continue;
        const { cell, change } = found;
        if (one.kind === "cellMetadata") change.metadata = cell.metadata = one.metadata ?? {};
        else if (one.kind === "summary") change.executionSummary = (cell.summary = one.summary) ?? {};
        else {
          const sent = one.kind === "sent" ? this.sent.get(one.number) : undefined;
          if (one.kind === "sent" && !sent) continue;
          cell.setOutputs(one.kind === "outputs" ? one.outputs : changeOutputs(cell.outputs, sent!));
          change.outputs = cell.apiOutputs;
        }
      }
    }
    for (const { api } of opened) this.documents.opened.fire(api);
    this.changed.fire(Object.freeze({ notebook: notebook.api, metadata, contentChanges, cellChanges: [...byCell.values()].map((change) => Object.freeze(change)) }));
    // One that moved is gone from one place and back in another.
    for (const cell of gone.values()) {
      if (notebook.byHandle(cell.handle)) continue;
      this.executions.get(cell)?.drop();
      this.documents.service.onClosed(cell.document.uri);
    }
  }

  private async askBeforeSave(uri: UriLike, reason: number): Promise<EditData[]> {
    const notebook = this.get(uri);
    if (!notebook) return [];
    const source = new CancellationTokenSource();
    const asked = [...this.willSave].map(({ extension, listener }) => async (limit: number): Promise<EditData[]> => {
      const { results, late } = await callWaiting(extension, listener as (event: object) => unknown, { notebook: notebook.api, reason, token: source.token }, limit);
      if (late) this.host.log("warn", `It took too long before ${uri.toString()} was saved, so the save went on without it.`, extension.id);
      return (await Promise.all(results.map((result) => (result instanceof WorkspaceEdit ? fromWorkspaceEdit(result) : [])))).flat();
    });
    const edits = (await askListeners(asked, SAVE_LIMIT)).flat();
    source.cancel();
    return edits;
  }

  private setEditors(visible: readonly NotebookEditorData[], active: string | undefined): void {
    const before = this.editors;
    const next = new Map<string, Editor>();
    for (const data of visible) {
      const notebook = this.get(data.uri);
      if (!notebook) continue;
      const known = before.get(data.id);
      const editor = known?.notebook === notebook ? known : new Editor(data.id, notebook, data, this.host);
      editor.column = data.column;
      next.set(data.id, editor);
    }
    this.editors = next;
    if (next.size !== before.size || [...next].some(([id, editor]) => before.get(id) !== editor)) this.visibleChanged.fire(this.visible);
    const now = active !== undefined && next.has(active) ? active : undefined;
    if (now === this.activeId) return;
    this.activeId = now;
    this.activeChanged.fire(this.active);
  }
  get visible(): vscode.NotebookEditor[] {
    return [...this.editors.values()].map(({ api }) => api);
  }
  get active(): vscode.NotebookEditor | undefined {
    return this.activeId === undefined ? undefined : this.editors.get(this.activeId)?.api;
  }

  // ---- From extensions ----

  createExecution(kernel: Kernel, api: vscode.NotebookCell): vscode.NotebookCellExecution {
    if (kernel.disposed) throw new Error("notebook controller is DISPOSED");
    const { notebook } = api;
    if (!kernel.selected.has(notebook.uri.toString())) throw new Error("notebook controller is NOT associated to notebook");
    const cell = this.cellOf(api);
    if (this.executions.has(cell)) throw new Error(`The cell ${cell.document.uri.toString()} is running already.`);
    const execution = new Execution(cell, this.found(notebook.uri), this, () => this.executions.delete(cell));
    this.executions.set(cell, execution);
    if (this.notWanted.delete(cell)) execution.source.cancel();
    return execution.api;
  }

  private async open(what: vscode.Uri | string, content?: vscode.NotebookData): Promise<vscode.NotebookDocument> {
    const { notebooks } = this.host.window;
    if (isUri(what)) {
      const known = this.get(what);
      if (known) return known.api;
      await notebooks.open(what);
      return this.given(what);
    }
    if (typeof what !== "string") throw new Error("Invalid argument");
    return this.given(await notebooks.create(what, content && fromNotebook(content)));
  }
  private given(uri: UriLike): vscode.NotebookDocument {
    const notebook = this.get(uri);
    if (!notebook) throw cancelled();
    return notebook.api;
  }

  private async show(notebook: vscode.NotebookDocument, { viewColumn, preserveFocus, preview, selections }: vscode.NotebookDocumentShowOptions = {}): Promise<vscode.NotebookEditor> {
    const id = await this.host.window.notebooks.show(notebook.uri, { column: viewColumn, preserveFocus, preview, selections: selections && fromRanges(selections) });
    const editor = id === undefined ? undefined : this.editors.get(id);
    if (!editor) throw new Error(`Could NOT open editor for "${notebook.uri.toString()}".`);
    return editor.api;
  }

  private createController(extension: Extension, id: string, type: string, label: string, handler?: vscode.NotebookController["executeHandler"]): vscode.NotebookController {
    const name = `${extension.id}/${id}`;
    for (const kernel of this.kernels.values()) if (kernel.extension === extension && kernel.api.id === id) throw new Error(`notebook controller with id '${id}' ALREADY exist`);
    const handle = ++this.last;
    const kernel = new Kernel(handle, extension, { id: name, extension: extension.id, type, label: label || extension.id, order: false, interrupts: false }, id, handler, this);
    this.kernels.set(handle, kernel);
    return kernel.api;
  }

  /** The commands with which extensions read and write notebooks of any type. */
  commands(): [string, BuiltInCommand][] {
    const typeOf = (value: unknown) => {
      if (typeof value !== "string" || !value) throw new Error("Illegal argument: the type of the notebook must be a text.");
      return value;
    };
    return Object.entries<BuiltInCommand>({
      "vscode.executeDataToNotebook": async (_extension, [type, bytes]) => {
        if (!(bytes instanceof Uint8Array)) throw new Error("Illegal argument: the data must be a Uint8Array.");
        const { extension, serializer } = await this.serializerOf(typeOf(type));
        return extension.run(() => serializer.deserializeNotebook(bytes, NO_CANCELLATION));
      },
      "vscode.executeNotebookToData": async (_extension, [type, data]) => {
        if (!(data instanceof NotebookData)) throw new Error("Illegal argument: the notebook must be a NotebookData.");
        const { extension, serializer } = await this.serializerOf(typeOf(type));
        return extension.run(() => serializer.serializeNotebook(data, NO_CANCELLATION));
      },
      "vscode.resolveNotebookContentProviders": () =>
        this.host.extensions.all.flatMap(({ manifest }) => {
          const list = manifest.contributes.notebooks;
          return (Array.isArray(list) ? (list as { type?: unknown; displayName?: unknown; selector?: { filenamePattern?: string }[] }[]) : []).map(({ type, displayName, selector = [] }) => ({ viewType: type, displayName, options: {}, filenamePattern: selector.flatMap(({ filenamePattern }) => filenamePattern ?? []) }));
        }),
    });
  }

  workspaceApi(extension: Extension) {
    const part = this;
    const { notebooks } = this.host.window;
    return {
      get notebookDocuments() {
        return [...part.all.values()].map(({ api }) => api);
      },
      openNotebookDocument: ((what: vscode.Uri | string, content?: vscode.NotebookData) => this.open(what, content)) as typeof vscode.workspace.openNotebookDocument,
      registerNotebookSerializer: (type: string, serializer: vscode.NotebookSerializer, options: vscode.NotebookDocumentContentOptions = {}) => {
        if (typeof type !== "string" || !type.trim()) throw new Error("viewType cannot be empty or just whitespace");
        if (this.serializers.has(type)) throw new Error(`There is a serializer for '${type}' already.`);
        const entry: Serializer = { extension, serializer };
        this.serializers.set(type, entry);
        const names = (of: { [key: string]: boolean | undefined } | undefined) => Object.keys(of ?? {}).filter((name) => of![name]);
        notebooks.onSerializer(type, { transientOutputs: options.transientOutputs, transientCellMetadata: names(options.transientCellMetadata), transientDocumentMetadata: names(options.transientDocumentMetadata) } satisfies ContentOptions);
        return new Disposable(() => {
          if (this.serializers.get(type) !== entry) return;
          this.serializers.delete(type);
          notebooks.onSerializerGone(type);
        });
      },
      onDidOpenNotebookDocument: extension.event(this.opened.event),
      onDidCloseNotebookDocument: extension.event(this.closed.event),
      onDidChangeNotebookDocument: extension.event(this.changed.event),
      onDidSaveNotebookDocument: extension.event(this.saved.event),
      onWillSaveNotebookDocument: ((listener, thisArgs, disposables) => {
        const entry = { extension, listener: (event: vscode.NotebookDocumentWillSaveEvent) => listener.call(thisArgs, event) };
        this.willSave.add(entry);
        const registration = new Disposable(() => this.willSave.delete(entry));
        if (Array.isArray(disposables)) disposables.push(registration);
        return registration;
      }) as vscode.Event<vscode.NotebookDocumentWillSaveEvent>,
    };
  }

  windowApi(extension: Extension) {
    const part = this;
    return {
      get visibleNotebookEditors() {
        return part.visible;
      },
      get activeNotebookEditor() {
        return part.active;
      },
      onDidChangeVisibleNotebookEditors: extension.event(this.visibleChanged.event),
      onDidChangeActiveNotebookEditor: extension.event(this.activeChanged.event),
      onDidChangeNotebookEditorSelection: extension.event(this.selectionChanged.event),
      onDidChangeNotebookEditorVisibleRanges: extension.event(this.rangesChanged.event),
      showNotebookDocument: (notebook: vscode.NotebookDocument, options?: vscode.NotebookDocumentShowOptions) => this.show(notebook, options),
    };
  }

  api(extension: Extension): typeof vscode.notebooks {
    const { notebooks } = this.host.window;
    return {
      createNotebookController: (id, type, label, handler) => this.createController(extension, id, type, label, handler),
      registerNotebookCellStatusBarItemProvider: (type, provider) => {
        const id = ++this.last;
        this.providers.set(id, { extension, provider });
        notebooks.onStatusProvider(id, type);
        const listening = provider.onDidChangeCellStatusBarItems && extension.event(provider.onDidChangeCellStatusBarItems)(() => notebooks.onStatusChanged(id));
        return new Disposable(() => {
          listening?.dispose();
          if (this.providers.delete(id)) notebooks.onStatusProviderGone(id);
        });
      },
      createRendererMessaging: (renderer) => {
        const own = [extension.data.manifest.contributes as { notebookRenderer?: unknown } | undefined].flatMap((contributes) => (Array.isArray(contributes?.notebookRenderer) ? (contributes.notebookRenderer as { id?: unknown }[]) : []));
        if (!own.some(({ id }) => id === renderer)) throw new Error(`Extensions may only call createRendererMessaging() for renderers they contribute (got ${renderer})`);
        const messages = this.messaging.get(renderer) ?? new EventEmitter<{ readonly editor: vscode.NotebookEditor; readonly message: unknown }>();
        this.messaging.set(renderer, messages);
        return {
          onDidReceiveMessage: extension.event(messages.event),
          postMessage: (message, editor) => {
            const target = editor && [...this.editors.values()].find(({ api }) => api === editor);
            // An editor that is closed gets nothing.
            return editor && !target ? Promise.resolve(false) : notebooks.post(renderer, packMessage(message), target?.id);
          },
        };
      },
    };
  }
}
