// The classes that the whole extension API is built on: positions, ranges,
// addresses, texts and edits (SRS EXT-6). They behave as
// https://code.visualstudio.com/api/references/vscode-api says.

import { URI } from "monaco-editor/base/common/uri";
import type * as vscode from "vscode";
import { EndOfLine } from "./enums";

/** The window has the same class, from the same package: both must agree on every address. */
export const Uri = URI as unknown as typeof vscode.Uri;
export type Uri = vscode.Uri;
export const isUri = (value: unknown): value is Uri => URI.isUri(value);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const wrong = (what: string): never => {
  throw new Error(`Illegal argument: ${what}`);
};

export class Position {
  static is(value: unknown): value is vscode.Position {
    return value instanceof Position || (isObject(value) && typeof value.line === "number" && typeof value.character === "number");
  }
  static min(...positions: vscode.Position[]): Position {
    return Position.of(positions.reduce((a, b) => (b.line < a.line || (b.line === a.line && b.character < a.character) ? b : a)));
  }
  static max(...positions: vscode.Position[]): Position {
    return Position.of(positions.reduce((a, b) => (b.line > a.line || (b.line === a.line && b.character > a.character) ? b : a)));
  }
  static of(value: vscode.Position): Position {
    return value instanceof Position ? value : new Position(value.line, value.character);
  }

  readonly line: number;
  readonly character: number;

  constructor(line: number, character: number) {
    if (!(line >= 0)) wrong("line must be non-negative");
    if (!(character >= 0)) wrong("character must be non-negative");
    this.line = line;
    this.character = character;
  }

  isBefore(other: vscode.Position): boolean {
    return this.compareTo(other) < 0;
  }
  isBeforeOrEqual(other: vscode.Position): boolean {
    return this.compareTo(other) <= 0;
  }
  isAfter(other: vscode.Position): boolean {
    return this.compareTo(other) > 0;
  }
  isAfterOrEqual(other: vscode.Position): boolean {
    return this.compareTo(other) >= 0;
  }
  isEqual(other: vscode.Position): boolean {
    return this.compareTo(other) === 0;
  }
  compareTo(other: vscode.Position): number {
    return Math.sign(this.line - other.line || this.character - other.character);
  }

  translate(lineDelta?: number, characterDelta?: number): Position;
  translate(change: { lineDelta?: number; characterDelta?: number }): Position;
  translate(change: number | { lineDelta?: number; characterDelta?: number } | undefined = 0, characterDelta = 0): Position {
    if (change === null || characterDelta === null) wrong("a delta cannot be null");
    const [lines, characters] = typeof change === "number" ? [change, characterDelta] : [change.lineDelta ?? 0, change.characterDelta ?? 0];
    return lines === 0 && characters === 0 ? this : new Position(this.line + lines, this.character + characters);
  }

  with(line?: number, character?: number): Position;
  with(change: { line?: number; character?: number }): Position;
  with(change: number | { line?: number; character?: number } | undefined = this.line, character: number = this.character): Position {
    if (change === null || character === null) wrong("a position has no null");
    const [line, column] = typeof change === "number" ? [change, character] : [change.line ?? this.line, change.character ?? this.character];
    return line === this.line && column === this.character ? this : new Position(line, column);
  }

  toJSON(): unknown {
    return { line: this.line, character: this.character };
  }
}

export class Range {
  static is(value: unknown): value is vscode.Range {
    return value instanceof Range || (isObject(value) && Position.is(value.start) && Position.is(value.end));
  }
  static of(value: vscode.Range): Range {
    return value instanceof Range ? value : new Range(value.start, value.end);
  }

  readonly start: Position;
  readonly end: Position;

