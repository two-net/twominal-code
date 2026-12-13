// What one editor of a notebook has for itself (SRS EXT-15): which cells
// are selected, which one has the focus, whose text is being edited, and
// what is in view. Two editors can show the same notebook.
//
// As in VS Code there are two modes: with the focus on the cells, keys such
// as A, B and D work on them, and with the focus in the text of a cell they
// type.

import { batch, computed, signal } from "@preact/signals";
import type { monaco } from "../../editor-core/monaco";
import type { CellRange } from "../../extension-host/protocol/notebooks";
import type { Notebook } from "./notebookFile";
import type { Cell, ModelChange } from "./notebookModel";
import { NotebookFind } from "./notebookFind";
import type { OutputPage } from "./outputPage";

/** How a cell comes into view. The numbers are the API's. */
export const REVEAL = { default: 0, center: 1, centerIfOutside: 2, top: 3 } as const;
export type Reveal = (typeof REVEAL)[keyof typeof REVEAL];

/** What the page does for the view, while it is there. */
export interface ViewPage {
  reveal(cell: Cell, how: Reveal): void;
  /** Puts the keyboard focus on the cells, or into the text of the one with the focus. */
  focus(): void;
  readonly output: OutputPage;
}

/** Cells next to each other as ranges, the one with `first` before the others. */
export function rangesOf(cells: readonly Cell[], selected: ReadonlySet<Cell>, first?: Cell): CellRange[] {
  const ranges: CellRange[] = [];
  cells.forEach((cell, i) => {
    if (!selected.has(cell)) return;
    const last = ranges.at(-1);
    if (last && last[1] === i) last[1]++;
    else ranges.push([i, i + 1]);
  });
  const at = first ? cells.indexOf(first) : -1;
  return ranges.sort((a, b) => Number(b[0] <= at && at < b[1]) - Number(a[0] <= at && at < a[1]));
}

let lastId = 0;

export class NotebookView {
  readonly id = `notebook-${++lastId}`;
  /** The cell that keys and commands are about. */
  readonly focused = signal<Cell | undefined>(undefined);
  readonly selected = signal<ReadonlySet<Cell>>(new Set());
  readonly mode = signal<"command" | "edit">("command");
  /** Rendered text whose source is open. */
  readonly opened = signal<ReadonlySet<Cell>>(new Set());
  readonly hiddenInputs = signal<ReadonlySet<Cell>>(new Set());
  readonly hiddenOutputs = signal<ReadonlySet<Cell>>(new Set());
  readonly visible = signal<CellRange>([0, 0]);
  /** The text editors of the cells that are near the part in view. */
  readonly editors = signal<ReadonlyMap<Cell, monaco.editor.IStandaloneCodeEditor>>(new Map());
  readonly selections = computed<CellRange[]>(() => rangesOf(this.notebook.cells.value, this.selected.value, this.focused.value));
  /** Where a selection with Shift began. */
  private anchor: Cell | undefined;
  /** There once the editor is on the page. */
  readonly shown = signal<ViewPage | undefined>(undefined);
  get page(): ViewPage | undefined {
    return this.shown.peek();
  }
  /** It is to have the focus once it is there. */
  private wantsFocus = false;
  /** Where the cursors were in the editors that were let go of. */
  readonly viewStates = new WeakMap<Cell, monaco.editor.ICodeEditorViewState | null>();
  /** How high the editors of cells were. */
  readonly heights = new WeakMap<Cell, number>();
  /** Where a cell that is dragged would go. */
  readonly dropAt = signal<number | undefined>(undefined);
  readonly find: NotebookFind;
  private readonly registration;

  constructor(readonly notebook: Notebook) {
    this.find = new NotebookFind(this);
    this.registration = notebook.onDidChangeCells((changes) => this.follow(changes));
    const [first] = notebook.cells.peek();
    if (first) this.focus(first);
  }

  attach(page: ViewPage | undefined): void {
    this.shown.value = page;
    if (page && this.wantsFocus) page.focus();
    this.wantsFocus = false;
  }
  takeFocus(): void {
    if (this.page) this.page.focus();
    else this.wantsFocus = true;
  }

  get cells(): readonly Cell[] {
    return this.notebook.cells.value;
  }
  get selectedCells(): Cell[] {
    return this.notebook.cells.peek().filter((cell) => this.selected.peek().has(cell));
  }
  /** Its source is on the screen: that of code always is, unless it was hidden. */
  showsSource(cell: Cell): boolean {
    return cell.isCode ? !this.hiddenInputs.value.has(cell) : this.opened.value.has(cell);
  }
  editorOf(cell: Cell | undefined): monaco.editor.IStandaloneCodeEditor | undefined {
    return cell && this.editors.value.get(cell);
  }

  /** A cell that came is what the user goes on with, and after one that went the next one is. */
  private follow(changes: readonly ModelChange[]): void {
    const now = this.notebook.cells.peek();
    let next: Cell | undefined;
    for (const change of changes) {
      if (change.kind !== "cells") continue;
      const focused = this.focused.peek();
      if (focused && change.removed.includes(focused) && !now.includes(focused)) next ??= change.added.find((cell) => now.includes(cell)) ?? now[Math.min(change.start, now.length - 1)];
    }
    batch(() => {
      if (next || !now.includes(this.focused.peek()!)) {
        const cell = next ?? now[0];
        if (cell) this.focus(cell);
        else {
          this.focused.value = undefined;
          this.mode.value = "command";
        }
      }
      const there = (cells: ReadonlySet<Cell>) => ([...cells].every((cell) => now.includes(cell)) ? cells : new Set([...cells].filter((cell) => now.includes(cell))));
      for (const one of [this.selected, this.opened, this.hiddenInputs, this.hiddenOutputs]) one.value = there(one.peek());
    });
  }

