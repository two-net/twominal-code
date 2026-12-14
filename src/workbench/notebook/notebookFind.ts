// Find and replace in the texts of a notebook's cells (SRS EXT-15).
// Outputs are not searched.

import { batch, computed, signal } from "@preact/signals";
import { USUAL_WORD_SEPARATORS } from "monaco-editor/editor/common/core/wordHelper";
import { t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import { settingValue } from "../config/settingValue";
import { buildReplacement } from "../search/searchPatterns";
import type { Cell } from "./notebookModel";
import { REVEAL, type NotebookView } from "./notebookView";

/** More than that in one cell are not counted. */
const LIMIT = 5000;

export interface CellMatch {
  cell: Cell;
  range: monaco.Range;
}
export interface FindOptions {
  matchCase: boolean;
  wholeWord: boolean;
  regex: boolean;
}

const decoration = (current: boolean): monaco.editor.IModelDecorationOptions => ({
  stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
  className: current ? "currentFindMatch" : "findMatch",
  inlineClassName: current ? "currentFindMatchInline" : "findMatchInline",
  showIfCollapsed: true,
  zIndex: current ? 13 : 10,
});

export class NotebookFind {
  readonly open = signal(false);
  readonly text = signal("");
  readonly replacement = signal("");
  readonly replacing = signal(false);
  readonly options = signal<FindOptions>({ matchCase: false, wholeWord: false, regex: false });
  readonly matches = signal<readonly CellMatch[]>([]);
  readonly current = signal(-1);
  readonly label = computed(() => {
    const { length } = this.matches.value;
    return length ? t("{0} of {1}", this.current.value < 0 ? "?" : this.current.value + 1, length) : t("No results");
  });
  /** Goes up when the field is to have the focus. */
  readonly asked = signal(0);
  private readonly decorated = new Map<Cell, string[]>();
  private readonly registration: { dispose(): void };

  constructor(private readonly view: NotebookView) {
    this.registration = view.notebook.onDidChange(() => this.open.peek() && this.search());
  }

  /** With what is selected in a text, if that is one line. */
  show(replacing = false): void {
    const editor = this.view.editorOf(this.view.focused.peek());
    const selection = this.view.mode.peek() === "edit" ? editor?.getSelection() : undefined;
    const selected = selection && !selection.isEmpty() && selection.startLineNumber === selection.endLineNumber ? editor!.getModel()!.getValueInRange(selection) : "";
    batch(() => {
      if (selected && settingValue<string>("editor.find.seedSearchStringFromSelection", "always") !== "never") this.text.value = selected;
      this.open.value = true;
      if (replacing) this.replacing.value = true;
      this.asked.value++;
    });
    this.search();
    if (selection) this.current.value = this.matches.peek().findIndex(({ cell, range }) => cell === this.view.focused.peek() && range.equalsRange(selection));
    this.decorate();
  }
  hide(): void {
    if (!this.open.peek()) return;
    const match = this.matches.peek()[this.current.peek()];
    batch(() => {
      this.open.value = false;
      this.matches.value = [];
      this.current.value = -1;
    });
    this.decorate();
    // One goes on where the match is.
    if (match) this.view.focus(match.cell, { mode: "edit" });
    this.view.takeFocus();
  }
  setText(text: string): void {
    this.text.value = text;
    this.search();
    this.go(1, { stay: true });
  }
  setOption(name: keyof FindOptions): void {
    this.options.value = { ...this.options.peek(), [name]: !this.options.peek()[name] };
    this.search();
  }

  private search(): void {
    const text = this.text.peek();
    const { matchCase, wholeWord, regex } = this.options.peek();
    const words = wholeWord ? USUAL_WORD_SEPARATORS : null;
    const found = text ? this.view.notebook.cells.peek().flatMap((cell) => cell.model.findMatches(text, false, regex, matchCase, words, false, LIMIT).map(({ range }): CellMatch => ({ cell, range }))) : [];
    const before = this.matches.peek()[this.current.peek()];
    batch(() => {
      this.matches.value = found;
      this.current.value = before ? found.findIndex(({ cell, range }) => cell === before.cell && range.getStartPosition().equals(before.range.getStartPosition())) : -1;
    });
    this.decorate();
  }
  private decorate(): void {
    const current = this.matches.peek()[this.current.peek()];
    const next = new Map<Cell, monaco.editor.IModelDeltaDecoration[]>([...this.decorated.keys()].map((cell) => [cell, []]));
    for (const match of this.matches.peek()) {
      if (!next.has(match.cell)) next.set(match.cell, []);
      next.get(match.cell)!.push({ range: match.range, options: decoration(match === current) });
    }
    for (const [cell, decorations] of next) {
      const ids = cell.model.isDisposed() ? [] : cell.model.deltaDecorations(this.decorated.get(cell) ?? [], decorations);
      if (ids.length) this.decorated.set(cell, ids);
      else this.decorated.delete(cell);
    }
  }

  /** To the next match, or with -1 the one before. `stay`: the one that it is at counts, too. */
  go(by: 1 | -1, { stay = false } = {}): void {
    const matches = this.matches.peek();
    if (!matches.length) return;
    let next = this.current.peek() + by;
    if (this.current.peek() < 0 || stay) next = this.fromCursor(by);
    this.current.value = (next + matches.length) % matches.length;
    this.decorate();
    this.reveal(matches[this.current.peek()]!);
  }
  /** The first match behind the cursor, or before it. */
  private fromCursor(by: 1 | -1): number {
    const matches = this.matches.peek();
    const cells = this.view.notebook.cells.peek();
    const focused = this.view.focused.peek();
    const here = focused ? cells.indexOf(focused) : 0;
    const position = this.view.editorOf(focused)?.getSelection()?.getStartPosition() ?? new monaco.Position(1, 1);
    const isBehind = ({ cell, range }: CellMatch) => {
      const at = cells.indexOf(cell);
      return at === here ? !range.getStartPosition().isBefore(position) : at > here;
    };
    const behind = matches.findIndex(isBehind);
    if (by > 0) return behind < 0 ? 0 : behind;
    return (behind < 0 ? matches.length : behind) - 1;
  }
  private reveal({ cell, range }: CellMatch): void {
    const { view } = this;
    if (view.focused.peek() !== cell) view.focus(cell, { reveal: REVEAL.centerIfOutside });
    // What is rendered has the match only in its source.
    batch(() => {
      view.openSource(cell);
      view.setHidden("inputs", [cell], false);
    });
    const select = () => {
      const editor = view.editorOf(cell);
      if (!editor) return false;
      // The editor tells where its cursor is, and the notebook scrolls there.
      editor.setSelection(range);
      return true;
    };
    if (!select()) requestAnimationFrame(() => requestAnimationFrame(() => this.open.peek() && select()));
  }

  private textFor({ cell, range }: CellMatch): string {
    const { matchCase, wholeWord, regex } = this.options.peek();
    const found = cell.model.findMatches(this.text.peek(), range, regex, matchCase, wholeWord ? USUAL_WORD_SEPARATORS : null, true, 1)[0];
    return buildReplacement(this.replacement.peek(), cell.model.getValueInRange(range), found?.matches ?? null, regex, false);
  }
  /** The match that it is at, and then it goes to the next one. */
  replace(): void {
    const match = this.matches.peek()[this.current.peek()];
    if (!match) return this.go(1);
    const text = this.textFor(match);
    match.cell.model.pushStackElement();
    match.cell.model.pushEditOperations([], [{ range: match.range, text }], () => null);
    match.cell.model.pushStackElement();
    this.search();
    const at = match.cell.model.getPositionAt(match.cell.model.getOffsetAt(match.range.getStartPosition()) + text.length);
    const cells = this.view.notebook.cells.peek();
    const next = this.matches.peek().findIndex(({ cell, range }) => cells.indexOf(cell) > cells.indexOf(match.cell) || (cell === match.cell && !range.getStartPosition().isBefore(at)));
    if (!this.matches.peek().length) return;
    this.current.value = Math.max(0, next);
    this.decorate();
    this.reveal(this.matches.peek()[this.current.peek()]!);
  }
  replaceAll(): void {
    const edits = new Map<Cell, monaco.editor.IIdentifiedSingleEditOperation[]>();
    for (const match of this.matches.peek()) edits.set(match.cell, [...(edits.get(match.cell) ?? []), { range: match.range, text: this.textFor(match) }]);
    for (const [cell, all] of edits) {
      cell.model.pushStackElement();
      cell.model.pushEditOperations([], all, () => null);
      cell.model.pushStackElement();
    }
    this.search();
  }

  dispose(): void {
    this.registration.dispose();
    this.matches.value = [];
    this.decorate();
  }
}