  constructor(start: vscode.Position, end: vscode.Position);
  constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number);
  constructor(a: number | vscode.Position, b: number | vscode.Position, endLine?: number, endCharacter?: number) {
    let start: Position | undefined;
    let end: Position | undefined;
    if (typeof a === "number" && typeof b === "number" && typeof endLine === "number" && typeof endCharacter === "number") {
      start = new Position(a, b);
      end = new Position(endLine, endCharacter);
    } else if (Position.is(a) && Position.is(b)) {
      start = Position.of(a);
      end = Position.of(b);
    }
    if (!start || !end) throw new Error("Illegal argument: a range needs two positions");
    const inOrder = start.isBeforeOrEqual(end);
    this.start = inOrder ? start : end;
    this.end = inOrder ? end : start;
  }

  get isEmpty(): boolean {
    return this.start.isEqual(this.end);
  }
  get isSingleLine(): boolean {
    return this.start.line === this.end.line;
  }

  contains(other: vscode.Position | vscode.Range): boolean {
    if (Range.is(other)) return this.contains(other.start) && this.contains(other.end);
    return Position.is(other) && this.start.isBeforeOrEqual(other) && this.end.isAfterOrEqual(other);
  }
  isEqual(other: vscode.Range): boolean {
    return this.start.isEqual(other.start) && this.end.isEqual(other.end);
  }
  intersection(other: vscode.Range): Range | undefined {
    const start = Position.max(this.start, other.start);
    const end = Position.min(this.end, other.end);
    return start.isAfter(end) ? undefined : new Range(start, end);
  }
  union(other: vscode.Range): Range {
    if (this.contains(other)) return this;
    return new Range(Position.min(this.start, other.start), Position.max(this.end, other.end));
  }

  with(start?: vscode.Position, end?: vscode.Position): Range;
  with(change: { start?: vscode.Position; end?: vscode.Position }): Range;
  with(change: vscode.Position | { start?: vscode.Position; end?: vscode.Position } | undefined = this.start, end: vscode.Position = this.end): Range {
    if (change === null || end === null) wrong("a range has no null");
    const [first, last] = Position.is(change) ? [change, end] : [change.start ?? this.start, change.end ?? this.end];
    return this.start.isEqual(first) && this.end.isEqual(last) ? this : new Range(first, last);
  }

  toJSON(): unknown {
    return [this.start, this.end];
  }
}

export class Selection extends Range {
  static override is(value: unknown): value is vscode.Selection {
    return value instanceof Selection || (Range.is(value) && Position.is((value as { anchor?: unknown }).anchor) && Position.is((value as { active?: unknown }).active));
  }

  readonly anchor: Position;
  readonly active: Position;

  constructor(anchor: vscode.Position, active: vscode.Position);
  constructor(anchorLine: number, anchorCharacter: number, activeLine: number, activeCharacter: number);
  constructor(a: number | vscode.Position, b: number | vscode.Position, activeLine?: number, activeCharacter?: number) {
    const anchor = Position.is(a) ? Position.of(a) : new Position(a, b as number);
    const active = Position.is(a) ? Position.of(b as vscode.Position) : new Position(activeLine!, activeCharacter!);
    super(anchor, active);
    this.anchor = anchor;
    this.active = active;
  }

  get isReversed(): boolean {
    return this.anchor === this.end && !this.isEmpty;
  }

  override toJSON(): unknown {
    return { start: this.start, end: this.end, active: this.active, anchor: this.anchor };
  }
}

export class Location {
  static is(value: unknown): value is vscode.Location {
    return value instanceof Location || (isObject(value) && Range.is(value.range) && isUri(value.uri));
  }

  uri: Uri;
  range!: vscode.Range;

  constructor(uri: Uri, rangeOrPosition: vscode.Range | vscode.Position) {
    this.uri = uri;
    if (!rangeOrPosition) return;
    if (Range.is(rangeOrPosition)) this.range = rangeOrPosition;
    else if (Position.is(rangeOrPosition)) this.range = new Range(rangeOrPosition, rangeOrPosition);
    else wrong("a location needs a range or a position");
  }

  toJSON(): unknown {
    return { uri: this.uri, range: this.range };
  }
}

export class ThemeColor {
  constructor(readonly id: string) {}
}

export class ThemeIcon {
  static readonly File = new ThemeIcon("file");
  static readonly Folder = new ThemeIcon("folder");
  constructor(
    readonly id: string,
    readonly color?: ThemeColor,
  ) {}
}