  // ---- Selecting ----

  focus(cell: Cell, { mode = "command", reveal }: { mode?: "command" | "edit"; reveal?: Reveal } = {}): void {
    batch(() => {
      this.anchor = cell;
      this.focused.value = cell;
      if (this.selected.peek().size !== 1 || !this.selected.peek().has(cell)) this.selected.value = new Set([cell]);
      if (mode === "edit") this.openSource(cell);
      this.mode.value = mode;
    });
    if (reveal !== undefined) this.page?.reveal(cell, reveal);
  }
  /** The selection goes from where it began to this cell. */
  extendTo(cell: Cell): void {
    const cells = this.notebook.cells.peek();
    const from = cells.indexOf(this.anchor ?? this.focused.peek() ?? cell);
    const to = cells.indexOf(cell);
    if (to < 0) return;
    batch(() => {
      this.focused.value = cell;
      this.selected.value = new Set(cells.slice(Math.min(from, to), Math.max(from, to) + 1));
      this.mode.value = "command";
    });
    this.page?.reveal(cell, REVEAL.default);
  }
  toggle(cell: Cell): void {
    const next = new Set(this.selected.peek());
    if (!next.delete(cell)) next.add(cell);
    if (!next.size) return;
    batch(() => {
      this.anchor = this.focused.value = next.has(cell) ? cell : [...next].at(-1);
      this.selected.value = next;
      this.mode.value = "command";
    });
  }
  /** What an extension wants to have selected. */
  select(ranges: readonly CellRange[]): void {
    const cells = this.notebook.cells.peek();
    const inside = ranges.flatMap(([start, end]) => cells.slice(Math.max(0, start), Math.max(0, end)));
    const first = inside[0];
    if (!first) return;
    batch(() => {
      this.focus(first);
      this.selected.value = new Set(inside);
    });
  }
  selectAll(): void {
    this.selected.value = new Set(this.notebook.cells.peek());
  }
  /** Goes up or down by one. False at the end. */
  go(by: 1 | -1, { extend }: { extend?: boolean } = {}): boolean {
    const cells = this.notebook.cells.peek();
    const cell = cells[cells.indexOf(this.focused.peek()!) + by];
    if (!cell) return false;
    if (extend) this.extendTo(cell);
    else this.focus(cell, { reveal: REVEAL.default });
    return true;
  }

  /** The language of the first code cell in a notebook without one. */
  defaultLanguage: () => string = () => "plaintext";

  // ---- Dragging ----

  private dragged: readonly Cell[] = [];
  drag(cell: Cell, e: DragEvent): void {
    const cells = this.selected.peek().has(cell) ? this.selectedCells : [cell];
    // Only cells that are next to each other go together.
    this.dragged = rangesOf(this.notebook.cells.peek(), new Set(cells)).length === 1 ? cells : [cell];
    e.dataTransfer?.setData("application/x-twominal-cells", this.id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  }
  get isDragging(): boolean {
    return this.dragged.length > 0;
  }
  /** They go to where the mouse is, or nowhere. */
  drop(): void {
    const to = this.dropAt.peek();
    const [first] = this.dragged;
    const start = first ? this.notebook.cells.peek().indexOf(first) : -1;
    if (to !== undefined && start >= 0) this.notebook.move(start, this.dragged.length, to);
    this.endDrag();
  }
  /** Also if they were dropped nowhere. */
  endDrag(): void {
    this.dragged = [];
    this.dropAt.value = undefined;
  }

  // ---- Showing and hiding ----

  openSource(cell: Cell): void {
    if (cell.isCode) this.setHidden("inputs", [cell], false);
    else if (!this.opened.peek().has(cell)) this.opened.value = new Set([...this.opened.peek(), cell]);
  }
  /** Shows the text rendered again. */
  closeSource(cells: readonly Cell[]): void {
    const next = new Set([...this.opened.peek()].filter((cell) => !cells.includes(cell)));
    if (next.size === this.opened.peek().size) return;
    batch(() => {
      this.opened.value = next;
      if (cells.includes(this.focused.peek()!)) this.mode.value = "command";
    });
  }
  setHidden(what: "inputs" | "outputs", cells: readonly Cell[], hidden: boolean): void {
    const one = what === "inputs" ? this.hiddenInputs : this.hiddenOutputs;
    const next = new Set(one.peek());
    for (const cell of cells) if (hidden) next.add(cell);
      else next.delete(cell);
    if (next.size !== one.peek().size || cells.some((cell) => next.has(cell) !== one.peek().has(cell))) one.value = next;
  }

  setEditor(cell: Cell, editor: monaco.editor.IStandaloneCodeEditor | undefined): void {
    const next = new Map(this.editors.peek());
    if (editor) next.set(cell, editor);
    else next.delete(cell);
    this.editors.value = next;
  }

  dispose(): void {
    this.registration.dispose();
    this.find.dispose();
  }
}
