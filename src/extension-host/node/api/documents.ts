// Text documents as extensions see them (SRS EXT-6): copies of what is open
// in the window, which tells of every change. Reading one asks nobody.

import type * as vscode from "vscode";
import { cancelled } from "../../protocol/rpc";
import type { ContentChange, DocumentData, HostServices, TextEditData } from "../../protocol/services";
import { eolText, fromTextEdit, tokenFor, toRange } from "../convert";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { isUri, Position, Range, TextEdit, Uri } from "./basics";
import { EndOfLine, TextDocumentChangeReason } from "./enums";
import { Disposable, EventEmitter, reportError } from "./events";

/** How long all extensions together may hold up a save, and how often one may be too slow. */
const SAVE_LIMIT = 1750;
const MAX_LATE = 3;
/** A regular expression that takes long to find a word is not let loose on a longer line. */
const MAX_WORD_LINE = 10_000;

class Line implements vscode.TextLine {
  constructor(
    readonly lineNumber: number,
    readonly text: string,
    private readonly isLast: boolean,
  ) {}
  get range(): Range {
    return new Range(this.lineNumber, 0, this.lineNumber, this.text.length);
  }
  get rangeIncludingLineBreak(): Range {
    return this.isLast ? this.range : new Range(this.lineNumber, 0, this.lineNumber + 1, 0);
  }
  get firstNonWhitespaceCharacterIndex(): number {
    return /^\s*/.exec(this.text)![0].length;
  }
  get isEmptyOrWhitespace(): boolean {
    return this.firstNonWhitespaceCharacterIndex === this.text.length;
  }
}

export class Document {
  lines: string[];
  eol: string;
  version: number;
  language: string;
  dirty: boolean;
  encoding: string;
  closed = false;
  readonly uri: vscode.Uri;
  /** What extensions get. */
  readonly api: vscode.TextDocument;
  /** Where each line starts, as far as that has been asked for. */
  private starts: number[] = [0];

  constructor(
    data: DocumentData,
    private readonly owner: { wordsOf(language: string): RegExp; save(uri: vscode.Uri): Promise<boolean> },
  ) {
    this.uri = data.uri as vscode.Uri;
    ({ lines: this.lines, eol: this.eol, version: this.version, language: this.language, dirty: this.dirty, encoding: this.encoding } = data);
    this.api = this.createApi();
  }

  private createApi(): vscode.TextDocument {
    const document = this;
    return Object.freeze<vscode.TextDocument>({
      get uri() {
        return document.uri;
      },
      get fileName() {
        return document.uri.fsPath;
      },
      get isUntitled() {
        return document.uri.scheme === "untitled";
      },
      get languageId() {
        return document.language;
      },
      get encoding() {
        return document.encoding;
      },
      get version() {
        return document.version;
      },
      get isDirty() {
        return document.dirty;
      },
      get isClosed() {
        return document.closed;
      },
      get eol() {
        return document.eol === "\n" ? EndOfLine.LF : EndOfLine.CRLF;
      },
      get lineCount() {
        return document.lines.length;
      },
      save: () => (document.closed ? Promise.reject(new Error("Document has been closed")) : document.owner.save(document.uri)),
      lineAt: (line) => document.lineAt(line),
      offsetAt: (position) => document.offsetAt(position),
      positionAt: (offset) => document.positionAt(offset),
      getText: (range) => document.text(range),
      getWordRangeAtPosition: (position, regex) => document.wordAt(position, regex),
      validateRange: (range) => document.validRange(range),
      validatePosition: (position) => document.validPosition(position),
    });
  }

  private lineAt(at: number | vscode.Position): vscode.TextLine {
    const line = typeof at === "number" ? at : at?.line;
    if (typeof line !== "number" || !Number.isInteger(line) || line < 0 || line >= this.lines.length) throw new Error("Illegal value for `line`");
    return new Line(line, this.lines[line]!, line === this.lines.length - 1);
  }

