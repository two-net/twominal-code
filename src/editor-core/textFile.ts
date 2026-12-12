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
import { basename } from "../base/paths";
import { isWindows } from "../base/os";
import { isPlatformError, readFile, stat, writeFile } from "../platform/ipc";
import { decode, encode, encodingFromBOM, sniff } from "./encoding";
import { languageFor } from "./languages";
import { applyModelOptions, monaco } from "./monaco";
import { runSaveParticipants, type SaveReason } from "./saveFlow";
import { settings } from "./settings";
import { minimalLineEdit } from "./textEdits";

export class SaveConflictError extends Error {
  constructor(readonly file: TextFile) {
    super(`The content of ${file.name.value} on disk is newer than the version being saved.`);
  }
}

export class BinaryFileError extends Error {
  constructor(readonly path: string) {
    super(`${basename(path)} is binary or uses an unsupported text encoding.`);
  }
}

interface Version {
  mtime: number;
  size: number;
}

const UNTITLED_SCHEME = "untitled";

export class TextFile {
  readonly model: monaco.editor.ITextModel;
  /** The file's path; for an untitled file, undefined until it is saved. */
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

  private constructor(model: monaco.editor.ITextModel, path: string | undefined, name: string) {
    this.model = model;
    this.path = path;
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
    return this.path === undefined;
  }

  /** Reads a file. Throws `BinaryFileError` for binary files unless `forceText`. */
  static async load(path: string, options: { encoding?: string; forceText?: boolean } = {}): Promise<TextFile> {
    const [bytes, info] = await Promise.all([readFile(path), stat(path)]);
    if (!options.forceText && !encodingFromBOM(bytes) && sniff(bytes).binary) throw new BinaryFileError(path);
    const preferred = options.encoding ?? settings().get<string>("files.encoding", { resource: path }) ?? "utf8";
    const decoded = decode(bytes, preferred);
    const firstLine = decoded.text.slice(0, 200).split(/\r?\n/, 1)[0];
    const uri = monaco.Uri.file(path);
    const model = monaco.editor.createModel(decoded.text, languageFor(path, firstLine), uri);
    const file = new TextFile(model, path, basename(path));
    file.guess = model.getLanguageId();
    file.encoding.value = decoded.encoding;
    file.bom = encodingFromBOM(bytes) !== undefined;
    file.version = { mtime: info.mtime, size: info.size };
    file.readonly.value = info.readonly;
    if (!/\r?\n/.test(decoded.text)) file.setDefaultEOL();
    applyModelOptions(model, path);
    return file;
  }

  /** A file that does not exist yet (`twc new.txt`): empty until saved. */
  static missing(path: string): TextFile {
    const model = monaco.editor.createModel("", languageFor(path), monaco.Uri.file(path));
    const file = new TextFile(model, path, basename(path));
    file.guess = model.getLanguageId();
    file.encoding.value = settings().get<string>("files.encoding", { resource: path }) ?? "utf8";
    file.isNew = true;
    file.setDefaultEOL();
    applyModelOptions(model, path);
    return file;
  }

  /** A new untitled file, e.g. "Untitled-1". */
  static untitled(name: string, text = "", language?: string): TextFile {
    const uri = monaco.Uri.from({ scheme: UNTITLED_SCHEME, path: name });
    const model = monaco.editor.createModel(text, language ?? "plaintext", uri);
    const file = new TextFile(model, undefined, name);
    const encoding = settings().get<string>("files.encoding") ?? "utf8";
    file.encoding.value = encoding;
    file.setDefaultEOL();
    applyModelOptions(model, undefined);
    // An untitled file with text is unsaved work.
    file.updateDirty();
    return file;
  }

  /** There are other languages now. A language that the user chose stays. */
  guessAgain(): void {
    if (this.path === undefined || this.model.getLanguageId() !== this.guess) return;
    monaco.editor.setModelLanguage(this.model, languageFor(this.path, this.model.getLineContent(1).slice(0, 200)) ?? "plaintext");
    this.guess = this.model.getLanguageId();
  }

  private setDefaultEOL(): void {
    const eol = settings().get<string>("files.eol", { resource: this.path, language: this.model.getLanguageId() });
    const crlf = eol === "\r\n" || (eol !== "\n" && isWindows());
    this.model.setEOL(crlf ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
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
   * `reason` "auto" keeps whitespace on cursor lines.
   */
  async save(options: { reason?: SaveReason; overwrite?: boolean; skipParticipants?: boolean; cursorLines?: number[] } = {}): Promise<void> {
    if (!this.path) throw new Error("An untitled file must be saved under a name.");
    // One save at a time; a second waits and then saves what is new.
    while (this.saving) await this.saving.catch(() => undefined);
    if (!this.dirty.value && !this.orphaned.value && !this.isNew && !options.overwrite) return;
    const reason = options.reason ?? "explicit";
    this.saving = this.doSave(this.path, reason, options);
    try {
      await this.saving;
    } finally {
      this.saving = undefined;
    }
  }

  private async doSave(
    path: string,
    reason: SaveReason,
    options: { overwrite?: boolean; skipParticipants?: boolean; cursorLines?: number[] },
  ): Promise<void> {
    if (!options.skipParticipants) await runSaveParticipants(this.model, path, reason, options.cursorLines ?? []);
    const versionId = this.model.getAlternativeVersionId();
    const bytes = await encode(this.model.getValue(), this.encoding.value, this.bom);
    let info;
    try {
      info = await writeFile(path, bytes, {
        expect: options.overwrite || this.orphaned.value || this.isNew ? undefined : this.version,
        mkdirp: this.orphaned.value || this.isNew,
      });
    } catch (err) {
      if (isPlatformError(err, "ECONFLICT")) throw new SaveConflictError(this);
      throw err;
    }
    this.version = { mtime: info.mtime, size: info.size };
    this.orphaned.value = false;
    this.isNew = false;
    // Edits made while writing stay unsaved.
    this.savedVersionId = versionId;
    this.updateDirty();
    this.saveEmitter.fire(reason);
  }

  /** Reads the file again, keeping undo history. Discards unsaved changes. */
  async revert(): Promise<void> {
    if (!this.path) {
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
    if (!this.path) return;
    const [bytes, info] = await Promise.all([readFile(this.path), stat(this.path)]);
    const decoded = decode(bytes, encoding ?? this.encoding.value);
    this.encoding.value = decoded.encoding;
    this.bom = encodingFromBOM(bytes) !== undefined;
    this.version = { mtime: info.mtime, size: info.size };
    this.orphaned.value = false;
    this.readonly.value = info.readonly;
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
    if (!this.path) return;
    if (kind === "deleted") {
      this.orphaned.value = true;
      return;
    }
    let info;
    try {
      info = await stat(this.path);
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
    if (!this.path) return "";
    return decode(await readFile(this.path), this.encoding.value).text;
  }

  dispose(): void {
    this.disposeEmitter.fire();
    this.model.dispose();
  }
}
