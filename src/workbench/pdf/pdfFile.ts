// An open PDF with its file (SRS WB-17): reading it, filling in its form,
// and saving that with a check that nobody else has changed the file. PDF.js
// has the values of the fields; here is what to do with them.

import { computed, signal } from "@preact/signals";
import { Emitter } from "../../base/event";
import { t } from "../../base/l10n";
import { basename, isEqualOrParent } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { resources, type Version } from "../../editor-core/resources";
import type { SaveReason } from "../../editor-core/saveFlow";
import { textFiles } from "../../editor-core/textFiles";
import { errorMessage, isPlatformError } from "../../platform/ipc";
import { NewerOnDiskError, NotNowError, otherDocuments, type DocumentBackup, type OtherDocument } from "../editor/documents";
import { mainLog } from "../output/output";
import { ask } from "../ui/ask";
import { FormHistory, type FieldValue } from "./formHistory";
import type { AskPassword, OpenedPdf, PdfDocument } from "./pdfEngine";

/** PDF.js comes with the first PDF. */
const engine = () => import("./pdfEngine");

/** An editor of this kind brings a PDF back. */
export const PDF_EDITOR = "pdfEditor";

/** The PDF as it was read once. It stays as long as somebody shows it. */
export class PdfReading {
  private holders = 1;

  constructor(
    private readonly opened: OpenedPdf,
    readonly version: Version,
    /** Nobody may write the file. */
    readonly readonly: boolean,
    /** What is in it. */
    readonly has: { form: boolean; calculations: boolean; signature: boolean },
    /** Its author lets others fill in the form. */
    readonly mayFill: boolean,
  ) {}

  get document(): PdfDocument {
    return this.opened.document;
  }
  get canFill(): boolean {
    return this.has.form && this.mayFill && !this.readonly;
  }
  hold(): this {
    this.holders++;
    return this;
  }
  release(): void {
    if (!--this.holders) void this.opened.close().catch((error: unknown) => mainLog.warn(`Cannot close a PDF: ${errorMessage(error)}`));
  }
}

/** What is kept of a form that is not saved: only what was filled in. */
interface Kept {
  /** The file that it was filled in in. */
  version: Version;
  values: [id: string, value: FieldValue][];
}

const sameVersion = (a: Version, b: Version) => a.mtime === b.mtime && a.size === b.size;

/** Reads a file. `known`: a password that worked before. */
async function read(resource: monaco.Uri, askPassword: AskPassword): Promise<PdfReading> {
  const [{ openPdf, mayFill }, { bytes, version, readonly }] = await Promise.all([engine(), resources.store(resource).then((store) => store.read())]);
  const opened = await openPdf(bytes, askPassword);
  try {
    const { document } = opened;
    const [fields, order, signatures, permissions] = await Promise.all([document.getFieldObjects(), document.getCalculationOrderIds(), document.getSignatures(), document.getPermissions()]);
    return new PdfReading(opened, version, readonly, { form: !!fields, calculations: !!order?.length, signature: !!signatures?.length }, mayFill(permissions));
  } catch (error) {
    await opened.close().catch(() => undefined);
    throw error;
  }
}

export class PdfFile implements OtherDocument {
  static readonly keyOf = (resource: monaco.Uri): string => `pdf:${resource.toString()}`;

  readonly key: string;
  readonly name;
  readonly path: string | undefined;
  readonly isUntitled = false;
  /** The file was deleted while it was open. */
  readonly orphaned = signal(false);
  /** Another one when the file was read again. */
  readonly reading;
  private readonly history = signal(new FormHistory());
  readonly dirty = computed(() => this.history.value.dirty.value);
  readonly canUndo = computed(() => this.history.value.canUndo.value);
  readonly canRedo = computed(() => this.history.value.canRedo.value);
  private readonly changeEmitter = new Emitter<void>();
  readonly onDidChange = this.changeEmitter.event;
  /** The version of the file that the changes were made to. */
  private version: Version;
  /** What was filled in comes from a backup, so it is no step of the history. */
  private restored = false;
  private saving: Promise<void> | undefined;
  /** How often it was read again. Only the last time counts. */
  private turns = 0;
  /** The user knows that the signature may not be valid any more. */
  private signatureMayGo = false;
  private disposed = false;

  private constructor(
    readonly resource: monaco.Uri,
    reading: PdfReading,
    /** The one that opened it. */
    readonly password: () => string | undefined,
  ) {
    this.key = PdfFile.keyOf(resource);
    this.name = signal(basename(resource.path));
    this.path = resource.scheme === "file" ? resource.fsPath : undefined;
    this.reading = signal(reading);
    this.version = reading.version;
  }

