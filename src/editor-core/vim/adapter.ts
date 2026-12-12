// Monaco as the Vim engine sees it (SRS VIM-1 to VIM-6). The engine,
// @replit/codemirror-vim-core, drives an editor with CodeMirror 5's methods;
// `VimAdapter` has those it calls, on top of one Monaco editor and one model.
// How they behave follows the engine's own adapter for CodeMirror 6.
//
// Positions are `{ line, ch }` from 0. Horizontal places are columns as they
// are seen, not pixels, so nothing here waits for a layout.

import type { CodeMirrorConstructor, Marker, Pos as EnginePos, vimState } from "@replit/codemirror-vim-core";
import { isMac } from "../../base/os";
import { monaco } from "../monaco";
import { enclosingBrackets, matchingBracket, type TokenKind } from "./brackets";
import { indexAtColumn, visibleColumn } from "./columns";
import { SearchHighlight } from "./highlight";
import { tokenKind, viewModelOf, type ViewModel } from "./internals";
import { changesOf, mapOffset, MarkStore, toPos, type Change } from "./marks";
import { SearchCursor } from "./search";
import { StringStream } from "./stringStream";
import { enclosingTags } from "./tags";
import { UndoSteps } from "./undo";
import { hardWrap } from "./wrap";

const LF = monaco.editor.EndOfLinePreference.LF;
const SOURCE = "vim";

export class Pos implements EnginePos {
  constructor(
    public line: number,
    public ch: number,
  ) {}
}

/** A run of edits and cursor moves that the engine hears about once, at its end. */
interface Operation {
  depth: number;
  /** The engine sets this while a command of its own runs. */
  isVimOp?: boolean;
  change?: ChangeObject;
  lastChange?: ChangeObject;
  cursorActivity?: boolean;
  /** Who listened when the change came. Insert mode starts to listen during `o`, and the new line is not its own. */
  listeners?: Record<"change" | "cursorActivity", Handler[]>;
  /** Where the first change in the text began. */
  start?: number;
}

/** What the engine's change listener reads. */
export interface ChangeObject {
  text: string[];
  next?: ChangeObject;
  /** How many characters the text took the place of; not the engine's, see keys.ts. */
  replaced?: number;
}

interface SelectionRange {
  anchor: EnginePos;
  head: EnginePos;
}

type Handler = (...args: unknown[]) => void;

function on(target: VimAdapter | EventTarget, type: string, f: Handler): void {
  if (target instanceof VimAdapter) (target._handlers[type] ??= []).push(f);
  else target.addEventListener(type, f as never, false);
}

function off(target: VimAdapter | EventTarget, type: string, f: Handler): void {
  if (target instanceof VimAdapter) target._handlers[type] = (target._handlers[type] ?? []).filter((h) => h !== f);
  else target.removeEventListener(type, f as never, false);
}

function signal(target: VimAdapter, type: string, ...args: unknown[]): void {
  for (const f of listenersOf(target, type)) f(...args);
}

/** A copy: a listener may take itself off while they are called. */
const listenersOf = (target: VimAdapter, type: string) => [...(target._handlers[type] ?? [])];

export interface AdapterHost {
  /** Formats the selected lines, if the language has a formatter; false if it has none. */
  format?(adapter: VimAdapter, range: monaco.Range): boolean;
  save?(adapter: VimAdapter): void;
}

export class VimAdapter {
  readonly model: monaco.editor.ITextModel;
  readonly state: {
    vim?: vimState | null;
    overwrite?: boolean;
    keyMap?: string;
    textwidth?: number;
    /** What the command line shows: a prompt, or a message. */
    dialog?: HTMLElement | null;
    currentNotificationClose?: (() => void) | null;
    closeVimNotification?: (() => void) | null;
  } = {};
  readonly _handlers: Record<string, Handler[]> = {};
  curOp: Operation | null = null;
  /** The cursors being gone through one by one, as offsets. */
  virtualSelection: { anchor: number; head: number }[] | null = null;
  host: AdapterHost = {};
  private ending = false;
  /** Something from outside has not ended its undo step yet. */
  private unmarked = false;
  private lastEdit = 0;
  private lineHandles: Marker[] = [];
  private readonly marks: MarkStore;
  private readonly undoSteps: UndoSteps;
  private readonly highlight: SearchHighlight;
  private listeners: monaco.IDisposable[] = [];

