// Hot exit (SRS WB-16, REL-1): every unsaved editor is backed up about a
// second after a change, and a few seconds after it at most while the user
// goes on typing. So its text survives a quit, a crash or a power cut. A
// backup goes when the file is saved, reverted or closed without saving; the
// next start of the workspace brings the rest back as unsaved editors.
//
// Saving writes a file in place, which can end in the middle. So the backup
// has the text before that begins, and goes only when all of it is on the disk.

import { effect } from "@preact/signals";
import { ChangeTimers } from "../base/changeTimers";
import { backupHead, backupList, errorMessage } from "../platform/ipc";
import { BackupFiles } from "./backupFiles";
import { monaco } from "./monaco";
import { textBytes } from "./textBytes";
import { TextFile, type KeptState } from "./textFile";
import { textFiles } from "./textFiles";

/** How long after the last change there is a backup, in milliseconds. */
export const BACKUP_DELAY = 1000;
/** The same after the first change that is in none. So this much can be lost. */
export const BACKUP_LIMIT = 5000;

export interface BackupMeta extends KeptState {
  /** The file's path; none for an untitled file, or one that an extension provides. */
  path?: string;
  /** An untitled file's name, e.g. "Untitled-1". */
  untitled?: string;
  language?: string;
  /** What another editor than a text editor needs to have its document back. */
  document?: unknown;
}

const keyOf = (file: TextFile) => file.resource.toString();

class Backups {
  readonly files = new BackupFiles();
  private readonly tracked = new Map<TextFile, () => void>();
  private readonly timers = new ChangeTimers<TextFile>(BACKUP_DELAY, BACKUP_LIMIT, (file) => void this.write(file));
  /** Which version of its text the backup of a file has. */
  private readonly versions = new Map<TextFile, number>();
  /** What `restore` found of documents that are no text, by their keys. Their editors take them from here. */
  readonly others = new Map<string, { document: unknown; content: string }>();

  /** `onFailing`: what is not saved is not safe either. It is called once, until that works again. */
  start({ log, onFailing }: { log: (message: string) => void; onFailing: (reason: string) => void }): void {
    this.files.log = log;
    this.files.onFailing = onFailing;
    TextFile.keepSafe = (file) => this.ensure(file);
    effect(() => {
      const files = new Set(textFiles.files.value);
      for (const file of files) if (!this.tracked.has(file)) this.track(file);
      for (const [file, dispose] of [...this.tracked]) {
        if (files.has(file)) continue;
        // Closed: saved, or its changes were dropped.
        dispose();
        this.tracked.delete(file);
        void this.forget(file);
      }
    });
  }

  private track(file: TextFile): void {
    const content = file.model.onDidChangeContent(() => file.dirty.peek() && this.timers.changed(file));
    const dirty = effect(() => {
      void file.encoding.value;
      if (file.dirty.value) this.timers.changed(file);
      else void this.forget(file);
    });
    const saved = file.onDidSave(() => {
      if (!file.dirty.peek()) return;
      // It was changed while it was written. The backup is one of the file as it was before.
      this.versions.delete(file);
      this.timers.changed(file);
    });
    this.tracked.set(file, () => {
      content.dispose();
      dirty();
      saved.dispose();
    });
  }

  private forget(file: TextFile): Promise<void> {
    this.timers.cancel(file);
    this.versions.delete(file);
    return this.files.remove(keyOf(file));
  }

  private wanted(file: TextFile): boolean {
    return file.dirty.peek() && this.tracked.has(file);
  }

  private async write(file: TextFile): Promise<void> {
    if (!this.wanted(file)) return;
    this.timers.cancel(file);
    const key = keyOf(file);
    const version = file.model.getVersionId();
    const meta: BackupMeta = {
      path: file.path,
      untitled: file.isUntitled ? file.resource.path : undefined,
      language: file.model.getLanguageId(),
      ...file.kept,
    };
    // The text as it is now, also if the last one is still being written.
    const backup = textBytes(file.model, backupHead(key, meta));
    backup.catch(() => undefined);
    const result = await this.files.write(key, async () => (this.wanted(file) ? backup : undefined));
    if (!this.wanted(file)) return;
    if (result === "written") this.versions.set(file, version);
    else if (result === "failed") this.timers.changed(file, BACKUP_LIMIT);
  }

  /** Has the text as it is now in a backup. It does not fail: without one, a save is still better than none. */
  async ensure(file: TextFile): Promise<void> {
    if (!this.wanted(file)) return;
    await this.files.done(keyOf(file));
    if (this.wanted(file) && this.versions.get(file) !== file.model.getVersionId()) await this.write(file);
  }

  /** Writes every pending backup now (before the window closes or the app quits). */
  async flush(): Promise<void> {
    this.timers.flush();
    await this.files.allDone();
  }

  /** Drops the backups of files whose changes the user chose not to save. */
  async discard(files: readonly TextFile[]): Promise<void> {
    await Promise.all(files.map((file) => this.forget(file)));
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
      this.files.log(`Cannot read the backups: ${errorMessage(err)}`);
    }
    for (const { key, meta, content } of backups) {
      if (meta.document !== undefined) {
        this.others.set(key, { document: meta.document, content });
        continue;
      }
      try {
        let file: TextFile;
        if (meta.untitled !== undefined) {
          file = textFiles.restoreUntitled(meta.untitled, content, meta.language);
          file.restore(content, meta);
        } else file = await textFiles.restore(meta.path === undefined ? monaco.Uri.parse(key) : monaco.Uri.file(meta.path), content, meta);
        this.files.found(key);
        if (file.dirty.peek() || file.isUntitled) {
          restored.set(key, file);
          continue;
        }
        // The file has all of it: the app ended between saving and this.
        textFiles.drop(file);
        await this.files.remove(key);
      } catch (err) {
        this.files.log(`Cannot restore the backup of ${key}: ${errorMessage(err)}`);
      }
    }
    return restored;
  }
}

export const backups = new Backups();
