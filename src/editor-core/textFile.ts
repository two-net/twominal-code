// A text file being edited: its Monaco model, the encoding and version it
// was read with, whether it has unsaved changes, and how it saves.
//
// "Dirty" compares the model's alternative version id with the one at the
// last save or load, so undoing back to the saved text makes it clean again.
// Saves check that the file on disk is still the version that was read
// (mtime and size); if not, they fail with `SaveConflictError` and the
// workbench offers to compare or overwrite.

import { signal } from "@preact/signals";
import { Emitter } from "../base/event";
import { t } from "../base/l10n";
import { basename } from "../base/paths";
import { isWindows } from "../base/os";
import { isPlatformError } from "../platform/ipc";
import { decode, encode, encodingFromBOM, sniff } from "./encoding";
import { languageFor } from "./languages";
import { applyModelOptions, monaco } from "./monaco";
import { diskStore, type Store, type Version } from "./resources";
import { runSaveParticipants, type SaveReason } from "./saveFlow";
import { settings } from "./settings";
import { minimalLineEdit } from "./textEdits";

export class SaveConflictError extends Error {
  constructor(readonly file: TextFile) {
    super(t("The content of {0} on disk is newer than the version being saved.", file.name.value));
  }
}

export class BinaryFileError extends Error {
  constructor(readonly path: string) {
    super(t("{0} is binary or uses an unsupported text encoding.", basename(path)));
  }
}

const UNTITLED_SCHEME = "untitled";

/** What a backup has of a file besides its text. Those of earlier versions of the app have nothing of it. */
export interface KeptState {
  /** The file on the disk that the changes were made to; null if there was none. */
  version?: Version | null;
  encoding?: string;
  bom?: boolean;
  eol?: string;
}
/** No file has this version, so a file that is there now is another one. */
const NO_FILE: Version = { mtime: 0, size: 0 };

const eolSequence = (eol: string) => (eol === "\r\n" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);

export class TextFile {
  /** Has the text in a backup before the file is written, which can end in the middle (SRS REL-1). Does not fail. */
  static keepSafe: (file: TextFile) => Promise<void> = async () => undefined;

  readonly model: monaco.editor.ITextModel;
  /** The file's path on the disk. Untitled files have none, and neither do those that extensions provide. */
  readonly path: string | undefined;
  readonly name = signal("");
  readonly dirty = signal(false);
  readonly language = signal("plaintext");
  /** The language its name and text stand for. The user can have chosen another. */
  private guess: string | undefined;
  /** The file was deleted on disk while open. */
  readonly orphaned = signal(false);
  readonly readonly = signal(false);
  readonly encoding = signal("utf8");
  /** UTF-16 files keep the byte order mark they had. */
  private bom = false;
  private version: Version | undefined;
  private savedVersionId: number;
  private saving: Promise<void> | undefined;
  /** Not on disk yet: saving creates it. */
  private isNew = false;
  private readonly saveEmitter = new Emitter<SaveReason>();
  readonly onDidSave = this.saveEmitter.event;
  private readonly disposeEmitter = new Emitter<void>();
  readonly onWillDispose = this.disposeEmitter.event;

  /** Without a store, it is an untitled file. */
  private constructor(
    model: monaco.editor.ITextModel,
    name: string,
    private readonly store?: Store,
  ) {
    this.model = model;
    this.path = model.uri.scheme === "file" ? model.uri.fsPath : undefined;
    this.name.value = name;
    this.savedVersionId = model.getAlternativeVersionId();
    this.language.value = model.getLanguageId();
    model.onDidChangeLanguage((e) => (this.language.value = e.newLanguage));
    model.onDidChangeContent(() => this.updateDirty());
  }

  get resource(): monaco.Uri {
    return this.model.uri;
  }

  get isUntitled(): boolean {
    return !this.store;
  }