  private start(line: number): number {
    const { starts, lines, eol } = this;
    for (let i = starts.length; i <= line; i++) starts.push(starts[i - 1]! + lines[i - 1]!.length + eol.length);
    return starts[line]!;
  }

  offsetAt(position: vscode.Position): number {
    const { line, character } = this.validPosition(position);
    return this.start(line) + character;
  }

  positionAt(offset: number): Position {
    const wanted = Math.max(0, Math.floor(offset) || 0);
    let [low, high] = [0, this.lines.length - 1];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.start(middle) <= wanted) low = middle;
      else high = middle - 1;
    }
    // Between the two characters of a line's end there is no position.
    return new Position(low, Math.min(wanted - this.start(low), this.lines[low]!.length));
  }

  text(within?: vscode.Range): string {
    if (!within) return this.lines.join(this.eol);
    const { start, end } = this.validRange(within);
    if (start.line === end.line) return this.lines[start.line]!.slice(start.character, end.character);
    return [this.lines[start.line]!.slice(start.character), ...this.lines.slice(start.line + 1, end.line), this.lines[end.line]!.slice(0, end.character)].join(this.eol);
  }

  validPosition(position: vscode.Position): Position {
    if (!Position.is(position)) throw new Error("Invalid argument");
    const line = Math.floor(position.line);
    if (line < 0) return new Position(0, 0);
    if (line >= this.lines.length) return new Position(this.lines.length - 1, this.lines.at(-1)!.length);
    const character = Math.min(Math.max(0, Math.floor(position.character)), this.lines[line]!.length);
    return line === position.line && character === position.character ? Position.of(position) : new Position(line, character);
  }

  validRange(range: vscode.Range): Range {
    if (!Range.is(range)) throw new Error("Invalid argument");
    const [start, end] = [this.validPosition(range.start), this.validPosition(range.end)];
    return range instanceof Range && start === range.start && end === range.end ? range : new Range(start, end);
  }

  wordAt(position: vscode.Position, regex?: RegExp): Range | undefined {
    const { line, character } = this.validPosition(position);
    const text = this.lines[line]!;
    if (text.length > MAX_WORD_LINE) return undefined;
    let words = this.owner.wordsOf(this.language);
    // One that matches nothing at all would find a word everywhere.
    if (regex && !new RegExp(`^(?:${regex.source})$`, regex.flags).test("")) words = regex;
    const all = new RegExp(words.source, words.flags.includes("g") ? words.flags : `${words.flags}g`);
    for (const { index, 0: word } of text.matchAll(all)) {
      if (index > character) return undefined;
      if (word && index + word.length >= character) return new Range(line, index, line, index + word.length);
    }
    return undefined;
  }

  /** The changes come from the last to the first, so each still finds its place. */
  apply(changes: readonly ContentChange[], version: number, eol: string): void {
    for (const { range, text } of changes) {
      const [line, character, endLine, endCharacter] = range;
      const added = text.split(/\r\n|\r|\n/);
      added[0] = this.lines[line]!.slice(0, character) + added[0]!;
      added.push(added.pop()! + this.lines[endLine]!.slice(endCharacter));
      // Spread as arguments, a very long text would be too many.
      if (added.length < 10_000) this.lines.splice(line, endLine - line + 1, ...added);
      else this.lines = [...this.lines.slice(0, line), ...added, ...this.lines.slice(endLine + 1)];
      this.starts.length = Math.min(this.starts.length, line + 1);
    }
    if (eol !== this.eol) this.starts.length = 1;
    this.eol = eol;
    this.version = version;
  }
}

/** Has several listeners answer one after the other, within a time that is for all of them. */
export async function askListeners<T>(listeners: Iterable<(limit: number) => Promise<T>>, limit: number): Promise<T[]> {
  const found: T[] = [];
  const end = Date.now() + limit;
  for (const listener of listeners) {
    const left = end - Date.now();
    if (left <= 0) break;
    found.push(await listener(left));
  }
  return found;
}