  /** `backup`: gives what an earlier run kept, once the file is open. */
  static async load(resource: monaco.Uri, askPassword: AskPassword, backup: () => string | undefined = () => undefined): Promise<PdfFile> {
    let password: string | undefined;
    const reading = await read(resource, async (again) => (password = await askPassword(again)));
    const file = new PdfFile(resource, reading, () => password);
    const content = backup();
    if (content !== undefined) file.fillFrom(JSON.parse(content) as Kept);
    return file;
  }

  // ---- Filling in ----

  private values(): Map<string, FieldValue> {
    const values = new Map<string, FieldValue>();
    for (const [id, stored] of (this.reading.peek().document.annotationStorage.serializable.map ?? []) as Iterable<[string, { value?: FieldValue }]>) {
      if (stored.value !== undefined) values.set(id, Array.isArray(stored.value) ? [...stored.value] : stored.value);
    }
    return values;
  }
  /** PDF.js has noted values that nobody filled in, as it does when it draws a form. */
  settle(): void {
    this.history.peek().settle(this.values());
  }
  /** The user has filled in something. `typing`: in this field. */
  filledIn(typing?: string): void {
    if (this.history.peek().record(this.values(), typing)) this.changeEmitter.fire();
  }
  /** The user has left the field. */
  leftField(): void {
    this.history.peek().close();
  }
  /** Gives the fields that have changed with it. */
  undo(): string[] {
    return this.take(this.history.peek().undo());
  }
  redo(): string[] {
    return this.take(this.history.peek().redo());
  }
  private take(values: ReadonlyMap<string, FieldValue | undefined> | undefined): string[] {
    if (!values) return [];
    const { annotationStorage } = this.reading.peek().document;
    for (const [id, value] of values) {
      if (value === undefined) annotationStorage.remove(id);
      else annotationStorage.setValue(id, { value });
    }
    this.changeEmitter.fire();
    return [...values.keys()];
  }
  private fillFrom({ version, values }: Kept): void {
    this.version = version;
    this.restored = true;
    this.take(new Map(values));
    this.settle();
    this.history.peek().markUnsaved();
  }

  /** It is as it was read: nothing is filled in, or all of it was undone. */
  private get isAsRead(): boolean {
    return !this.restored && !this.history.peek().canUndo.peek();
  }
  private bytes(): Promise<Uint8Array> {
    const { document } = this.reading.peek();
    // Always from what was read, so that saving often does not make the file longer.
    return this.isAsRead ? document.getData() : document.saveDocument();
  }

  // ---- Saving ----

  /** One at a time. A later one has what came in the meantime. */
  save(options: { reason?: SaveReason; overwrite?: boolean } = {}): Promise<void> {
    const saving = (this.saving ?? Promise.resolve()).catch(() => undefined).then(() => this.write(options));
    this.saving = saving;
    const done = () => {
      if (this.saving === saving) this.saving = undefined;
    };
    saving.then(done, done);
    return saving;
  }

  private async write({ reason = "explicit", overwrite }: { reason?: SaveReason; overwrite?: boolean }): Promise<void> {
    if (this.reading.peek().has.signature && !this.signatureMayGo) {
      // Nobody asked for an automatic save, so it does not ask either.
      if (reason !== "explicit") throw new NotNowError();
      const answer = await ask(t("{0} is signed. If you save what you have filled in, the signature may not be valid any more.", this.name.peek()), "warning", [t("Save"), t("Cancel")]);
      if (answer !== 0) throw new NotNowError();
      this.signatureMayGo = true;
    }
    const history = this.history.peek();
    const { state } = history;
    const bytes = await this.bytes();
    // Writing can end in the middle.
    await otherDocuments.ensure(this);
    try {
      const create = this.orphaned.peek();
      this.version = await (await resources.store(this.resource)).write(bytes, { expect: overwrite || create ? undefined : this.version, create });
    } catch (error) {
      if (isPlatformError(error, "ECONFLICT")) throw new NewerOnDiskError(this.name.peek());
      throw error;
    }
    this.orphaned.value = false;
    history.markSaved(state);
  }

  async saveAs(target: string): Promise<void> {
    await (await resources.store(monaco.Uri.file(target))).write(await this.bytes(), { create: true });
  }

  // ---- Reading again ----