export class RelativePattern {
  pattern: string;
  #base!: string;
  #baseUri!: Uri;

  constructor(base: vscode.WorkspaceFolder | Uri | string, pattern: string) {
    if (typeof pattern !== "string") wrong("pattern");
    if (typeof base === "string") this.baseUri = Uri.file(base);
    else if (isUri(base)) this.baseUri = base;
    else if (isObject(base) && isUri(base.uri)) this.baseUri = base.uri;
    else wrong("base");
    this.pattern = pattern;
  }

  get base(): string {
    return this.#base;
  }
  set base(base: string) {
    this.#base = base;
    this.#baseUri = Uri.file(base);
  }
  get baseUri(): Uri {
    return this.#baseUri;
  }
  set baseUri(uri: Uri) {
    this.#baseUri = uri;
    this.#base = uri.fsPath;
  }

  toJSON(): unknown {
    return { pattern: this.pattern, base: this.base, baseUri: this.baseUri };
  }
}

export class MarkdownString {
  static is(value: unknown): value is vscode.MarkdownString {
    return value instanceof MarkdownString || (isObject(value) && typeof value.value === "string" && typeof value.appendMarkdown === "function");
  }

  value: string;
  isTrusted?: boolean | { readonly enabledCommands: readonly string[] };
  supportThemeIcons?: boolean;
  supportHtml?: boolean;
  baseUri?: Uri;

  constructor(value = "", supportThemeIcons = false) {
    this.value = value;
    this.supportThemeIcons = supportThemeIcons;
  }

  appendText(value: string): this {
    const escaped = value.replace(/[\\`*_{}[\]()#+\-!~<>&|.]/g, "\\$&");
    this.value += escaped.replace(/^([ \t]+)/gm, (_all, spaces: string) => "&nbsp;".repeat(spaces.length)).replace(/\n/g, "\n\n");
    return this;
  }
  appendMarkdown(value: string): this {
    this.value += value;
    return this;
  }
  appendCodeblock(code: string, language = ""): this {
    // A fence longer than any in the code.
    const longest = Math.max(2, ...(code.match(/`{3,}/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(longest + 1);
    this.value += `\n${fence}${language}\n${code}\n${fence}\n`;
    return this;
  }
}

export class SnippetString {
  static is(value: unknown): value is vscode.SnippetString {
    return value instanceof SnippetString || (isObject(value) && typeof value.value === "string" && typeof value.appendPlaceholder === "function");
  }

  value: string;
  #tabstop = 1;

  constructor(value = "") {
    this.value = value;
  }

  #number(number: number | undefined): number {
    if (number === undefined) return this.#tabstop++;
    this.#tabstop = Math.max(this.#tabstop, number + 1);
    return number;
  }
  /** A default value, or what a function writes into a snippet of its own. */
  #inner(value: string | ((snippet: SnippetString) => unknown)): string {
    if (typeof value === "string") return value.replace(/[$}\\]/g, "\\$&");
    const nested = new SnippetString();
    nested.#tabstop = this.#tabstop;
    value(nested);
    this.#tabstop = nested.#tabstop;
    return nested.value;
  }

  appendText(text: string): this {
    this.value += text.replace(/[$}\\]/g, "\\$&");
    return this;
  }
  appendTabstop(number?: number): this {
    this.value += `$${this.#number(number)}`;
    return this;
  }
  appendPlaceholder(value: string | ((snippet: SnippetString) => unknown), number?: number): this {
    const at = this.#number(number);
    this.value += `\${${at}:${this.#inner(value)}}`;
    return this;
  }
  appendChoice(values: readonly string[], number?: number): this {
    this.value += `\${${this.#number(number)}|${values.map((value) => value.replace(/[|\\,]/g, "\\$&")).join(",")}|}`;
    return this;
  }
  appendVariable(name: string, defaultValue: string | ((snippet: SnippetString) => unknown)): this {
    this.value += defaultValue ? `\${${name}:${this.#inner(defaultValue)}}` : `\${${name}}`;
    return this;
  }
}