  /** Where an untitled file is to be saved, if whoever made it said so ("untitled:/project/new.ts"). */
  get plannedPath(): string | undefined {
    return this.isUntitled && this.resource.path.startsWith("/") ? this.resource.fsPath : undefined;
  }

  /** Reads a file. Throws `BinaryFileError` for binary files unless `forceText`. */
  static load(path: string, options: { encoding?: string; forceText?: boolean } = {}): Promise<TextFile> {
    return TextFile.loadFrom(monaco.Uri.file(path), path, diskStore(path), options);
  }

  /** Reads a file that an extension provides. */
  static loadResource(uri: monaco.Uri, store: Store, options: { encoding?: string; forceText?: boolean } = {}): Promise<TextFile> {
    return TextFile.loadFrom(uri, uri.path, store, options);
  }

  private static async loadFrom(uri: monaco.Uri, path: string, store: Store, options: { encoding?: string; forceText?: boolean }): Promise<TextFile> {
    const { bytes, version, readonly } = await store.read();
    if (!options.forceText && !encodingFromBOM(bytes) && sniff(bytes).binary) throw new BinaryFileError(path);
    const preferred = options.encoding ?? settings().get<string>("files.encoding", { resource: path }) ?? "utf8";
    const decoded = decode(bytes, preferred);
    const firstLine = decoded.text.slice(0, 200).split(/\r?\n/, 1)[0];
    const model = monaco.editor.createModel(decoded.text, languageFor(path, firstLine), uri);
    const file = new TextFile(model, basename(path), store);
    file.guess = model.getLanguageId();
    file.encoding.value = decoded.encoding;
    file.bom = encodingFromBOM(bytes) !== undefined;
    file.version = version;
    file.readonly.value = readonly;
    if (!/\r?\n/.test(decoded.text)) file.setDefaultEOL();
    applyModelOptions(model, path);
    return file;
  }

  /** A file that does not exist yet (`twc new.txt`): empty until saved. */
  static missing(path: string): TextFile {
    const model = monaco.editor.createModel("", languageFor(path), monaco.Uri.file(path));
    const file = new TextFile(model, basename(path), diskStore(path));
    file.guess = model.getLanguageId();
    file.encoding.value = settings().get<string>("files.encoding", { resource: path }) ?? "utf8";
    file.isNew = true;
    file.setDefaultEOL();
    applyModelOptions(model, path);
    return file;
  }

  /** A new untitled file, e.g. "Untitled-1", or one with a path for later. */
  static untitled(name: string, text = "", language?: string): TextFile {
    const uri = monaco.Uri.from({ scheme: UNTITLED_SCHEME, path: name });
    const planned = name.startsWith("/");
    const model = monaco.editor.createModel(text, language ?? (planned ? languageFor(name) : undefined) ?? "plaintext", uri);
    const file = new TextFile(model, planned ? basename(name) : name);
    const encoding = settings().get<string>("files.encoding") ?? "utf8";
    file.encoding.value = encoding;
    file.setDefaultEOL();
    applyModelOptions(model, undefined);
    // An untitled file with text is unsaved work.
    file.updateDirty();
    return file;
  }

  /** A file that cannot be read now, with the text that a backup has. It can still be saved, or read again later. */
  static restored(uri: monaco.Uri, text: string, store: Store, kept: KeptState): TextFile {
    const path = uri.scheme === "file" ? uri.fsPath : uri.path;
    const model = monaco.editor.createModel(text, languageFor(path, text.slice(0, 200).split(/\r?\n/, 1)[0]), uri);
    const file = new TextFile(model, basename(path), store);
    file.guess = model.getLanguageId();
    file.encoding.value = kept.encoding ?? settings().get<string>("files.encoding", { resource: path }) ?? "utf8";
    file.bom = !!kept.bom;
    file.version = kept.version === null ? NO_FILE : kept.version;
    if (kept.eol) model.setEOL(eolSequence(kept.eol));
    file.savedVersionId = -1;
    file.updateDirty();
    applyModelOptions(model, path);
    return file;
  }