  constructor(readonly editor: monaco.editor.ICodeEditor) {
    this.model = editor.getModel()!;
    this.marks = MarkStore.of(this.model);
    this.undoSteps = UndoSteps.of(this.model);
    this.highlight = new SearchHighlight(editor, this, () => this.shown);
    this.on("vim-mode-change", () => this.markUndoStep());
    this.attach();
  }

  /** Follows the editor while it shows this model. */
  attach(): void {
    this.detach();
    this.listeners = [
      this.editor.onDidChangeModelContent((e) => {
        if (this.shown && !e.isEolChange) this.contentChanged(changesOf(e));
      }),
      this.editor.onDidChangeCursorSelection(() => {
        if (this.shown) this.selectionChanged();
      }),
      ...this.highlight.attach(),
    ];
  }

  detach(): void {
    for (const l of this.listeners.splice(0)) l.dispose();
  }

  /** The editor may have gone on to another file. */
  private get shown(): boolean {
    return !this.model.isDisposed() && this.editor.getModel() === this.model;
  }

  /** The marks and jumps of the file, which all editors on it share. */
  get places(): MarkStore {
    return this.marks;
  }

  // ---- Events and operations ----

  on = (type: string, f: Handler) => on(this, type, f);
  off = (type: string, f: Handler) => off(this, type, f);
  signal = (type: string, ...args: unknown[]) => signal(this, type, ...args);

  private contentChanged(changes: readonly Change[]): void {
    const op = this.listen();
    let delta = 0;
    for (const change of changes) {
      const start = change.offset + delta;
      op.start = Math.min(op.start ?? start, start);
      delta += change.text.length - change.length;
      this.lastEdit = start + change.text.length;
      const object: ChangeObject = { text: change.text.split(/\r\n|\n/), replaced: change.length };
      if (op.lastChange) op.lastChange.next = object;
      op.change ??= object;
      op.lastChange = object;
    }
    if (this.virtualSelection) this.virtualSelection = this.virtualSelection.map((r) => mapSelection(r, changes));
    this.closeIfOutside();
  }

  private selectionChanged(): void {
    this.listen().cursorActivity = true;
    this.closeIfOutside();
  }

  private listen(): Operation {
    const op = this.openOperation();
    op.listeners ??= { change: listenersOf(this, "change"), cursorActivity: listenersOf(this, "cursorActivity") };
    return op;
  }

  private openOperation(): Operation {
    return (this.curOp ??= { depth: 0 });
  }

  /** Ends at once what something other than the engine did. */
  private closeIfOutside(): void {
    if (this.curOp?.depth !== 0 || this.ending) return;
    this.endOperation();
    // Monaco tells of an edit before it has put it on its undo stack. To end
    // the step now would lose the edit from it.
    this.unmarked = true;
    queueMicrotask(() => this.markOutside());
  }

  private markOutside(): void {
    if (!this.unmarked) return;
    this.unmarked = false;
    if (this.shown) this.markUndoStep();
  }

  operation<T>(run: () => T): T {
    if (!this.curOp) this.markOutside();
    const op = this.openOperation();
    op.depth++;
    try {
      return run();
    } finally {
      op.depth--;
      if (op.depth === 0 && this.curOp === op && !this.ending) {
        this.endOperation();
        this.markUndoStep();
      }
    }
  }

  /** An operation that is Vim's own, so the engine does not take its selections for the user's. */
  vimOperation<T>(run: () => T): T {
    return this.operation(() => {
      this.curOp!.isVimOp = true;
      return run();
    });
  }

  private endOperation(): void {
    const op = this.curOp!;
    this.ending = true;
    try {
      if (op.change) for (const f of op.listeners?.change ?? []) f(this, op.change);
      if (op.cursorActivity) for (const f of op.listeners?.cursorActivity ?? []) f(this);
    } finally {
      this.ending = false;
      this.curOp = null;
    }
    if (op.cursorActivity && op.isVimOp) this.scrollIntoView();
  }

  /** All of Insert mode is one step back. */
  private markUndoStep(): void {
    if (!this.state.vim?.insertMode) this.undoSteps.mark();
  }

