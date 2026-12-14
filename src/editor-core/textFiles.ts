// The open text files: one `TextFile` per resource, shared by every editor
// that shows it, kept while an editor holds it. Also auto save, disk changes
// and renames.

import { computed, signal } from "@preact/signals";
import { Emitter, type Disposable } from "../base/event";
import { isEqualOrParent, join, relative, samePath } from "../base/paths";
import { isPlatformError, type FileChange } from "../platform/ipc";
import { onDidChangeLanguages } from "./languages";
import { monaco } from "./monaco";
import { diskStore, resources } from "./resources";
import { settings } from "./settings";
import { TextFile, type KeptState } from "./textFile";
import type { SaveReason } from "./saveFlow";

export interface SaveFailure {
  file: TextFile;
  error: unknown;
  reason: SaveReason;
}

class TextFiles {
  private readonly byResource = new Map<string, TextFile>();
  private readonly loading = new Map<string, Promise<TextFile>>();
  private readonly refs = new Map<TextFile, number>();
  private readonly autoSaveTimers = new Map<TextFile, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Map<TextFile, Disposable[]>();
  /** Every open file, untitled ones included. */
  readonly files = signal<readonly TextFile[]>([]);
  readonly dirtyFiles = computed(() => this.files.value.filter((f) => f.dirty.value));
  private readonly saveEmitter = new Emitter<{ file: TextFile; reason: SaveReason }>();
  readonly onDidSave = this.saveEmitter.event;
  private readonly diskEmitter = new Emitter<readonly FileChange[]>();
  readonly onDidChangeDisk = this.diskEmitter.event;
  private readonly failEmitter = new Emitter<SaveFailure>();
  /** Saves that failed without anyone awaiting them: automatic saves. */
  readonly onDidFailAutoSave = this.failEmitter.event;
  /** Which lines have a cursor, so automatic saves leave their whitespace. */
  cursorLines: (file: TextFile) => number[] = () => [];

  constructor() {
    onDidChangeLanguages(() => this.files.peek().forEach((file) => file.guessAgain()));
    resources.onDidChange((uris) => {
      for (const uri of uris) void this.byUri(uri.toString())?.diskChanged("changed");
    });
  }

  /** The open file at `path`, if any. */
  get(path: string): TextFile | undefined {
    return this.files.value.find((f) => f.path !== undefined && samePath(f.path, path));
  }

  byUri(uri: string): TextFile | undefined {
    return this.byResource.get(uri);
  }

  /** Opens a file, or returns the one already open. */
  async open(path: string, options: { encoding?: string; forceText?: boolean; allowMissing?: boolean } = {}): Promise<TextFile> {
    return (
      this.get(path) ??
      this.loadOnce(monaco.Uri.file(path).toString(), () =>
        TextFile.load(path, options).catch((err) => {
          if (options.allowMissing && isPlatformError(err, "ENOENT")) return TextFile.missing(path);
          throw err;
        }),
      )
    );
  }

  /** The same for any address: of a file on the disk, an untitled file that is open, or one that an extension provides. */
  async openResource(uri: monaco.Uri, options: { encoding?: string; forceText?: boolean } = {}): Promise<TextFile> {
    if (uri.scheme === "file") return this.open(uri.fsPath, options);
    const existing = this.byUri(uri.toString());
    if (existing) return existing;
    if (uri.scheme === "untitled") return this.restoreUntitled(uri.path, "");
    return this.loadOnce(uri.toString(), async () => TextFile.loadResource(uri, await resources.store(uri), options));
  }

  private loadOnce(key: string, load: () => Promise<TextFile>): Promise<TextFile> {
    let pending = this.loading.get(key);
    if (!pending) {
      pending = load().then((file) => {
        this.add(file);
        return file;
      });
      this.loading.set(key, pending);
      pending.finally(() => this.loading.delete(key)).catch(() => undefined);
    }
    return pending;
  }

  /** A new untitled file named after the lowest free number. */
  newUntitled(text = "", language?: string): TextFile {
    const file = TextFile.untitled(freeName(this.files.value.filter((f) => f.isUntitled).map((f) => f.resource.path)), text, language);
    this.add(file);
    return file;
  }

  /** The untitled file `name`, made with `text` if there is none (restoring a backup). */
  restoreUntitled(name: string, text: string, language?: string): TextFile {
    const existing = this.files.value.find((f) => f.isUntitled && f.resource.path === name);
    if (existing) return existing;
    const file = TextFile.untitled(name, text, language);
    this.add(file);
    return file;
  }

  /** Any other file with the text that a backup has, also if the file itself cannot be read now. It must not be open. */
  async restore(uri: monaco.Uri, text: string, kept: KeptState): Promise<TextFile> {
    const onDisk = uri.scheme === "file";
    // An extension that provides it does not run yet.
    const file = onDisk ? await this.open(uri.fsPath, { allowMissing: true, forceText: true }).catch(() => undefined) : undefined;
    if (file) {
      file.restore(text, kept);
      return file;
    }
    const restored = TextFile.restored(uri, text, onDisk ? diskStore(uri.fsPath) : resources.storeLater(uri), kept);
    this.add(restored);
    return restored;
  }

  private add(file: TextFile): void {
    this.byResource.set(file.resource.toString(), file);
    this.files.value = [...this.files.value, file];
    this.listeners.set(file, [
      file.model.onDidChangeContent(() => this.scheduleAutoSave(file)),
      file.onDidSave((reason) => this.saveEmitter.fire({ file, reason })),
    ]);
  }

  /** An editor starts showing `file`. */
  acquire(file: TextFile): void {
    this.refs.set(file, (this.refs.get(file) ?? 0) + 1);
  }