/** An event whose listeners may ask to be waited for. `waitUntil` works only while the listener runs. */
export async function callWaiting<E extends object>(extension: Extension, listener: (event: E) => unknown, event: E, limit: number): Promise<{ results: unknown[]; late: boolean }> {
  const waiting: Promise<unknown>[] = [];
  let open = true;
  const waitUntil = (promise: PromiseLike<unknown>) => {
    if (!open) throw new Error("waitUntil can not be called async");
    waiting.push(Promise.resolve(promise));
  };
  try {
    extension.run(() => listener(Object.freeze({ ...event, waitUntil })));
  } catch (error) {
    extension.run(() => reportError(error));
  }
  open = false;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), limit)));
  const settled = await Promise.race([Promise.allSettled(waiting), late]);
  clearTimeout(timer);
  for (const one of settled ?? []) if (one.status === "rejected") extension.run(() => reportError(one.reason));
  return { results: (settled ?? []).flatMap((one) => (one.status === "fulfilled" ? [one.value] : [])), late: !settled };
}

type ContentProvider = { extension: Extension; provider: vscode.TextDocumentContentProvider };

export class Documents {
  private readonly all = new Map<string, Document>();
  private readonly words = new Map<string, RegExp>();
  private readonly providers = new Map<number, ContentProvider>();
  private nextProvider = 0;

  readonly opened = new EventEmitter<vscode.TextDocument>();
  readonly closed = new EventEmitter<vscode.TextDocument>();
  readonly changed = new EventEmitter<vscode.TextDocumentChangeEvent>();
  readonly saved = new EventEmitter<vscode.TextDocument>();
  private readonly willSave = new Set<{ extension: Extension; listener: (event: vscode.TextDocumentWillSaveEvent) => unknown; late: number }>();
  /** Called after a document is there, before extensions hear of it. */
  onOpen: (document: Document) => void = () => undefined;
  /** Whether names that differ in upper and lower case are those of the same file there. */
  ignoresCase: (uri: vscode.Uri) => boolean = () => false;

  constructor(private readonly host: Host) {}

  get list(): vscode.TextDocument[] {
    return [...this.all.values()].map((document) => document.api);
  }
  get(uri: { toString(): string }): Document | undefined {
    return this.all.get(uri.toString());
  }

  private readonly owner = {
    wordsOf: (language: string) => this.words.get(language) ?? this.words.get("") ?? /\w+/g,
    save: (uri: vscode.Uri) => this.host.window.documents.save(uri),
  };

  /** Extensions are not told of it here. */
  add(data: DocumentData): Document {
    const document = new Document(data, this.owner);
    this.all.set(document.uri.toString(), document);
    this.onOpen(document);
    return document;
  }

  readonly service: HostServices["documents"] = {
    onOpened: (data) => this.opened.fire(this.add(data).api),
    onClosed: (uri) => {
      const document = this.get(uri);
      if (!document) return;
      this.all.delete(uri.toString());
      document.closed = true;
      // Saved or not, there is nothing left to save.
      document.dirty = false;
      this.closed.fire(document.api);
    },
    onChanged: (uri, { version, eol, changes, dirty, reason }) => {
      const document = this.get(uri);
      if (!document) return;
      document.dirty = dirty;
      document.apply(changes, version, eol);
      this.changed.fire({
        document: document.api,
        contentChanges: changes.map(({ range, offset, length, text }) => ({ range: toRange(range), rangeOffset: offset, rangeLength: length, text })),
        reason: reason && (reason === "undo" ? TextDocumentChangeReason.Undo : TextDocumentChangeReason.Redo),
      });
    },
    onLanguage: (uri, language) => {
      const document = this.get(uri);
      if (!document || document.language === language) return;
      // For extensions, a document in another language is another document.
      this.closed.fire(document.api);
      document.language = language;
      this.onOpen(document);
      this.opened.fire(document.api);
    },
    onState: (uri, { dirty, encoding }) => {
      const document = this.get(uri);
      if (!document) return;
      const changed = document.dirty !== dirty || document.encoding !== encoding;
      document.dirty = dirty;
      document.encoding = encoding;
      // As VS Code does: an event without changes tells of it.
      if (changed) this.changed.fire({ document: document.api, contentChanges: [], reason: undefined });
    },
    onSaved: (uri) => {
      const document = this.get(uri);
      if (document) this.saved.fire(document.api);
    },
    onWords: (language, pattern, flags) => void this.words.set(language, new RegExp(pattern, flags)),
    willSave: (uri, reason) => this.askBeforeSave(uri, reason),
    content: async (id, uri, token) => {
      const entry = this.providers.get(id);
      const text = await entry?.extension.run(() => entry.provider.provideTextDocumentContent(uri as vscode.Uri, tokenFor(token)));
      return typeof text === "string" ? text : undefined;
    },
  };

