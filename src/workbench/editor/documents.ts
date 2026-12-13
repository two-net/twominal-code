// All that can have unsaved changes. Text files are one kind; the others are
// documents that only the extension with their editor understands (SRS
// EXT-9). Those are saved, saved automatically and kept safe like texts: a
// second after a change there is a backup, so that nothing is lost when the
// app quits or crashes (SRS WB-16).

import { computed, effect, signal, untracked, type ReadonlySignal } from "@preact/signals";
import { toDisposable, type Disposable, type Event } from "../../base/event";
import { backups } from "../../editor-core/backups";
import type { monaco } from "../../editor-core/monaco";
import type { SaveReason } from "../../editor-core/saveFlow";
import { settings } from "../../editor-core/settings";
import { TextFile } from "../../editor-core/textFile";
import { textFiles } from "../../editor-core/textFiles";
import { backupDelete, backupHead, backupWrite, errorMessage } from "../../platform/ipc";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";

/** What is kept to have a document with its changes again. */
export interface DocumentBackup {
  /** For who has the document. */
  id: string;
  /** Its editor, as `editors.openSaved` takes it. */
  editor: { type: string; data: unknown };
  /** The document itself, if its owner has it nowhere else. */
  content?: string;
}

/** The file is another one than the document was read from. */
export class NewerOnDiskError extends Error {
  constructor(name: string) {
    super(`The content of ${name} on disk is newer than the version being saved. Overwrite it with your changes, or revert to what it has now.`);
  }
}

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
  /** Keeps the changes safe. Gives what brings them back, if that can be done. */
  backup(): Promise<DocumentBackup>;
  /** The last backup is on the disk by its name, so the ones before can go. */
  hasBackup(): void;
}

export type Unsaved = TextFile | OtherDocument;
export const isText = (one: Unsaved): one is TextFile => one instanceof TextFile;

const BACKUP_DELAY = 1000;

class OtherDocuments {
  readonly all = signal<readonly OtherDocument[]>([]);
  readonly dirty = computed(() => this.all.value.filter((one) => one.dirty.value));
  private readonly saveTimers = new Map<OtherDocument, ReturnType<typeof setTimeout>>();
  private readonly backupTimers = new Map<OtherDocument, ReturnType<typeof setTimeout>>();
  /** The last one of each document, as they are made one after the other. */
  private readonly writes = new Map<OtherDocument, Promise<void>>();
  /** Those that have a backup. */
  private readonly kept = new Set<string>();
  /** Those whose automatic save failed, which is said once. */
  private readonly failed = new Set<OtherDocument>();

  /** From now on it is looked after, until the result is disposed: no editor shows it any more. */
  add(document: OtherDocument): Disposable {
    this.all.value = [...this.all.peek(), document];
    const changes = document.onDidChange(() => this.changed(document));
    const saved = effect(() => {
      if (!document.dirty.value) untracked(() => this.forget(document));
    });
    return toDisposable(() => {
      changes.dispose();
      saved();
      this.all.value = this.all.peek().filter((one) => one !== document);
      this.forget(document);
    });
  }

  private changed(document: OtherDocument): void {
    if (!document.dirty.peek()) return;
    const restart = (timers: Map<OtherDocument, ReturnType<typeof setTimeout>>, delay: number, run: () => unknown) => {
      clearTimeout(timers.get(document));
      timers.set(
        document,
        setTimeout(() => {
          timers.delete(document);
          run();
        }, delay),
      );
    };
    restart(this.backupTimers, BACKUP_DELAY, () => this.keep(document));
    if (!document.isUntitled && this.autoSaves(document, "afterDelay")) restart(this.saveTimers, settings().get<number>("files.autoSaveDelay", { resource: document.path }) ?? 1000, () => this.autoSave(document, "delay"));
  }

  /** It has no changes any more, or nobody wants them. */
  private forget(document: OtherDocument): void {
    for (const timers of [this.saveTimers, this.backupTimers]) {
      clearTimeout(timers.get(document));
      timers.delete(document);
    }
    this.failed.delete(document);
    if (this.kept.delete(document.key)) void backupDelete(document.key).catch((error) => mainLog.error(`Cannot delete the backup of ${document.key}: ${errorMessage(error)}`));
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
      if (this.failed.has(document)) return;
      this.failed.add(document);
      notifications.error(`Failed to save '${document.name.peek()}': ${errorMessage(error)}`);
    }
  }
  autoSaveOn(event: "focusChange" | "windowChange"): void {
    const modes = event === "windowChange" ? ["onWindowChange", "onFocusChange"] : ["onFocusChange"];
    for (const document of this.dirty.peek()) if (!document.isUntitled && this.autoSaves(document, ...modes)) void this.autoSave(document, "focus");
  }

  // ---- Backups ----

  private keep(document: OtherDocument): Promise<void> {
    const write = (this.writes.get(document) ?? Promise.resolve()).then(async () => {
      const wanted = () => document.dirty.peek() && this.all.peek().includes(document);
      if (!wanted()) return;
      try {
        const { content = "", ...meta } = await document.backup();
        if (!wanted()) return;
        await backupWrite(new TextEncoder().encode(backupHead(document.key, { document: meta }) + content));
        this.kept.add(document.key);
        document.hasBackup();
        // It was saved in the meantime.
        if (!wanted()) this.forget(document);
      } catch (error) {
        mainLog.error(`Cannot back up ${document.key}: ${errorMessage(error)}`);
      }
    });
    this.writes.set(document, write);
    void write.then(() => this.writes.get(document) === write && this.writes.delete(document));
    return write;
  }

  hasBackup(key: string): boolean {
    return backups.others.has(key);
  }
  /** What an earlier run kept of a document. It stays until the document is saved. */
  takeBackup(key: string): DocumentBackup | undefined {
    const backup = backups.others.get(key);
    if (!backup) return undefined;
    backups.others.delete(key);
    this.kept.add(key);
    return { ...(backup.document as DocumentBackup), content: backup.content };
  }
  /** Those that nobody took yet. */
  get left(): DocumentBackup[] {
    return [...backups.others.values()].map(({ document }) => document as DocumentBackup);
  }

  /** Makes every backup that is due. */
  async flush(): Promise<void> {
    const due = [...this.backupTimers.keys()];
    for (const document of due) {
      clearTimeout(this.backupTimers.get(document));
      this.backupTimers.delete(document);
      void this.keep(document);
    }
    await Promise.all(this.writes.values());
  }

  /** The user does not want to save these. */
  discard(documents: readonly OtherDocument[]): void {
    for (const document of documents) this.forget(document);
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
  otherDocuments.discard(otherDocuments.dirty.peek());
  await backups.discard(textFiles.dirtyFiles.peek());
}