export class TextEdit {
  static is(value: unknown): value is vscode.TextEdit {
    return value instanceof TextEdit || (isObject(value) && Range.is(value.range) && typeof value.newText === "string");
  }
  static replace(range: vscode.Range, newText: string): TextEdit {
    return new TextEdit(range, newText);
  }
  static insert(position: vscode.Position, newText: string): TextEdit {
    return new TextEdit(new Range(position, position), newText);
  }
  static delete(range: vscode.Range): TextEdit {
    return new TextEdit(range, "");
  }
  static setEndOfLine(eol: EndOfLine): TextEdit {
    const edit = new TextEdit(new Range(0, 0, 0, 0), "");
    edit.newEol = eol;
    return edit;
  }

  range: vscode.Range;
  newText: string;
  newEol?: EndOfLine;

  constructor(range: vscode.Range, newText: string) {
    if (range !== null && !Range.is(range)) wrong("range");
    this.range = range;
    this.newText = newText ?? "";
  }

  toJSON(): unknown {
    return { range: this.range, newText: this.newText, newEol: this.newEol };
  }
}

export class SnippetTextEdit {
  static is(value: unknown): value is vscode.SnippetTextEdit {
    return value instanceof SnippetTextEdit || (isObject(value) && Range.is(value.range) && SnippetString.is(value.snippet));
  }
  static replace(range: vscode.Range, snippet: vscode.SnippetString): SnippetTextEdit {
    return new SnippetTextEdit(range, snippet);
  }
  static insert(position: vscode.Position, snippet: vscode.SnippetString): SnippetTextEdit {
    return new SnippetTextEdit(new Range(position, position), snippet);
  }

  keepWhitespace?: boolean;
  constructor(
    public range: vscode.Range,
    public snippet: vscode.SnippetString,
  ) {}
}

export class NotebookRange {
  static is(value: unknown): value is vscode.NotebookRange {
    return value instanceof NotebookRange || (isObject(value) && typeof value.start === "number" && typeof value.end === "number");
  }

  readonly start: number;
  readonly end: number;
  constructor(start: number, end: number) {
    if (!(start >= 0)) wrong("start must be non-negative");
    if (!(end >= 0)) wrong("end must be non-negative");
    this.start = Math.min(start, end);
    this.end = Math.max(start, end);
  }
  get isEmpty(): boolean {
    return this.start === this.end;
  }
  with(change: { start?: number; end?: number }): NotebookRange {
    const { start = this.start, end = this.end } = change;
    return start === this.start && end === this.end ? this : new NotebookRange(start, end);
  }
}

export class NotebookEdit {
  static is(value: unknown): value is vscode.NotebookEdit {
    return value instanceof NotebookEdit || (isObject(value) && NotebookRange.is(value.range) && Array.isArray(value.newCells));
  }
  static replaceCells(range: vscode.NotebookRange, newCells: vscode.NotebookCellData[]): NotebookEdit {
    return new NotebookEdit(range, newCells);
  }
  static insertCells(index: number, newCells: vscode.NotebookCellData[]): NotebookEdit {
    return new NotebookEdit(new NotebookRange(index, index), newCells);
  }
  static deleteCells(range: vscode.NotebookRange): NotebookEdit {
    return new NotebookEdit(range, []);
  }
  static updateCellMetadata(index: number, newCellMetadata: { [key: string]: unknown }): NotebookEdit {
    const edit = new NotebookEdit(new NotebookRange(index, index), []);
    edit.newCellMetadata = newCellMetadata;
    return edit;
  }
  static updateNotebookMetadata(newNotebookMetadata: { [key: string]: unknown }): NotebookEdit {
    const edit = new NotebookEdit(new NotebookRange(0, 0), []);
    edit.newNotebookMetadata = newNotebookMetadata;
    return edit;
  }

  newCellMetadata?: { [key: string]: any };
  newNotebookMetadata?: { [key: string]: any };
  constructor(
    public range: vscode.NotebookRange,
    public newCells: vscode.NotebookCellData[],
  ) {}
}

// ---- Edits of several files ----