  /** What a backup needs to have, besides the text, to bring the file back with `restore`. */
  get kept(): KeptState {
    return { version: this.version ?? null, encoding: this.encoding.peek(), bom: this.bom, eol: this.model.getEOL() };
  }

  /**
   * Gives it the text of a backup, as a change that can be undone. If the
   * file on the disk is not the one any more that the text was made from,
   * saving says so.
   */
  restore(text: string, kept: KeptState): void {
    const { model } = this;
    model.pushStackElement();
    if (kept.eol && kept.eol !== model.getEOL()) model.pushEOL(eolSequence(kept.eol));
    if (model.getValue() !== text) model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
    model.pushStackElement();
    if (kept.encoding && (kept.encoding !== this.encoding.peek() || !!kept.bom !== this.bom)) {
      this.encoding.value = kept.encoding;
      this.bom = !!kept.bom;
      this.savedVersionId = -1;
    }
    this.updateDirty();
    if (!this.store || !this.dirty.peek() || kept.version === undefined) return;
    if (this.isNew && kept.version) {
      // It was there, and was deleted since.
      this.isNew = false;
      this.orphaned.value = true;
    }
    this.version = kept.version ?? NO_FILE;
  }

  /** There are other languages now. A language that the user chose stays. */
  guessAgain(): void {
    if (this.isUntitled || this.model.getLanguageId() !== this.guess) return;
    monaco.editor.setModelLanguage(this.model, languageFor(this.path ?? this.resource.path, this.model.getLineContent(1).slice(0, 200)) ?? "plaintext");
    this.guess = this.model.getLanguageId();
  }

  private setDefaultEOL(): void {
    const eol = settings().get<string>("files.eol", { resource: this.path, language: this.model.getLanguageId() });
    const crlf = eol === "\r\n" || (eol !== "\n" && isWindows());
    this.model.setEOL(eolSequence(crlf ? "\r\n" : "\n"));
    // Nobody has changed anything yet.
    this.savedVersionId = this.model.getAlternativeVersionId();
    this.updateDirty();
  }

  private updateDirty(): void {
    const dirty = this.isUntitled
      ? this.model.getValueLength() > 0 || this.model.getAlternativeVersionId() !== this.savedVersionId
      : this.model.getAlternativeVersionId() !== this.savedVersionId;
    if (dirty !== this.dirty.value) this.dirty.value = dirty;
  }

  private markSaved(): void {
    this.savedVersionId = this.model.getAlternativeVersionId();
    this.updateDirty();
  }

  /**
   * Saves to disk. `overwrite` skips the check for a newer version on disk;
   * a `reason` other than "explicit" keeps whitespace on cursor lines.
   * `always`: also without changes. Then it is formatted and the like, and
   * who waits for saves hears of it, but it is written only if that changed it.
   */
  async save(options: { reason?: SaveReason; overwrite?: boolean; skipParticipants?: boolean; cursorLines?: number[]; always?: boolean } = {}): Promise<void> {
    if (!this.store) throw new Error(t("An untitled file must be saved under a name."));
    // One save at a time; a second waits and then saves what is new.
    while (this.saving) await this.saving.catch(() => undefined);
    if (!this.isBehind && !options.overwrite && (!options.always || this.readonly.value)) return;
    const reason = options.reason ?? "explicit";
    this.saving = this.doSave(this.store, reason, options);
    try {
      await this.saving;
    } finally {
      this.saving = undefined;
    }
  }

  /** The disk does not have what is here. */
  private get isBehind(): boolean {
    return this.dirty.value || this.orphaned.value || this.isNew;
  }