  async revert(): Promise<void> {
    try {
      this.show(await this.readAgain());
      this.orphaned.value = false;
    } catch (error) {
      if (!isPlatformError(error, "ENOENT")) throw error;
      // What was read is still here, without what was filled in.
      this.orphaned.value = true;
      const { annotationStorage } = this.reading.peek().document;
      for (const id of this.values().keys()) annotationStorage.remove(id);
      this.startOver();
      this.changeEmitter.fire();
    }
  }

  private readAgain(): Promise<PdfReading> {
    // Without asking: the user may be elsewhere.
    return read(this.resource, async (again) => (again ? undefined : this.password()));
  }
  private startOver(): void {
    this.history.value = new FormHistory();
    this.restored = false;
  }
  private show(reading: PdfReading): void {
    if (this.disposed) return reading.release();
    const before = this.reading.peek();
    this.version = reading.version;
    this.startOver();
    this.reading.value = reading;
    before.release();
    this.changeEmitter.fire();
  }

  /**
   * Another program may have written the file, or taken it away. With changes
   * of its own it stays, and saving tells of the conflict. So it does while
   * the file is not whole, as when a program is still writing it: the next
   * change brings the rest.
   */
  async diskChanged(): Promise<void> {
    if (this.saving) return;
    const turn = ++this.turns;
    const isOld = () => this.disposed || turn !== this.turns || !!this.saving || this.dirty.peek();
    const now = await resources.store(this.resource).then((store) => store.stat()).catch(() => undefined);
    if (turn !== this.turns) return;
    if (!now) return void (this.orphaned.value = true);
    this.orphaned.value = false;
    if (sameVersion(now, this.version) || isOld()) return;
    try {
      const reading = await this.readAgain();
      if (isOld()) reading.release();
      else this.show(reading);
    } catch (error) {
      mainLog.warn(`Cannot read ${this.name.peek()} again: ${errorMessage(error)}`);
    }
  }

  // ---- Keeping it safe ----

  async backup(): Promise<DocumentBackup> {
    const content: Kept = { version: this.version, values: [...this.values()] };
    return { id: "", editor: { type: PDF_EDITOR, data: { resource: this.resource.toString() } }, content: JSON.stringify(content) };
  }
  hasBackup(): void {}

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.reading.peek().release();
  }
}

/** Those that are open in this window. All tabs of a file have the same one. */
class PdfFiles {
  private readonly all = new Map<string, { file: PdfFile; holders: number; care: { dispose(): void } }>();
  private readonly loading = new Map<string, Promise<PdfFile>>();

  constructor() {
    textFiles.onDidChangeDisk((changes) => {
      for (const { file } of this.all.values()) if (file.path !== undefined && changes.some(({ path }) => isEqualOrParent(file.path!, path))) void file.diskChanged();
    });
  }

  /** Opens a PDF for whoever releases it later. What an earlier run kept of it comes with it. */
  async open(resource: monaco.Uri, askPassword: AskPassword): Promise<PdfFile> {
    const key = PdfFile.keyOf(resource);
    const known = this.all.get(key);
    if (known) return this.hold(known.file);
    let loading = this.loading.get(key);
    if (!loading) {
      loading = PdfFile.load(resource, askPassword, () => otherDocuments.takeBackup(key)?.content).then((file) => this.add(file));
      this.loading.set(key, loading);
      const done = () => this.loading.delete(key);
      loading.then(done, done);
    }
    return this.hold(await loading);
  }
  /** The file went to another place, with what is not saved. */
  async moved(from: PdfFile, to: monaco.Uri, askPassword: AskPassword): Promise<PdfFile> {
    const known = this.all.get(PdfFile.keyOf(to));
    if (known) return this.hold(known.file);
    const { content } = await from.backup();
    return this.hold(this.add(await PdfFile.load(to, async (again) => (again ? undefined : from.password()) ?? askPassword(again), () => content)));
  }

  private add(file: PdfFile): PdfFile {
    this.all.set(file.key, { file, holders: 0, care: otherDocuments.add(file) });
    return file;
  }
  hold(file: PdfFile): PdfFile {
    this.all.get(file.key)!.holders++;
    return file;
  }
  release(file: PdfFile): void {
    const held = this.all.get(file.key);
    if (held?.file !== file || --held.holders > 0) return;
    this.all.delete(file.key);
    held.care.dispose();
    file.dispose();
  }

  /** Files outside the project are not watched: they are looked at when the user comes back to the window. */
  look(): void {
    for (const { file } of this.all.values()) void file.diskChanged();
  }
}

export const pdfFiles = new PdfFiles();