  /** Text typed, which is recorded for `.` and macros as it was typed, not as brackets were closed. */
  type(text: string): void {
    this.operation(() => {
      const op = this.listen();
      this.editor.trigger("keyboard", "type", { text });
      // A new line brings its indentation, which has to come again with it.
      if (!text.includes("\n")) {
        op.change = undefined;
        // The engine expects as many changes as there are cursors.
        for (const _ of this.editor.getSelections() ?? []) op.change = { text: [text], next: op.change };
      }
      op.cursorActivity = true;
    });
  }

  // ---- Positions ----

  private position(pos: EnginePos): monaco.Position {
    const { line, ch } = this.clipPos(pos);
    return new monaco.Position(line + 1, ch + 1);
  }

  private range(from: EnginePos, to: EnginePos): monaco.Range {
    return monaco.Range.fromPositions(this.position(from), this.position(to));
  }

  clipPos(pos: EnginePos): Pos {
    if (pos.line < 0) return new Pos(0, 0);
    if (pos.line > this.lastLine()) return new Pos(this.lastLine(), this.getLine(this.lastLine()).length);
    const line = Math.floor(pos.line);
    // No column means the end of the line.
    const ch = pos.ch === undefined || pos.ch === null ? Infinity : pos.ch;
    return new Pos(line, Math.max(0, Math.min(ch, this.getLine(line).length)));
  }

  private get crlf(): boolean {
    return this.model.getEndOfLineSequence() === monaco.editor.EndOfLineSequence.CRLF;
  }

  /** Counts each line end as one character, as the engine's texts have them. */
  indexFromPos(pos: EnginePos): number {
    const position = this.position(pos);
    return this.model.getOffsetAt(position) - (this.crlf ? position.lineNumber - 1 : 0);
  }

