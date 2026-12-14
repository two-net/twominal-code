// What is in an open notebook (SRS EXT-15): its cells, their outputs, and
// whether something is not saved. The window has the notebook, and the
// extension host gets a copy of it.
//
// The text of a cell is a Monaco text with its own undo. What happens to
// the cells themselves (added, moved, removed, another language) can be
// undone here. A cell that comes back with that is the very same one, so
// its text can be undone further.

import { batch, computed, signal, type ReadonlySignal } from "@preact/signals";
import { Emitter } from "../../base/event";
import { t } from "../../base/l10n";
import { applyModelOptions, monaco } from "../../editor-core/monaco";
import { minimalLineEdit } from "../../editor-core/textEdits";
import { changeOutputs, CODE, MARKUP, type CellContent, type CellKind, type ContentOptions, type Metadata, type NotebookContent, type Output, type OutputChange, type Summary } from "../../extension-host/protocol/notebooks";

export const CELL_SCHEME = "vscode-notebook-cell";

/** What a kernel is doing with a cell now. */
export type CellRun = { state: "waiting" } | { state: "running"; since: number };

let lastHandle = 0;
const isKnown = (language: string) => monaco.languages.getLanguages().some(({ id }) => id === language);

export class Cell {
  /** Its number among all cells of the window. */
  readonly handle = ++lastHandle;
  readonly kind: CellKind;
  readonly model: monaco.editor.ITextModel;
  /** Also one that nothing in the app knows, as it goes back into the file. */
  readonly language;
  readonly metadata;
  readonly outputs;
  readonly summary;
  readonly run = signal<CellRun | undefined>(undefined);
  /** Its text is another than in the file. */
  readonly changed = signal(false);
  private savedVersion: number;

  constructor(notebook: monaco.Uri, { kind, text, language, metadata, outputs, summary }: CellContent) {
    this.kind = kind;
    this.language = signal(language || "plaintext");
    this.metadata = signal<Metadata>(metadata ?? {});
    this.outputs = signal<readonly Output[]>(outputs);
    this.summary = signal<Summary | undefined>(summary);
    const uri = notebook.with({ scheme: CELL_SCHEME, fragment: `c${String(this.handle).padStart(7, "0")}` });
    this.model = monaco.editor.createModel(text, this.language.peek(), uri);
    applyModelOptions(this.model, notebook.scheme === "file" ? notebook.fsPath : undefined);
    this.savedVersion = this.version;
    this.model.onDidChangeContent(() => this.compare());
    // Chosen for the text. One that nobody knows is shown as plain text, but that is not what it is.
    this.model.onDidChangeLanguage(({ newLanguage }) => {
      if (newLanguage !== "plaintext" || isKnown(this.language.peek())) this.language.value = newLanguage;
    });
  }

  get uri(): monaco.Uri {
    return this.model.uri;
  }
  get isCode(): boolean {
    return this.kind === CODE;
  }
  /** It changes with every edit, and an undone edit brings the old one back. */
  get version(): number {
    return this.model.getAlternativeVersionId();
  }
  private compare(): void {
    this.changed.value = this.version !== this.savedVersion;
  }
  setSaved(version: number): void {
    this.savedVersion = version;
    this.compare();
  }
  setLanguage(language: string): void {
    this.language.value = language;
    monaco.editor.setModelLanguage(this.model, language);
  }
  /** Another text, as one edit of the lines that differ. */
  setText(text: string): void {
    const edit = minimalLineEdit(this.model.getLinesContent(), text.split(/\r\n|\r|\n/), this.model.getEOL());
    if (!edit) return;
    this.model.pushStackElement();
    this.model.pushEditOperations([], [{ range: edit.range, text: edit.text, forceMoveMarkers: true }], () => null);
    this.model.pushStackElement();
  }

  get content(): CellContent {
    return { kind: this.kind, text: this.model.getValue(), language: this.language.peek(), metadata: this.metadata.peek(), outputs: this.outputs.peek(), summary: this.summary.peek() };
  }
}

/** What has happened to a notebook, for whoever has a copy. The text of a cell tells of itself. */
export type ModelChange =
  | { kind: "cells"; start: number; removed: readonly Cell[]; added: readonly Cell[] }
  | { kind: "metadata" }
  | { kind: "cellMetadata"; cell: Cell }
  /** `number`: whose change it was, if it was a kernel's. */
  | { kind: "outputs"; cell: Cell; number?: number }
  | { kind: "summary"; cell: Cell };

