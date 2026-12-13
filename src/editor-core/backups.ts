// Hot exit (SRS WB-16, REL-1): every unsaved editor is backed up about a
// second after each change, so its text survives a quit, a crash or a power
// cut. A backup goes when the file is saved, reverted or closed without
// saving; the next start of the workspace brings the rest back as unsaved
// editors.

import { effect } from "@preact/signals";
import { backupDelete, backupHead, backupList, backupWrite, errorMessage } from "../platform/ipc";
import { textBytes } from "./textBytes";
import type { TextFile } from "./textFile";
import { textFiles } from "./textFiles";

const BACKUP_DELAY = 1000;

export interface BackupMeta {
  /** The file's path; none for an untitled file. */
  path?: string;
  /** An untitled file's name, e.g. "Untitled-1". */
  untitled?: string;
  language?: string;
  /** What another editor than a text editor needs to have its document back. */
  document?: unknown;
}

const keyOf = (file: TextFile) => file.resource.toString();

class Backups {
  private readonly tracked = new Map<TextFile, { key: string; dispose: () => void }>();
  private readonly timers = new Map<TextFile, ReturnType<typeof setTimeout>>();
  /** Keys with a backup on disk. */
  private readonly onDisk = new Set<string>();
  /** The last one of each key, as they are made one after the other. */
  private readonly writes = new Map<string, Promise<void>>();
  private log: (message: string) => void = console.error;
  /** What `restore` found of documents that are no text, by their keys. Their editors take them from here. */
  readonly others = new Map<string, { document: unknown; content: string }>();

  start(log: (message: string) => void): void {
    this.log = log;
    effect(() => {
      const files = new Set(textFiles.files.value);
      for (const file of files) if (!this.tracked.has(file)) this.track(file);
      for (const [file, entry] of [...this.tracked]) {
        if (files.has(file)) continue;
        // Closed: saved, or its changes were dropped.
        entry.dispose();
        this.tracked.delete(file);
        this.cancel(file);
        this.delete(entry.key);
      }
    });
  }

  private track(file: TextFile): void {
    const key = keyOf(file);
    const content = file.model.onDidChangeContent(() => this.schedule(file));
    const dirty = effect(() => {
      if (file.dirty.value) this.schedule(file);
      else {
        this.cancel(file);
        this.delete(key);
      }
    });
    this.tracked.set(file, {
      key,
      dispose: () => {
        content.dispose();
        dirty();
      },
    });
  }

  private schedule(file: TextFile): void {
    if (!file.dirty.peek()) return;
    clearTimeout(this.timers.get(file));
    this.timers.set(
      file,
      setTimeout(() => {
        this.timers.delete(file);
        this.write(file);
      }, BACKUP_DELAY),
    );
  }

  private cancel(file: TextFile): void {
    clearTimeout(this.timers.get(file));
    this.timers.delete(file);
  }

  private write(file: TextFile): Promise<void> {
    const wanted = () => file.dirty.peek() && this.tracked.has(file);
    if (!wanted()) return Promise.resolve();
    const key = keyOf(file);
    const meta: BackupMeta = {
      path: file.path,
      untitled: file.isUntitled ? file.resource.path : undefined,
      language: file.model.getLanguageId(),
    };
    // The text as it is now, also if the last one is still being written.
    const backup = textBytes(file.model, backupHead(key, meta));
    const write = Promise.all([backup, this.writes.get(key)])
      .then(async ([bytes]) => {
        if (!wanted()) return;
        await backupWrite(bytes);
        this.onDisk.add(key);
        // It was saved or closed in the meantime.
        if (!wanted()) this.delete(key);
      })
      .catch((err) => this.log(`Cannot back up ${key}: ${errorMessage(err)}`))
      .finally(() => this.writes.get(key) === write && this.writes.delete(key));
    this.writes.set(key, write);
    return write;
  }

  private delete(key: string): void {
    if (!this.onDisk.delete(key)) return;
    void backupDelete(key).catch((err) => this.log(`Cannot delete the backup of ${key}: ${errorMessage(err)}`));
  }

  /** Writes every pending backup now (before the window closes or the app quits). */
  async flush(): Promise<void> {
    const pending = [...this.timers.keys()];
    for (const file of pending) this.cancel(file);
    for (const file of pending) void this.write(file);
    await Promise.all(this.writes.values());
  }

  /** Drops the backups of files whose changes the user chose not to save. */
  async discard(files: readonly TextFile[]): Promise<void> {
    for (const file of files) {
      this.cancel(file);
      const key = keyOf(file);
      // One that is being written would come back.
      await this.writes.get(key);
      this.onDisk.add(key);
      this.delete(key);
    }
  }

  /**
   * Brings back this workspace's unsaved editors: a file gets its backed-up
   * text as an undoable change, an untitled file is made again. Returns them
   * by key, for the editor layout to place.
   */
  async restore(): Promise<Map<string, TextFile>> {
    const restored = new Map<string, TextFile>();
    let backups: Awaited<ReturnType<typeof backupList<BackupMeta>>> = [];
    try {
      backups = await backupList<BackupMeta>();
    } catch (err) {
      this.log(`Cannot read the backups: ${errorMessage(err)}`);
    }
    for (const backup of backups) {
      try {
        let file: TextFile;
        if (backup.meta.document !== undefined) {
          this.others.set(backup.key, { document: backup.meta.document, content: backup.content });
          continue;
        }
        if (backup.meta.untitled) {
          file = textFiles.restoreUntitled(backup.meta.untitled, backup.content, backup.meta.language);
        } else if (backup.meta.path) {
          file = await textFiles.open(backup.meta.path, { allowMissing: true });
          if (file.model.getValue() !== backup.content) {
            const model = file.model;
            model.pushStackElement();
            model.pushEditOperations([], [{ range: model.getFullModelRange(), text: backup.content }], () => null);
            model.pushStackElement();
          }
        } else continue;
        this.onDisk.add(backup.key);
        restored.set(backup.key, file);
      } catch (err) {
        this.log(`Cannot restore the backup of ${backup.key}: ${errorMessage(err)}`);
      }
    }
    return restored;
  }
}

export const backups = new Backups();