  posFromIndex(index: number): Pos {
    if (!this.crlf) return toPos(this.model.getPositionAt(index));
    let low = 0;
    let high = this.lastLine();
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.indexFromPos(new Pos(middle, 0)) <= index) low = middle;
      else high = middle - 1;
    }
    return this.clipPos(new Pos(low, index - this.indexFromPos(new Pos(low, 0))));
  }

  firstLine = () => 0;
  lastLine = () => this.model.getLineCount() - 1;
  lineCount = () => this.model.getLineCount();

  getLine(line: number): string {
    return line >= 0 && line < this.model.getLineCount() ? this.model.getLineContent(line + 1) : "";
  }

  // ---- Text ----

  getValue = () => this.model.getValue(LF);

  setValue(text: string): void {
    this.model.setValue(text);
    this.setCursor(0, 0);
  }

  getRange(from: EnginePos, to: EnginePos): string {
    return this.model.getValueInRange(this.range(from, to), LF);
  }

  getSelections = () => this.sorted().map((s) => this.model.getValueInRange(s, LF));
  getSelection = () => this.getSelections().join("\n");

  replaceRange(text: string, from: EnginePos, to: EnginePos = from): void {
    this.edit([{ range: this.range(from, to), text }]);
  }

  /** Replaces each selection by `text` and leaves the cursor after it. */
  replaceSelection(text: string): void {
    this.edit(this.sorted().map((range) => ({ range, text })), afterEdit);
  }

  replaceSelections(texts: readonly string[]): void {
    this.edit(this.sorted().map((range, i) => ({ range, text: texts[i] ?? "" })));
  }

  private edit(edits: { range: monaco.IRange; text: string }[], cursor: typeof mapSelection | typeof afterEdit = mapSelection): void {
    if (this.getOption("readOnly") || !edits.length) return;
    const { model } = this;
    const eol = model.getEOL();
    const changes = edits
      .map(({ range, text }): Change => {
        const offset = model.getOffsetAt({ lineNumber: range.startLineNumber, column: range.startColumn });
        return { offset, length: model.getOffsetAt({ lineNumber: range.endLineNumber, column: range.endColumn }) - offset, text: text.replace(/\r\n|\n/g, eol) };
      })
      .sort((a, b) => a.offset - b.offset);
    const selections = (this.editor.getSelections() ?? []).map((s) => this.offsets(s));
    this.operation(() =>
      this.editor.executeEdits(SOURCE, edits.map((e) => ({ ...e, forceMoveMarkers: true })), () =>
        (cursor === afterEdit ? afterEdit(changes) : selections.map((s) => (cursor as typeof mapSelection)(s, changes))).map((s) => this.selection(s)),
      ),
    );
  }

  private history(step: () => void): void {
    if (this.getOption("readOnly")) return;
    this.operation(() => {
      const op = this.openOperation();
      op.start = undefined;
      step();
      // Vim's cursor goes to where the change began.
      if (op.start !== undefined) this.setCursor(toPos(this.model.getPositionAt(op.start)));
    });
  }

  undo = () => this.history(() => this.undoSteps.undo());
  redo = () => this.history(() => this.undoSteps.redo());

  /** Where the last edit ended, for `gi` and the mark `.`. */
  getLastEditEnd = () => toPos(this.model.getPositionAt(this.lastEdit));

  // ---- Selections ----

  private offsets(s: monaco.Selection): { anchor: number; head: number } {
    return { anchor: this.model.getOffsetAt(s.getSelectionStart()), head: this.model.getOffsetAt(s.getPosition()) };
  }

  private selection(s: { anchor: number; head: number }): monaco.Selection {
    return monaco.Selection.fromPositions(this.model.getPositionAt(s.anchor), this.model.getPositionAt(s.head));
  }

  /** The selections from the start of the file on. Monaco has the main one first. */
  private sorted(): monaco.Selection[] {
    return [...(this.editor.getSelections() ?? [])].sort(monaco.Range.compareRangesUsingStarts);
  }

  listSelections(): SelectionRange[] {
    return this.sorted().map((s) => ({ anchor: toPos(s.getSelectionStart()), head: toPos(s.getPosition()) }));
  }

  setSelections(ranges: readonly SelectionRange[], main = 0): void {
    const selections = ranges.map((r) => monaco.Selection.fromPositions(this.position(r.anchor), this.position(r.head)));
    const [first] = selections.splice(main, 1);
    this.editor.setSelections([first ?? selections[0], ...selections], SOURCE);
  }

  setSelection(anchor: EnginePos, head: EnginePos): void {
    this.setSelections([{ anchor, head }]);
  }

  setCursor(line: number | EnginePos, ch?: number): void {
    const pos = typeof line === "object" ? line : { line, ch: ch ?? 0 };
    this.setSelections([{ anchor: pos, head: pos }]);
    if (!this.curOp) this.scrollIntoView();
  }

  getCursor(which: "head" | "anchor" | "start" | "end" = "head"): Pos {
    const s = this.editor.getSelection()!;
    switch (which) {
      case "anchor":
        return toPos(s.getSelectionStart());
      case "start":
        return toPos(s.getStartPosition());
      case "end":
        return toPos(s.getEndPosition());
      default:
        return toPos(s.getPosition());
    }
  }

  somethingSelected = () => !!this.editor.getSelections()?.some((s) => !s.isEmpty());
  isInMultiSelectMode = () => (this.editor.getSelections()?.length ?? 0) > 1;

  /** Runs a command at each cursor in turn, with that one alone in the editor. */
  forEachSelection(command: () => void): void {
    this.virtualSelection = this.sorted().map((s) => this.offsets(s));
    for (let i = 0; i < this.virtualSelection.length; i++) {
      this.editor.setSelections([this.selection(this.virtualSelection[i])], SOURCE);
      command();
      this.virtualSelection[i] = this.offsets(this.editor.getSelection()!);
    }
    const selections = this.virtualSelection.map((s) => this.selection(s));
    this.virtualSelection = null;
    this.editor.setSelections(selections, SOURCE);
  }

  // ---- Marks ----

  setBookmark(pos: EnginePos, options?: { insertLeft?: boolean }): Marker {
    return this.marks.add(this.position(pos), options?.insertLeft ? 1 : -1);
  }

  getLineHandle(line: number): Marker {
    const mark = this.setBookmark(new Pos(line, 0), { insertLeft: true });
    this.lineHandles.push(mark);
    return mark;
  }

  getLineNumber(handle: Marker): number | null {
    const pos = handle.find();
    return pos?.ch === 0 ? pos.line : null;
  }

  releaseLineHandles(): void {
    for (const mark of this.lineHandles.splice(0)) mark.clear();
  }

  // ---- Looking things up ----

  getSearchCursor(query: RegExp, pos: EnginePos): SearchCursor {
    return new SearchCursor({ lineCount: this.lineCount, getLine: (l) => this.getLine(l), replace: (text, from, to) => this.replaceRange(text, from, to) }, query, pos);
  }

  addOverlay({ query }: { query: RegExp }): void {
    this.highlight.show(query);
  }

  removeOverlay(): void {
    this.highlight.show(undefined);
  }

  kindAt(pos: EnginePos): TokenKind {
    return tokenKind(this.model, pos.line + 1, pos.ch);
  }

  /** What the character before `pos` is part of. */
  getTokenTypeAt = (pos: EnginePos) => this.kindAt(new Pos(pos.line, Math.max(0, pos.ch - 1)));

  findMatchingBracket(pos: EnginePos): { to: EnginePos | undefined } {
    return { to: matchingBracket(this, pos) };
  }

  scanForBracket(pos: EnginePos, direction: -1 | 1, _style: unknown, config: { bracketRegex: RegExp }): { pos: EnginePos; ch: string } | null {
    const found = enclosingBrackets(this, pos, config.bracketRegex);
    return (direction > 0 ? found?.close : found?.open) ?? null;
  }

  // ---- Indentation and layout of the text ----

  /** The lines the selections touch, and not one that a selection only ends before. */
  private selectedLines(): number[] {
    const lines = new Set<number>();
    for (const s of this.sorted()) {
      const last = s.endColumn === 1 && s.endLineNumber > s.startLineNumber ? s.endLineNumber - 1 : s.endLineNumber;
      for (let line = s.startLineNumber; line <= last; line++) lines.add(line - 1);
    }
    return [...lines];
  }

  indentMore = () => this.indent(this.selectedLines().filter((line) => this.getLine(line).trim()), true);
  indentLess = () => this.indent(this.selectedLines(), false);

  /** From Insert mode: the cursor keeps its place in the text. */
  indentLine(line: number, more = false): void {
    this.indent([line], more, 1);
  }

  private indent(lines: readonly number[], more: boolean, side: -1 | 1 = -1): void {
    const { insertSpaces, indentSize } = this.model.getOptions();
    const unit = insertSpaces ? " ".repeat(indentSize) : "\t";
    const space = new RegExp(`^(?: {0,${indentSize - 1}}\\t| {1,${indentSize}}|)`);
    const edits = lines.map((line) => {
      const removed = more ? 0 : space.exec(this.getLine(line))![0].length;
      return { range: this.range(new Pos(line, 0), new Pos(line, removed)), text: more ? unit : "" };
    });
    this.edit(edits, (s, changes) => mapSelection(s, changes, side));
  }

  hardWrap(options: { from: number; to: number; column?: number; allowMerge?: boolean }): number {
    return this.operation(() =>
      hardWrap(
        {
          lineCount: this.lineCount,
          getLine: (l) => this.getLine(l),
          replace: (text, from, to) => this.replaceRange(text, from, to),
          isComment: (line) => this.kindAt(new Pos(line, /^\s*/.exec(this.getLine(line))![0].length)) === "comment",
        },
        { ...options, width: options.column || this.getOption("textwidth") || 80 },
      ),
    );
  }

  execCommand(name: string): void {
    switch (name) {
      case "indentAuto":
        return this.reindent();
      case "toggleLineComment":
        return this.trigger("editor.action.commentLine");
    }
  }

  private reindent(): void {
    const lines = this.selectedLines();
    const range = new monaco.Range(lines[0] + 1, 1, lines[lines.length - 1] + 1, this.getLine(lines[lines.length - 1]).length + 1);
    if (this.host.format?.(this, range)) return;
    this.editor.setSelection(range);
    this.trigger("editor.action.reindentselectedlines");
  }

  /** Runs one of Monaco's own commands on this editor. */
  trigger(command: string, args?: unknown): void {
    this.operation(() => this.editor.trigger(SOURCE, command, args ?? null));
  }

  // ---- Lines as they are drawn, and scrolling ----

  private get view(): ViewModel | undefined {
    return this.shown ? viewModelOf(this.editor) : undefined;
  }

  private get tabSize(): number {
    return this.model.getOptions().tabSize;
  }

  defaultTextHeight(): number {
    return this.editor.getOption(monaco.editor.EditorOption.lineHeight) || 18;
  }

  charCoords(pos: EnginePos): { left: number; top: number; bottom: number } {
    const position = this.position(pos);
    const view = this.view;
    if (!view) return { left: 0, top: 0, bottom: 0 };
    const at = view.coordinatesConverter.convertModelPositionToViewPosition(position);
    const top = view.viewLayout.getVerticalOffsetForLineNumber(at.lineNumber);
    return { left: visibleColumn(view.getLineContent(at.lineNumber), at.column - 1, this.tabSize), top, bottom: top + this.defaultTextHeight() };
  }

  coordsChar({ left, top }: { left: number; top: number }): Pos {
    const view = this.view;
    return view ? this.atViewLine(view, view.viewLayout.getLineNumberAtVerticalOffset(Math.max(0, top)), left) : new Pos(0, 0);
  }

  /** The place in a drawn line that is seen in a column. */
  private atViewLine(view: ViewModel, line: number, column: number): Pos {
    const at = Math.max(1, Math.min(view.getLineCount(), line));
    const index = indexAtColumn(view.getLineContent(at), column, this.tabSize);
    return toPos(view.coordinatesConverter.convertViewPositionToModelPosition({ lineNumber: at, column: Math.max(view.getLineMinColumn(at), index + 1) }));
  }

  /** One drawn line up or down, for `gj` and `gk`; undefined at the first and last. */
  displayLine(from: EnginePos, direction: -1 | 1, column: number): Pos | undefined {
    const view = this.view;
    if (!view) return undefined;
    const line = view.coordinatesConverter.convertModelPositionToViewPosition(this.position(from)).lineNumber + direction;
    return line < 1 || line > view.getLineCount() ? undefined : this.atViewLine(view, line, column);
  }

  /** By whole lines, a fold counting as one, or by what fits in the editor. */
  findPosV(start: EnginePos, amount: number, unit: "line" | "page", column?: number): Pos {
    const view = this.view;
    if (!view) return this.clipPos(start);
    const goal = column ?? this.charCoords(start).left;
    if (unit === "page") {
      const page = Math.max(1, Math.floor(this.getScrollInfo().clientHeight / this.defaultTextHeight()) - 2) * amount;
      const line = view.coordinatesConverter.convertModelPositionToViewPosition(this.position(start)).lineNumber;
      this.scrollTo(null, this.getScrollInfo().top + page * this.defaultTextHeight());
      return this.atViewLine(view, line + page, goal);
    }
    const direction = Math.sign(amount);
    const hidden = view.getHiddenAreas();
    let line = start.line;
    for (let i = 0; i < Math.abs(amount); i++) {
      let next = line + direction;
      for (let area; (area = hidden.find((h) => h.startLineNumber - 1 <= next && next < h.endLineNumber)); ) next = direction > 0 ? area.endLineNumber : area.startLineNumber - 2;
      if (next < 0 || next > this.lastLine()) break;
      line = next;
    }
    return new Pos(line, indexAtColumn(this.getLine(line), goal, this.tabSize));
  }

  /** The first or the last character of the drawn line that `from` is in, for `g0` and `g$`. */
  displayLineEdge(from: EnginePos, edge: "start" | "end"): Pos {
    const view = this.view;
    if (!view) return this.clipPos(from);
    const line = view.coordinatesConverter.convertModelPositionToViewPosition(this.position(from)).lineNumber;
    return this.atViewLine(view, line, edge === "start" ? 0 : visibleColumn(view.getLineContent(line), view.getLineContent(line).length - 1, this.tabSize));
  }

  getScrollInfo() {
    const layout = this.editor.getLayoutInfo();
    const bar = this.editor.getScrollWidth() > layout.contentWidth ? layout.horizontalScrollbarHeight : 0;
    return {
      left: this.editor.getScrollLeft(),
      top: this.view?.viewLayout.getFutureViewport().top ?? 0,
      height: this.editor.getScrollHeight(),
      width: this.editor.getScrollWidth(),
      clientHeight: layout.height - bar,
      clientWidth: layout.contentWidth,
    };
  }

  scrollTo(left?: number | null, top?: number | null): void {
    if (typeof left === "number") this.editor.setScrollLeft(left);
    if (typeof top === "number") this.editor.setScrollTop(Math.max(0, top), monaco.editor.ScrollType.Smooth);
  }

  scrollIntoView(pos?: EnginePos): void {
    if (this.shown) this.editor.revealPosition(this.position(pos ?? this.getCursor()), monaco.editor.ScrollType.Smooth);
  }

  // ---- The editor and its options ----

  focus = () => this.editor.focus();

  getWrapperElement = () => this.editor.getContainerDomNode();

  getInputField(): HTMLElement {
    // Monaco makes a new one for each file it shows.
    const root = this.editor.getDomNode();
    return root?.querySelector<HTMLElement>(".native-edit-context, textarea.inputarea") ?? this.editor.getContainerDomNode();
  }

  getOption(name: "textwidth" | "tabSize" | "indentUnit" | "firstLineNumber"): number;
  getOption(name: string): unknown;
  getOption(name: string): unknown {
    switch (name) {
      case "firstLineNumber":
        return 1;
      case "readOnly":
        return this.editor.getOption(monaco.editor.EditorOption.readOnly);
      case "tabSize":
        return this.tabSize;
      case "indentUnit":
        return this.model.getOptions().indentSize;
      case "indentWithTabs":
        return !this.model.getOptions().insertSpaces;
      case "textwidth":
        return this.state.textwidth;
      case "keyMap":
        return this.state.keyMap ?? "vim";
      case "mode":
        return this.model.getLanguageId();
    }
    return undefined;
  }

  setOption(name: string, value: unknown): void {
    if (name === "keyMap") this.state.keyMap = value as string;
    else if (name === "textwidth") this.state.textwidth = value as number;
    // `:set filetype=`
    else if (name === "mode") monaco.editor.setModelLanguage(this.model, !value || value === "null" ? "plaintext" : (value as string));
  }

  toggleOverwrite(on: boolean): void {
    this.state.overwrite = on;
  }

  /** Types over what is there, in Replace mode. */
  overWriteSelection(text: string): void {
    const ranges = this.sorted().map((s) => {
      const { lineNumber, column } = s.getPosition();
      return s.isEmpty() ? new monaco.Range(lineNumber, column, lineNumber, Math.min(column + 1, this.model.getLineMaxColumn(lineNumber))) : s;
    });
    this.edit(ranges.map((range) => ({ range, text })), afterEdit);
  }

  // ---- The command line ----

  openNotification(content: Node, options: { duration?: number } = {}): () => void {
    this.state.currentNotificationClose?.();
    const close = this.showDialog(content);
    this.state.currentNotificationClose = close;
    const duration = options.duration ?? 5000;
    if (duration) setTimeout(close, duration);
    return close;
  }

  openDialog(content: Element, callback: ((value: string) => void) | undefined, options: DialogOptions = {}): (value?: string) => void {
    this.state.currentNotificationClose?.();
    this.state.currentNotificationClose = undefined;
    const hide = this.showDialog(content);
    const input = content.querySelector("input");
    // Only says something, such as that a macro is being recorded.
    if (!input) return hide;
    let closed = false;
    const close = (value?: string) => {
      if (typeof value === "string") {
        input.value = value;
        return;
      }
      if (closed) return;
      closed = true;
      hide();
      // Unless another prompt has taken its place.
      if (!this.state.dialog?.querySelector("input")) this.focus();
      options.onClose?.();
    };
    if (options.value) input.value = options.value;
    input.addEventListener("keyup", (e) => void options.onKeyUp?.(e, input.value, close));
    input.addEventListener("keydown", (e) => {
      if (options.onKeyDown?.(e, input.value, close)) return;
      if (e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      const value = input.value;
      // First: the command may open the next prompt, or give the keyboard to another editor.
      close();
      if (e.key === "Enter") callback?.(value);
    });
    input.addEventListener("blur", () =>
      setTimeout(() => {
        if (document.activeElement !== input) close();
      }),
    );
    input.focus();
    return close;
  }

  /** Puts something in the command line's place, and gives what takes it away again. */
  private showDialog(content: Node): () => void {
    const dialog = document.createElement("div");
    dialog.className = "vim-dialog";
    dialog.append(content);
    this.state.dialog = dialog;
    this.signal("dialog");
    return () => {
      if (this.state.dialog !== dialog) return;
      this.state.dialog = null;
      this.signal("dialog");
    };
  }
}