/** Something that can be undone. */
type Step =
  | { kind: "cells"; start: number; removed: readonly Cell[]; added: readonly Cell[] }
  | { kind: "metadata"; before: Metadata; after: Metadata }
  | { kind: "cellMetadata"; cell: Cell; before: Metadata; after: Metadata }
  | { kind: "language"; cell: Cell; before: string; after: string }
  | { kind: "outputs"; cell: Cell; before: readonly Output[]; after: readonly Output[] };
/** Steps that are undone together. `before` and `after` are the states of the notebook. */
interface Edit {
  steps: Step[];
  before: number;
  after: number;
}

/** A moment of a notebook, to say later that this is what was saved. */
export interface SavedState {
  structure: number;
  results: number;
  texts: ReadonlyMap<Cell, number>;
}

const back = (step: Step): Step => (step.kind === "cells" ? { ...step, removed: step.added, added: step.removed } : ({ ...step, before: step.after, after: step.before } as Step));
/** JSON as it is saved, whatever the order of its keys was. */
const sorted = (value: unknown): string => JSON.stringify(value, (_key, one: unknown) => (typeof one === "object" && one !== null && !Array.isArray(one) ? Object.fromEntries(Object.entries(one).sort(([a], [b]) => (a < b ? -1 : 1))) : one)) ?? "";
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);
/** Outputs get new ids each time a file is read. */
const sameOutputs = (a: readonly Output[], b: readonly Output[]) =>
  a.length === b.length && a.every((output, i) => output.items.length === b[i]!.items.length && sorted(output.metadata) === sorted(b[i]!.metadata) && output.items.every(({ mime, data }, k) => mime === b[i]!.items[k]!.mime && sameBytes(data, b[i]!.items[k]!.data)));
const without = (metadata: Metadata, names: readonly string[] | undefined): Metadata => (names?.length ? Object.fromEntries(Object.entries(metadata).filter(([name]) => !names.includes(name))) : metadata);
const plainText = (text: string) => text.replace(/\r\n?/g, "\n");

export class NotebookModel {
  readonly cells = signal<readonly Cell[]>([]);
  readonly metadata;
  /** What does not go into the file, so that a change of it needs no saving. */
  readonly options = signal<ContentOptions>({});
  private readonly cellsEmitter = new Emitter<readonly ModelChange[]>();
  /** All but the texts. */
  readonly onDidChangeCells = this.cellsEmitter.event;
  private readonly changeEmitter = new Emitter<void>();
  /** Anything, also a text. */
  readonly onDidChange = this.changeEmitter.event;

  /** The state that the last edit led to. Undoing it leads back to the one before. */
  private readonly structure = signal(0);
  /** Counts what came out of the cells. */
  private readonly results = signal(0);
  private readonly saved = signal({ structure: 0, results: 0 });
  private lastState = 0;
  private readonly undoStack = signal<readonly Edit[]>([]);
  private readonly redoStack = signal<readonly Edit[]>([]);
  readonly canUndo = computed(() => this.undoStack.value.length > 0);
  readonly canRedo = computed(() => this.redoStack.value.length > 0);
  readonly dirty: ReadonlySignal<boolean>;
  /** All cells that are there or can come back. */
  private readonly alive = new Set<Cell>();
  /** Steps that are being put together. */
  private group: Step[] | undefined;

  constructor(
    readonly resource: monaco.Uri,
    readonly type: string,
    content: NotebookContent,
  ) {
    this.metadata = signal<Metadata>(content.metadata ?? {});
    this.cells.value = content.cells.map((cell) => this.make(cell));
    this.dirty = computed(() => {
      const { structure, results } = this.saved.value;
      return this.structure.value !== structure || (!this.options.value.transientOutputs && this.results.value !== results) || this.cells.value.some((cell) => cell.changed.value);
    });
  }

  private make(content: CellContent): Cell {
    const cell = new Cell(this.resource, content);
    cell.model.onDidChangeContent(() => this.changeEmitter.fire());
    this.alive.add(cell);
    return cell;
  }

  byHandle(handle: number): Cell | undefined {
    return this.cells.peek().find((cell) => cell.handle === handle);
  }
  get content(): NotebookContent {
    return { cells: this.cells.peek().map((cell) => cell.content), metadata: this.metadata.peek() };
  }

  // ---- Edits ----

  /** What `run` does is undone in one step. */
  edit<T>(run: () => T): T {
    if (this.group) return run();
    const steps: Step[] = (this.group = []);
    try {
      return batch(run);
    } finally {
      this.group = undefined;
      if (steps.length) {
        const before = this.structure.peek();
        // Some changes are not in the file.
        const after = steps.every((step) => this.isTransient(step)) ? before : ++this.lastState;
        batch(() => {
          this.structure.value = after;
          this.undoStack.value = [...this.undoStack.peek(), { steps, before, after }];
          this.redoStack.value = [];
        });
        this.sweep();
        this.tell(steps);
      }
    }
  }

