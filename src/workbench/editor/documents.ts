// All that can have unsaved changes. Text files are one kind; the others are
// documents that only the extension with their editor understands (SRS
// EXT-9). Those are saved, saved automatically and kept safe like texts: a
// second after a change there is a backup, so that nothing is lost when the
// app quits or crashes (SRS WB-16, REL-1).

import { computed, effect, signal, untracked, type ReadonlySignal } from "@preact/signals";
import { ChangeTimers } from "../../base/changeTimers";
import { toDisposable, type Disposable, type Event } from "../../base/event";
import { t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { BACKUP_DELAY, BACKUP_LIMIT, backups } from "../../editor-core/backups";
import { monaco } from "../../editor-core/monaco";
import type { SaveReason } from "../../editor-core/saveFlow";
import { settings } from "../../editor-core/settings";
import { TextFile } from "../../editor-core/textFile";
import { textFiles } from "../../editor-core/textFiles";
import { backupHead, errorMessage } from "../../platform/ipc";
import { notifications } from "../notifications/notifications";

/** What is kept to have a document with its changes again. */
export interface DocumentBackup {
  /** For who has the document. */
  id: string;
  /** Its editor, as `editors.openSaved` takes it. */
  editor: { type: string; data: { resource: string; [more: string]: unknown } };
  /** The document itself, if its owner has it nowhere else. */
  content?: string;
}

/** The file is another one than the document was read from. */
export class NewerOnDiskError extends Error {
  constructor(name: string) {
    super(t("The content of {0} on disk is newer than the version being saved. Overwrite it with your changes, or revert to what it has now.", name));
  }
}

/** Saving stops here without anything to tell: the user was asked and does not want it, or would have to be asked. */
export class NotNowError extends Error {}

/** A document that is no text. */
export interface OtherDocument {
  /** Its name among all of them, also after a restart. */
  readonly key: string;
  readonly resource: monaco.Uri;
  /** Where it is on the disk, if it is there. */
  readonly path: string | undefined;
  readonly name: ReadonlySignal<string>;
  readonly dirty: ReadonlySignal<boolean>;
  readonly isUntitled: boolean;
  /** With every change, also when there were some before. */
  readonly onDidChange: Event<void>;
  /** `overwrite`: also if the file is another one by now. */
  save(options?: { reason?: SaveReason; overwrite?: boolean }): Promise<void>;
  /** Writes it to another file. */
  saveAs(target: string): Promise<void>;
  /** Drops the changes. */
  revert(): Promise<void>;
  /** Keeps the changes safe. Gives what brings them back; nothing if they were lost in the meantime. */
  backup(): Promise<DocumentBackup | undefined>;
  /** The last backup is on the disk by its name, so the ones before can go. */
  hasBackup(): void;
}

export type Unsaved = TextFile | OtherDocument;
export const isText = (one: Unsaved): one is TextFile => one instanceof TextFile;

class OtherDocuments {
  readonly all = signal<readonly OtherDocument[]>([]);
  readonly dirty = computed(() => this.all.value.filter((one) => one.dirty.value));
  private readonly saveTimers = new Map<OtherDocument, ReturnType<typeof setTimeout>>();
  private readonly backupTimers = new ChangeTimers<OtherDocument>(BACKUP_DELAY, BACKUP_LIMIT, (document) => void this.keep(document));
  /** Those whose automatic save failed, which is said once. */
  private readonly failed = new Set<OtherDocument>();

  /** From now on it is looked after, until the result is disposed: no editor shows it any more. */
  add(document: OtherDocument): Disposable {
    this.all.value = [...this.all.peek(), document];
    const changes = document.onDidChange(() => this.changed(document));
    const saved = effect(() => {
      if (!document.dirty.value) untracked(() => void this.forget(document));
    });
    return toDisposable(() => {
      changes.dispose();
      saved();
      this.all.value = this.all.peek().filter((one) => one !== document);
      void this.forget(document);
    });
  }

  private changed(document: OtherDocument): void {
    if (!document.dirty.peek()) return;
    this.backupTimers.changed(document);
    if (document.isUntitled || !this.autoSaves(document, "afterDelay")) return;
    clearTimeout(this.saveTimers.get(document));
    this.saveTimers.set(
      document,
      setTimeout(
        () => {
          this.saveTimers.delete(document);
          void this.autoSave(document, "delay");
        },
        settings().get<number>("files.autoSaveDelay", { resource: document.path }) ?? 1000,
      ),
    );
  }

  /** It has no changes any more, or nobody wants them. */
  private forget(document: OtherDocument): Promise<void> {
    clearTimeout(this.saveTimers.get(document));
    this.saveTimers.delete(document);
    this.backupTimers.cancel(document);
    this.failed.delete(document);
    return backups.files.remove(document.key);
  }

  // ---- Auto save ----

  private autoSaves(document: OtherDocument, ...modes: string[]): boolean {
    return modes.includes(settings().get<string>("files.autoSave", { resource: document.path }) ?? "off");
  }
  private async autoSave(document: OtherDocument, reason: SaveReason): Promise<void> {
    if (!document.dirty.peek()) return;
    try {
      await document.save({ reason });
    } catch (error) {
      if (error instanceof NotNowError || this.failed.has(document)) return;
      this.failed.add(document);
      notifications.error(t("Failed to save '{0}': {1}", document.name.peek(), errorMessage(error)));
    }
  }
  autoSaveOn(event: "focusChange" | "windowChange"): void {
    const modes = event === "windowChange" ? ["onWindowChange", "onFocusChange"] : ["onFocusChange"];
    for (const document of this.dirty.peek()) if (!document.isUntitled && this.autoSaves(document, ...modes)) void this.autoSave(document, "focus");
  }

  // ---- Backups ----

  private async keep(document: OtherDocument): Promise<void> {
    const wanted = () => document.dirty.peek() && this.all.peek().includes(document);
    const result = await backups.files.write(document.key, async () => {
      if (!wanted()) return undefined;
      const backup = await document.backup();
      if (!backup || !wanted()) return undefined;
      const { content = "", ...meta } = backup;
      return new TextEncoder().encode(backupHead(document.key, { document: meta }) + content);
    });
    if (result === "written") document.hasBackup();
    else if (result === "failed" && wanted()) this.backupTimers.changed(document, BACKUP_LIMIT);
  }

  /** Has the document as it is now in a backup, before its file is written. Does not fail. */
  async ensure(document: OtherDocument): Promise<void> {
    if (this.backupTimers.cancel(document)) await this.keep(document);
    else await backups.files.done(document.key);
  }

  /** Who had it has lost it, and goes on with the last backup. Says whether changes are gone that are not in there. */
  lost(document: OtherDocument): boolean {
    return this.backupTimers.cancel(document) || backups.files.isBusy(document.key);
  }

  hasBackup(key: string): boolean {
    return backups.others.has(key);
  }
  /** What an earlier run kept of a document. It stays until the document is saved. */
  takeBackup(key: string): DocumentBackup | undefined {
    const backup = backups.others.get(key);
    if (!backup) return undefined;
    backups.others.delete(key);
    backups.files.found(key);
    return { ...(backup.document as DocumentBackup), content: backup.content };
  }
  /** Those that nobody took yet. */
  get left(): { key: string; name: string; editor: DocumentBackup["editor"] }[] {
    return [...backups.others].map(([key, { document }]) => {
      const { editor } = document as DocumentBackup;
      return { key, name: basename(monaco.Uri.parse(editor.data.resource).path), editor };
    });
  }
  /** The user does not want one of those. */
  async dropLeft(key: string): Promise<void> {
    if (!backups.others.delete(key)) return;
    backups.files.found(key);
    await backups.files.remove(key);
  }

  /** Makes every backup that is due. */
  async flush(): Promise<void> {
    this.backupTimers.flush();
    await backups.files.allDone();
  }

  /** The user does not want to save these. */
  async discard(documents: readonly OtherDocument[]): Promise<void> {
    await Promise.all(documents.map((document) => this.forget(document)));
  }
}

export const otherDocuments = new OtherDocuments();

/** All that the user would lose. */
export const unsaved = computed<readonly Unsaved[]>(() => [...textFiles.dirtyFiles.value, ...otherDocuments.dirty.value]);

/** The editor lost the focus, or the window did: saves if the setting says so. */
export function autoSaveOn(event: "focusChange" | "windowChange"): void {
  textFiles.autoSaveOn(event);
  otherDocuments.autoSaveOn(event);
}

/** The user does not want to save what has changes now, so its backups go. */
export async function discardUnsaved(): Promise<void> {
  await Promise.all([otherDocuments.discard(otherDocuments.dirty.peek()), backups.discard(textFiles.dirtyFiles.peek())]);
}