interface DialogOptions {
  value?: string;
  onClose?: () => void;
  onKeyDown?: (e: KeyboardEvent, value: string, close: (value?: string) => void) => boolean | void;
  onKeyUp?: (e: KeyboardEvent, value: string, close: (value?: string) => void) => void;
}

interface Offsets {
  anchor: number;
  head: number;
}

/** A selection after changes: one with text in it keeps to that text, a cursor stays on `side` of what is inserted at it. */
function mapSelection(s: Offsets, changes: readonly Change[], side: -1 | 1 = -1): Offsets {
  if (s.anchor === s.head) {
    const at = mapOffset(s.head, side, changes, true)!;
    return { anchor: at, head: at };
  }
  const forward = s.anchor < s.head;
  return { anchor: mapOffset(s.anchor, forward ? 1 : -1, changes, true)!, head: mapOffset(s.head, forward ? -1 : 1, changes, true)! };
}

/** Cursors after each text that was put in. */
function afterEdit(changes: readonly Change[]): Offsets[] {
  let delta = 0;
  return changes.map((c) => {
    delta += c.text.length - c.length;
    const end = c.offset + c.length + delta;
    return { anchor: end, head: end };
  });
}

// ---- What the engine calls on the class ----

const KEY_COMMANDS: Record<string, string> = {
  Left: "cursorLeft",
  Right: "cursorRight",
  Up: "cursorUp",
  Down: "cursorDown",
  Home: "cursorHome",
  End: "cursorEnd",
  Backspace: "deleteLeft",
  Delete: "deleteRight",
};