  private isTransient(step: Step): boolean {
    const { transientCellMetadata, transientDocumentMetadata, transientOutputs } = this.options.peek();
    const same = (names: readonly string[] | undefined, a: Metadata, b: Metadata) => sorted(without(a, names)) === sorted(without(b, names));
    if (step.kind === "outputs") return !!transientOutputs;
    if (step.kind === "cellMetadata") return same(transientCellMetadata, step.before, step.after);
    return step.kind === "metadata" && same(transientDocumentMetadata, step.before, step.after);
  }

  private push(step: Step): void {
    this.edit(() => {
      this.apply(step);
      this.group!.push(step);
    });
  }

  private apply(step: Step): void {
    switch (step.kind) {
      case "cells":
        this.cells.value = this.cells.peek().toSpliced(step.start, step.removed.length, ...step.added);
        break;
      case "metadata":
        this.metadata.value = step.after;
        break;
      case "cellMetadata":
        step.cell.metadata.value = step.after;
        break;
      case "language":
        step.cell.setLanguage(step.after);
        break;
      case "outputs":
        step.cell.outputs.value = step.after;
    }
  }

  private tell(steps: readonly Step[]): void {
    // One that is gone does not run any more, whatever its kernel does.
    for (const step of steps) if (step.kind === "cells") for (const cell of step.removed) if (!this.cells.peek().includes(cell)) cell.run.value = undefined;
    const changes = steps.flatMap((step): ModelChange[] => {
      if (step.kind === "cells") return [{ kind: "cells", start: step.start, removed: step.removed, added: step.added }];
      if (step.kind === "metadata") return [{ kind: "metadata" }];
      // The text tells of its language itself.
      return step.kind === "language" ? [] : [{ kind: step.kind, cell: step.cell }];
    });
    this.fire(changes);
  }
  private fire(changes: readonly ModelChange[]): void {
    this.cellsEmitter.fire(changes);
    this.changeEmitter.fire();
  }

  /** Cells in place of others, which can be there already. Gives those that are there now. */
  replace(start: number, remove: number, cells: readonly (CellContent | Cell)[]): Cell[] {
    const all = this.cells.peek();
    const at = Math.min(Math.max(0, start), all.length);
    const removed = all.slice(at, at + Math.max(0, remove));
    const added = cells.map((cell) => (cell instanceof Cell ? cell : this.make(cell)));
    if (removed.length || added.length) this.push({ kind: "cells", start: at, removed, added });
    return added;
  }
  /** The cells from `start` go to where the one at `to` is now. */
  move(start: number, count: number, to: number): void {
    const moving = this.cells.peek().slice(start, start + count);
    if (!moving.length || (to >= start && to <= start + count)) return;
    this.edit(() => {
      this.replace(start, count, []);
      this.replace(to > start ? to - count : to, 0, moving);
    });
  }
  setMetadata(metadata: Metadata): void {
    this.push({ kind: "metadata", before: this.metadata.peek(), after: metadata });
  }
  setCellMetadata(cell: Cell, metadata: Metadata): void {
    this.push({ kind: "cellMetadata", cell, before: cell.metadata.peek(), after: metadata });
  }
  setLanguage(cell: Cell, language: string): void {
    if (cell.language.peek() !== language) this.push({ kind: "language", cell, before: cell.language.peek(), after: language });
  }
  /** The user wants them gone. What a kernel puts out goes through `output`. */
  clearOutputs(cells: readonly Cell[] = this.cells.peek()): void {
    this.edit(() => {
      for (const cell of cells) if (cell.outputs.peek().length) this.push({ kind: "outputs", cell, before: cell.outputs.peek(), after: [] });
      for (const cell of cells) if (cell.summary.peek() && !cell.run.peek()) this.setSummary(cell, undefined);
    });
  }

  // ---- What kernels do ----

  output(cell: Cell, change: OutputChange, number?: number): void {
    cell.outputs.value = changeOutputs(cell.outputs.peek(), change);
    this.results.value++;
    this.fire([{ kind: "outputs", cell, number }]);
  }
  setSummary(cell: Cell, summary: Summary | undefined): void {
    cell.summary.value = summary;
    this.fire([{ kind: "summary", cell }]);
  }

  // ---- Undo ----