  private async askBeforeSave(uri: { toString(): string }, reason: number): Promise<TextEditData[]> {
    const document = this.get(uri);
    if (!document) return [];
    const asked = [...this.willSave]
      .filter((entry) => entry.late < MAX_LATE)
      .map((entry) => async (limit: number): Promise<TextEditData[]> => {
        const { version } = document;
        const { results, late } = await callWaiting(entry.extension, entry.listener as (event: object) => unknown, { document: document.api, reason }, limit);
        if (late) {
          entry.late++;
          this.host.log("warn", `It took too long before ${uri.toString()} was saved, so the save went on without it.`, entry.extension.id);
        }
        // Edits for another version would land in the wrong place.
        if (document.version !== version) return [];
        return results.flatMap((result) => (Array.isArray(result) && result.every((edit) => TextEdit.is(edit)) ? (result as TextEdit[]).map((edit) => ({ ...fromTextEdit(edit), eol: eolText(edit.newEol) })) : []));
      });
    return (await askListeners(asked, SAVE_LIMIT)).flat();
  }

  onWillSave(extension: Extension): vscode.Event<vscode.TextDocumentWillSaveEvent> {
    return (listener, thisArgs, disposables) => {
      const entry = { extension, listener: (event: vscode.TextDocumentWillSaveEvent) => listener.call(thisArgs, event), late: 0 };
      this.willSave.add(entry);
      const registration = new Disposable(() => this.willSave.delete(entry));
      if (Array.isArray(disposables)) disposables.push(registration);
      return registration;
    };
  }

  async open(what?: string | vscode.Uri | { language?: string; content?: string; encoding?: string }, options?: { encoding?: string }): Promise<vscode.TextDocument> {
    const { documents } = this.host.window;
    if (typeof what === "string" || isUri(what)) {
      const uri = typeof what === "string" ? Uri.file(what) : what;
      const known = this.get(uri) ?? this.inOtherCase(uri);
      if (known && (!options?.encoding || options.encoding === known.encoding)) return known.api;
      return this.find(await documents.open(known?.uri ?? uri, options?.encoding));
    }
    return this.find(await documents.create({ language: what?.language, content: what?.content, encoding: what?.encoding }));
  }

  /** An open file keeps the address that it was opened with first. */
  private inOtherCase(uri: vscode.Uri): Document | undefined {
    if (!this.ignoresCase(uri)) return undefined;
    const address = uri.toString().toLowerCase();
    return [...this.all.values()].find((document) => document.uri.toString().toLowerCase() === address);
  }

  private find(uri: { toString(): string }): vscode.TextDocument {
    const document = this.get(uri);
    if (!document) throw cancelled();
    return document.api;
  }

  registerContentProvider(extension: Extension, scheme: string, provider: vscode.TextDocumentContentProvider): Disposable {
    if (["file", "untitled", "http", "https"].includes(scheme)) throw new Error(`scheme '${scheme}' already registered`);
    const id = ++this.nextProvider;
    const { documents } = this.host.window;
    this.providers.set(id, { extension, provider });
    documents.onContentProvider(id, scheme);
    const listening = provider.onDidChange && extension.event(provider.onDidChange)((uri) => this.get(uri) && documents.onContentChanged(id, uri));
    return new Disposable(() => {
      listening?.dispose();
      if (this.providers.delete(id)) documents.onContentProviderGone(id);
    });
  }
}