  /**
   * An editor stops showing `file`. The last one disposes it: by then the
   * user has saved or discarded its changes.
   */
  release(file: TextFile): void {
    const count = (this.refs.get(file) ?? 1) - 1;
    if (count > 0) {
      this.refs.set(file, count);
      return;
    }
    this.refs.delete(file);
    this.dispose(file);
  }

  /** Lets go of a file that is not there any more, whoever holds it. Nobody should be showing it. */
  drop(file: TextFile): void {
    this.refs.delete(file);
    this.dispose(file);
  }

  private dispose(file: TextFile): void {
    // Who held one that was dropped releases it later.
    if (!this.files.peek().includes(file)) return;
    clearTimeout(this.autoSaveTimers.get(file));
    this.autoSaveTimers.delete(file);
    for (const listener of this.listeners.get(file) ?? []) listener.dispose();
    this.listeners.delete(file);
    this.byResource.delete(file.resource.toString());
    this.files.value = this.files.value.filter((f) => f !== file);
    file.dispose();
  }

  /** Saves every dirty file that has a name. Untitled files are left. */
  async saveAll(reason: SaveReason = "explicit"): Promise<void> {
    const dirty = this.dirtyFiles.value.filter((f) => !f.isUntitled);
    const results = await Promise.allSettled(dirty.map((f) => this.saveFile(f, reason)));
    const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    if (failed && reason === "explicit") throw failed.reason;
  }

  private async saveFile(file: TextFile, reason: SaveReason): Promise<void> {
    try {
      await file.save({ reason, cursorLines: reason === "explicit" ? [] : this.cursorLines(file) });
    } catch (error) {
      if (reason !== "explicit") this.failEmitter.fire({ file, error, reason });
      throw error;
    }
  }

  // ---- Auto save (`files.autoSave`) ----

  private autoSaveMode(file: TextFile): string {
    return settings().get<string>("files.autoSave", { resource: file.path, language: file.model.getLanguageId() }) ?? "off";
  }

  private scheduleAutoSave(file: TextFile): void {
    if (file.isUntitled || this.autoSaveMode(file) !== "afterDelay") return;
    clearTimeout(this.autoSaveTimers.get(file));
    const delay = settings().get<number>("files.autoSaveDelay", { resource: file.path }) ?? 1000;
    this.autoSaveTimers.set(
      file,
      setTimeout(() => {
        this.autoSaveTimers.delete(file);
        if (file.dirty.value && !file.readonly.value) void this.saveFile(file, "delay").catch(() => undefined);
      }, delay),
    );
  }

  /** The editor lost focus, or the window did: save if the setting says so. */
  autoSaveOn(event: "focusChange" | "windowChange"): void {
    for (const file of this.dirtyFiles.value) {
      if (file.isUntitled || file.readonly.value) continue;
      const mode = this.autoSaveMode(file);
      if (mode === "onWindowChange" && event === "windowChange") void this.saveFile(file, "focus").catch(() => undefined);
      if (mode === "onFocusChange") void this.saveFile(file, "focus").catch(() => undefined);
    }
  }

  // ---- Changes on disk ----

  /** Applies file watcher changes to the open files, and tells those who have files of another kind. */
  diskChanged(changes: readonly FileChange[]): void {
    this.diskEmitter.fire(changes);
    for (const change of changes) {
      for (const file of this.files.value) {
        if (!file.path) continue;
        if (file.path === change.path) {
          void file.diskChanged(change.kind);
        } else if (change.kind === "deleted" && isEqualOrParent(file.path, change.path)) {
          // A deleted folder takes its files with it.
          void file.diskChanged("deleted");
        }
      }
    }
  }

  /**
   * `from` was renamed or moved to `to` (a file or a folder). Opens the
   * files at their new addresses, carrying unsaved text over, and returns
   * which file replaces which so editors can follow.
   */
  async moved(from: monaco.Uri, to: monaco.Uri): Promise<Map<TextFile, TextFile>> {
    const moves = new Map<TextFile, TextFile>();
    for (const file of this.files.value) {
      const target = movedUri(file.resource, from, to);
      if (!target) continue;
      try {
        // One that was there, and open, had another text.
        const replaced = this.byUri(target.toString());
        if (replaced) await replaced.revert();
        const moved = replaced ?? (await this.openResource(target));
        if (file.dirty.value) moved.model.setValue(file.model.getValue());
        moves.set(file, moved);
      } catch (err) {
        console.error(`Cannot follow ${file.resource.toString(true)} to ${target.toString(true)}`, err);
      }
    }
    return moves;
  }
}

/** Where `uri` is after `from` has become `to`, if it is that or inside of it. */
export function movedUri(uri: monaco.Uri, from: monaco.Uri, to: monaco.Uri): monaco.Uri | undefined {
  if (uri.scheme !== from.scheme || uri.authority !== from.authority) return undefined;
  if (uri.scheme === "file") {
    if (!isEqualOrParent(uri.fsPath, from.fsPath)) return undefined;
    const rest = relative(from.fsPath, uri.fsPath);
    return rest ? monaco.Uri.file(join(to.fsPath, rest)) : to;
  }
  const folder = from.path.replace(/\/$/, "");
  if (uri.path === folder) return to;
  return uri.path.startsWith(`${folder}/`) ? to.with({ path: to.path.replace(/\/$/, "") + uri.path.slice(folder.length) }) : undefined;
}

/** The first of "Untitled-1", "Untitled-2" and so on that is not taken, with an ending if there is one. */
export function freeName(taken: readonly string[], ending = ""): string {
  let n = 1;
  while (taken.includes(`Untitled-${n}${ending}`)) n++;
  return `Untitled-${n}${ending}`;
}

export const textFiles = new TextFiles();