  undo(): void {
    const edit = this.undoStack.peek().at(-1);
    if (!edit) return;
    this.step(edit.steps.map(back).reverse(), edit.before, () => {
      this.undoStack.value = this.undoStack.peek().slice(0, -1);
      this.redoStack.value = [...this.redoStack.peek(), edit];
    });
  }
  redo(): void {
    const edit = this.redoStack.peek().at(-1);
    if (!edit) return;
    this.step(edit.steps, edit.after, () => {
      this.redoStack.value = this.redoStack.peek().slice(0, -1);
      this.undoStack.value = [...this.undoStack.peek(), edit];
    });
  }
  private step(steps: readonly Step[], state: number, move: () => void): void {
    batch(() => {
      for (const step of steps) this.apply(step);
      this.structure.value = state;
      move();
    });
    this.tell(steps);
  }

  /** Cells that nothing can bring back any more. */
  private sweep(): void {
    const reachable = new Set(this.cells.peek());
    for (const { steps } of [...this.undoStack.peek(), ...this.redoStack.peek()]) for (const step of steps) if (step.kind === "cells") [...step.removed, ...step.added].forEach((cell) => reachable.add(cell));
    for (const cell of this.alive) {
      if (reachable.has(cell)) continue;
      this.alive.delete(cell);
      // Whoever has it hears of it first.
      queueMicrotask(() => cell.model.dispose());
    }
  }

  // ---- Saving ----

  get state(): SavedState {
    return { structure: this.structure.peek(), results: this.results.peek(), texts: new Map(this.cells.peek().map((cell) => [cell, cell.version])) };
  }
  markSaved({ structure, results, texts }: SavedState = this.state): void {
    batch(() => {
      this.saved.value = { structure, results };
      for (const [cell, version] of texts) cell.setSaved(version);
    });
  }
  /** It is another one than the file, whatever is undone. */
  markUnsaved(): void {
    this.saved.value = { structure: -1, results: -1 };
  }

  /**
   * What the file has now. Cells that are the same stay, with their outputs
   * on the screen. Nothing of it can be undone.
   */
  update({ cells, metadata }: NotebookContent): void {
    const now = this.cells.peek();
    const fits = (cell: Cell, next: CellContent) => cell.kind === next.kind && cell.language.peek() === (next.language || "plaintext");
    const same = (cell: Cell, next: CellContent) => fits(cell, next) && plainText(cell.model.getValue()) === plainText(next.text) && sorted(cell.metadata.peek()) === sorted(next.metadata ?? {}) && sameOutputs(cell.outputs.peek(), next.outputs);
    let start = 0;
    while (start < now.length && start < cells.length && same(now[start]!, cells[start]!)) start++;
    let end = 0;
    while (end < now.length - start && end < cells.length - start && same(now[now.length - 1 - end]!, cells[cells.length - 1 - end]!)) end++;
    const changes: ModelChange[] = [];
    batch(() => {
      const old = now.slice(start, now.length - end);
      const next = cells.slice(start, cells.length - end);
      const added = next.map((content, i): Cell => {
        const cell = old[i];
        // As long as it is the same kind of cell, only what is in it is new.
        if (!cell || !fits(cell, content)) return this.make(content);
        cell.setText(content.text);
        if (sorted(cell.metadata.peek()) !== sorted(content.metadata ?? {})) {
          cell.metadata.value = content.metadata ?? {};
          changes.push({ kind: "cellMetadata", cell });
        }
        if (!sameOutputs(cell.outputs.peek(), content.outputs)) {
          cell.outputs.value = content.outputs;
          changes.push({ kind: "outputs", cell });
        }
        cell.summary.value = content.summary;
        changes.push({ kind: "summary", cell });
        return cell;
      });
      if (old.length !== added.length || old.some((cell, i) => cell !== added[i])) {
        this.cells.value = now.toSpliced(start, old.length, ...added);
        changes.unshift({ kind: "cells", start, removed: old, added });
      }
      if (sorted(this.metadata.peek()) !== sorted(metadata ?? {})) {
        this.metadata.value = metadata ?? {};
        changes.push({ kind: "metadata" });
      }
      this.undoStack.value = [];
      this.redoStack.value = [];
      this.structure.value = ++this.lastState;
      this.markSaved();
    });
    this.sweep();
    if (changes.length) this.fire(changes);
  }

  dispose(): void {
    for (const cell of this.alive) cell.model.dispose();
    this.alive.clear();
  }
}

export const textCell = (kind: CellKind, text = "", language = kind === MARKUP ? "markdown" : "plaintext"): CellContent => ({ kind, text, language, outputs: [] });

/** "Cell 3 of 12, code", as it is said. */
export function nameOfCell(notebook: NotebookModel, cell: Cell): string {
  const cells = notebook.cells.value;
  const at = cells.indexOf(cell) + 1;
  return cell.isCode ? t("Cell {0} of {1}, code", at, cells.length) : t("Cell {0} of {1}, Markdown", at, cells.length);
}