const WORD = /[\w\p{Alphabetic}\p{Number}_]/u;

type Command = (cm: VimAdapter) => void;
export const adapterCommands: Record<string, Command | undefined> = {
  undo: (cm) => cm.undo(),
  redo: (cm) => cm.redo(),
  cursorCharLeft: (cm) => cm.trigger("cursorLeft"),
  toggleLineComment: (cm) => cm.execCommand("toggleLineComment"),
  indentAuto: (cm) => cm.execCommand("indentAuto"),
  // Through typing, so that the language indents the line and continues a comment.
  newlineAndIndent: (cm) => cm.operation(() => cm.editor.trigger("keyboard", "type", { text: "\n" })),
  save: (cm) => cm.host.save?.(cm),
};

const keys = Object.fromEntries(Object.entries(KEY_COMMANDS).map(([key, command]) => [key, (cm: VimAdapter) => cm.trigger(command)]));

const statics = {
  Pos,
  StringStream,
  commands: adapterCommands,
  keys,
  on,
  off,
  signal,
  isWordChar: (ch: string) => WORD.test(ch),
  addClass: () => {},
  rmClass: () => {},
  e_preventDefault: (e: Event) => e.preventDefault(),
  e_stop: (e: Event) => {
    e.preventDefault?.();
    e.stopPropagation?.();
  },
  lookupKey: (key: string, _map: string, handle: (binding: Command) => void) => {
    const command = keys[key.replace(/^Arrow/, "")];
    if (command) handle(command);
  },
  // The pair around the cursor covers being on either tag.
  findMatchingTag: () => null,
  findEnclosingTag: (cm: VimAdapter, pos: EnginePos) => {
    const pair = enclosingTags(cm.getValue(), cm.indexFromPos(pos));
    if (!pair) return undefined;
    const range = ([from, to]: [number, number]) => ({ from: cm.posFromIndex(from), to: cm.posFromIndex(to) });
    return { open: range(pair.open), close: range(pair.close) };
  },
};

/** The class with what the engine calls on it. */
export function engineEditor(): CodeMirrorConstructor {
  Object.defineProperty(VimAdapter, "isMac", { get: isMac, configurable: true });
  return Object.assign(VimAdapter, statics) as unknown as CodeMirrorConstructor;
}