  private async doSave(
    store: Store,
    reason: SaveReason,
    options: { overwrite?: boolean; skipParticipants?: boolean; cursorLines?: number[] },
  ): Promise<void> {
    // Meanwhile the text may be formatted and the like.
    const safe = this.dirty.peek() ? TextFile.keepSafe(this) : undefined;
    if (!options.skipParticipants) await runSaveParticipants(this.model, this.path, reason, options.cursorLines ?? []);
    if (!this.isBehind && !options.overwrite) return this.saveEmitter.fire(reason);
    const versionId = this.model.getAlternativeVersionId();
    const bytes = await encode(this.model.getValue(), this.encoding.value, this.bom);
    await (safe ?? TextFile.keepSafe(this));
    try {
      const create = this.orphaned.value || this.isNew;
      this.version = await store.write(bytes, { expect: options.overwrite || create ? undefined : this.version, create });
    } catch (err) {
      if (isPlatformError(err, "ECONFLICT")) throw new SaveConflictError(this);
      throw err;
    }
    this.orphaned.value = false;
    this.isNew = false;
    // Edits made while writing stay unsaved.
    this.savedVersionId = versionId;
    this.updateDirty();
    this.saveEmitter.fire(reason);
  }

  /** Reads the file again, keeping undo history. Discards unsaved changes. */
  async revert(): Promise<void> {
    if (!this.store) {
      this.model.setValue("");
      this.markSaved();
      return;
    }
    try {
      await this.reload();
    } catch (err) {
      if (!isPlatformError(err, "ENOENT")) throw err;
      this.orphaned.value = true;
      this.markSaved();
    }
  }

  /** Re-reads the file with another encoding (the encoding picker's "Reopen"). */
  async reopenWithEncoding(encoding: string): Promise<void> {
    this.encoding.value = encoding;
    await this.reload(encoding);
  }

  /** Saves in another encoding from now on (the picker's "Save with"). */
  setEncodingForSave(encoding: string): void {
    if (encoding === this.encoding.value) return;
    this.encoding.value = encoding;
    this.bom = encoding === "utf16le" || encoding === "utf16be";
    // The bytes on disk no longer match: saving will write them.
    this.savedVersionId = -1;
    this.updateDirty();
  }

  private async reload(encoding?: string): Promise<void> {
    if (!this.store) return;
    const { bytes, version, readonly } = await this.store.read();
    const decoded = decode(bytes, encoding ?? this.encoding.value);
    this.encoding.value = decoded.encoding;
    this.bom = encodingFromBOM(bytes) !== undefined;
    this.version = version;
    this.orphaned.value = false;
    this.readonly.value = readonly;
    this.replaceText(decoded.text);
    this.markSaved();
  }

  private replaceText(text: string): void {
    const eol = this.model.getEOL();
    const newLines = text.split(/\r\n|\r|\n/);
    const edit = minimalLineEdit(this.model.getLinesContent(), newLines, eol);
    if (!edit) return;
    this.model.pushStackElement();
    this.model.pushEditOperations([], [{ range: edit.range, text: edit.text, forceMoveMarkers: true }], () => null);
    this.model.pushStackElement();
  }

  /**
   * The file changed on disk. A clean file reloads; a dirty one keeps its
   * text (saving will report the conflict); a deleted one is marked.
   */
  async diskChanged(kind: "added" | "changed" | "deleted"): Promise<void> {
    if (!this.store) return;
    if (kind === "deleted") {
      this.orphaned.value = true;
      return;
    }
    let info: Version;
    try {
      info = await this.store.stat();
    } catch {
      this.orphaned.value = true;
      return;
    }
    this.orphaned.value = false;
    if (this.version && info.mtime === this.version.mtime && info.size === this.version.size) return;
    if (this.saving) return;
    if (!this.dirty.value) {
      await this.reload().catch((err) => console.error(err));
    }
  }

  /** The text on disk, for comparing against unsaved changes. */
  async diskText(): Promise<string> {
    if (!this.store) return "";
    return decode((await this.store.read()).bytes, this.encoding.value).text;
  }

  dispose(): void {
    this.disposeEmitter.fire();
    this.model.dispose();
  }
}