type FileOptions = { overwrite?: boolean; ignoreIfExists?: boolean; ignoreIfNotExists?: boolean; recursive?: boolean; contents?: Uint8Array | vscode.DataTransferFile };
export type EditEntry =
  | { kind: "text"; uri: Uri; edit: vscode.TextEdit; metadata?: vscode.WorkspaceEditEntryMetadata }
  | { kind: "snippet"; uri: Uri; edit: vscode.SnippetTextEdit; metadata?: vscode.WorkspaceEditEntryMetadata }
  | { kind: "notebook"; uri: Uri; edit: vscode.NotebookEdit; metadata?: vscode.WorkspaceEditEntryMetadata }
  | { kind: "file"; from?: Uri; to?: Uri; options: FileOptions; metadata?: vscode.WorkspaceEditEntryMetadata };

/** The entries of an edit, in the order they were made. */
export const editEntries = new WeakMap<object, EditEntry[]>();

export class WorkspaceEdit {
  constructor() {
    editEntries.set(this, []);
  }
  get #entries(): EditEntry[] {
    return editEntries.get(this)!;
  }

  get size(): number {
    return this.entries().length;
  }

  replace(uri: Uri, range: vscode.Range, newText: string, metadata?: vscode.WorkspaceEditEntryMetadata): void {
    this.#entries.push({ kind: "text", uri, edit: new TextEdit(range, newText), metadata });
  }
  insert(uri: Uri, position: vscode.Position, newText: string, metadata?: vscode.WorkspaceEditEntryMetadata): void {
    this.replace(uri, new Range(position, position), newText, metadata);
  }
  delete(uri: Uri, range: vscode.Range, metadata?: vscode.WorkspaceEditEntryMetadata): void {
    this.replace(uri, range, "", metadata);
  }

  has(uri: Uri): boolean {
    return this.#entries.some((entry) => entry.kind !== "file" && entry.uri.toString() === uri.toString());
  }

  set(uri: Uri, edits: readonly unknown[]): void {
    const own = this.#entries;
    for (let i = own.length - 1; i >= 0; i--) {
      const entry = own[i]!;
      if (entry.kind !== "file" && entry.uri.toString() === uri.toString()) own.splice(i, 1);
    }
    for (const item of edits ?? []) {
      if (!item) continue;
      const [edit, metadata] = (Array.isArray(item) ? item : [item]) as [unknown, vscode.WorkspaceEditEntryMetadata | undefined];
      if (NotebookEdit.is(edit)) own.push({ kind: "notebook", uri, edit, metadata });
      else if (SnippetTextEdit.is(edit)) own.push({ kind: "snippet", uri, edit, metadata });
      else if (TextEdit.is(edit)) own.push({ kind: "text", uri, edit, metadata });
    }
  }

  get(uri: Uri): vscode.TextEdit[] {
    return this.#entries.flatMap((entry) => (entry.kind === "text" && entry.uri.toString() === uri.toString() ? [entry.edit] : []));
  }

  createFile(uri: Uri, options: FileOptions = {}, metadata?: vscode.WorkspaceEditEntryMetadata): void {
    this.#entries.push({ kind: "file", to: uri, options, metadata });
  }
  deleteFile(uri: Uri, options: FileOptions = {}, metadata?: vscode.WorkspaceEditEntryMetadata): void {
    this.#entries.push({ kind: "file", from: uri, options, metadata });
  }
  renameFile(oldUri: Uri, newUri: Uri, options: FileOptions = {}, metadata?: vscode.WorkspaceEditEntryMetadata): void {
    this.#entries.push({ kind: "file", from: oldUri, to: newUri, options, metadata });
  }

  entries(): [Uri, vscode.TextEdit[]][] {
    const byUri = new Map<string, [Uri, vscode.TextEdit[]]>();
    for (const entry of this.#entries) {
      if (entry.kind !== "text") continue;
      const key = entry.uri.toString();
      if (!byUri.has(key)) byUri.set(key, [entry.uri, []]);
      byUri.get(key)![1].push(entry.edit);
    }
    return [...byUri.values()];
  }

  toJSON(): unknown {
    return this.entries();
  }
}
