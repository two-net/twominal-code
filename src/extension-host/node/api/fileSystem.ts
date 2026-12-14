// Files as extensions see them (SRS EXT-6): those on the disk, which this
// process reads itself, and those that extensions make up. Also who hears of
// changes, and the marks beside names in the Explorer.

import { constants } from "node:fs";
import { copyFile, cp, lstat, mkdir, readdir, readFile, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type * as vscode from "vscode";
import { matchGlob } from "../../../base/glob";
import { relative } from "../../../base/paths";
import type { EditData, FileChangeData, FileOperation, HostServices, OperatedFile, PatternData, UriLike } from "../../protocol/services";
import { asUri, fromWorkspaceEdit, tokenFor } from "../convert";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { editEntries, isUri, Uri } from "./basics";
import { askListeners, callWaiting } from "./documents";
import { FileChangeType, FilePermission, FileType } from "./enums";
import { Disposable, EventEmitter } from "./events";
import { FileSystemError } from "./objects";

/** How long extensions may hold up a file that is renamed, created or deleted. */
const OPERATION_LIMIT = 60_000;

const ERRORS: Record<string, (uri: vscode.Uri) => Error> = {
  ENOENT: FileSystemError.FileNotFound,
  EEXIST: FileSystemError.FileExists,
  ENOTEMPTY: (uri) => new FileSystemError(`${uri.fsPath} is not empty.`, "Unknown"),
  ENOTDIR: FileSystemError.FileNotADirectory,
  EISDIR: FileSystemError.FileIsADirectory,
  EPERM: FileSystemError.NoPermissions,
  EACCES: FileSystemError.NoPermissions,
};
/** Says in the API's words what the system refused. */
async function known<T>(uri: vscode.Uri, what: Promise<T>): Promise<T> {
  try {
    return await what;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    throw (code && ERRORS[code]?.(uri)) || error;
  }
}

/** Extensions count on `toString()` giving the text, as only Node's kind of bytes does. */
export const asBuffer = (bytes: Uint8Array): Buffer => (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));

const typeOf = (entry: { isFile(): boolean; isDirectory(): boolean }): number => (entry.isFile() ? FileType.File : entry.isDirectory() ? FileType.Directory : FileType.Unknown);
const exists = async (uri: vscode.Uri): Promise<boolean> =>
  lstat(uri.fsPath).then(
    () => true,
    () => false,
  );

/** Whether a name that differs only in case is the same file, as on most disks of macOS and Windows. */
async function isSameFile(source: vscode.Uri, target: vscode.Uri): Promise<boolean> {
  if (source.fsPath.toLowerCase() !== target.fsPath.toLowerCase()) return false;
  const [one, other] = await Promise.all([source, target].map((uri) => lstat(uri.fsPath, { bigint: true })));
  return one!.ino === other!.ino && one!.dev === other!.dev;
}

/** The files of the disk. */
const disk = {
  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const own = await known(uri, lstat(uri.fsPath));
    const link = own.isSymbolicLink();
    // A link that leads nowhere is still there.
    const target = link ? await stat(uri.fsPath).catch(() => undefined) : own;
    const { size, birthtimeMs, mtimeMs, mode } = target ?? own;
    return {
      type: (target ? typeOf(target) : FileType.Unknown) | (link ? FileType.SymbolicLink : 0),
      ctime: Math.floor(birthtimeMs),
      mtime: Math.floor(mtimeMs),
      size,
      permissions: mode & (constants.S_IWUSR | 0o022) ? undefined : FilePermission.Readonly,
    };
  },
  async readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
    const entries = await known(uri, readdir(uri.fsPath, { withFileTypes: true }));
    return Promise.all(
      entries.map(async (entry): Promise<[string, vscode.FileType]> => {
        if (!entry.isSymbolicLink()) return [entry.name, typeOf(entry)];
        const target = await stat(`${uri.fsPath}/${entry.name}`).catch(() => undefined);
        return [entry.name, FileType.SymbolicLink | (target ? typeOf(target) : FileType.Unknown)];
      }),
    );
  },
  async createDirectory(uri: vscode.Uri): Promise<void> {
    await known(uri, mkdir(uri.fsPath, { recursive: true }));
  },
  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    return known(uri, readFile(uri.fsPath));
  },
  async writeFile(uri: vscode.Uri, content: Uint8Array): Promise<void> {
    await known(uri, mkdir(dirname(uri.fsPath), { recursive: true }));
    await known(uri, writeFile(uri.fsPath, content));
  },
  async delete(uri: vscode.Uri, recursive: boolean): Promise<void> {
    if (recursive) return known(uri, rm(uri.fsPath, { recursive: true }));
    const { isDirectory } = await known(uri, lstat(uri.fsPath)).then((found) => ({ isDirectory: found.isDirectory() }));
    await known(uri, isDirectory ? rmdir(uri.fsPath) : unlink(uri.fsPath));
  },
  async makeRoom(source: vscode.Uri, target: vscode.Uri, overwrite: boolean): Promise<void> {
    if ((await exists(target)) && !(await isSameFile(source, target))) {
      if (!overwrite) throw FileSystemError.FileExists(target);
      await known(target, rm(target.fsPath, { recursive: true }));
    }
    await known(target, mkdir(dirname(target.fsPath), { recursive: true }));
  },
  async rename(source: vscode.Uri, target: vscode.Uri, overwrite: boolean): Promise<void> {
    await known(source, lstat(source.fsPath));
    await disk.makeRoom(source, target, overwrite);
    try {
      await rename(source.fsPath, target.fsPath);
    } catch (error) {
      // To another disk, a file can only be copied.
      if ((error as NodeJS.ErrnoException).code !== "EXDEV") return known(source, Promise.reject(error as Error));
      await disk.copy(source, target, true);
      await disk.delete(source, true);
    }
  },
  async copy(source: vscode.Uri, target: vscode.Uri, overwrite: boolean): Promise<void> {
    const found = await known(source, stat(source.fsPath));
    if (source.fsPath === target.fsPath) return;
    await disk.makeRoom(source, target, overwrite);
    await known(source, found.isDirectory() ? cp(source.fsPath, target.fsPath, { recursive: true }) : copyFile(source.fsPath, target.fsPath));
  },
};

interface Provided {
  /** None: the app itself. */
  extension?: Extension;
  provider: vscode.FileSystemProvider;
  readonly: boolean;
  /** Names that differ in upper and lower case are those of the same file. */
  ignoresCase?: boolean;
}

interface Watcher {
  pattern: PatternData;
  fire(change: { type: number; uri: vscode.Uri }): void;
}

type WillListener = (files: OperatedFile[], token: unknown, limit: number) => Promise<EditData[]>;

export class Files {
  private readonly providers = new Map<string, Provided>();
  private readonly watchers = new Set<Watcher>();
  private readonly decorations = new Map<number, { extension: Extension; provider: vscode.FileDecorationProvider }>();
  private readonly will: Record<FileOperation, Set<WillListener>> = { create: new Set(), delete: new Set(), rename: new Set() };
  private readonly did = { create: new EventEmitter<vscode.FileCreateEvent>(), delete: new EventEmitter<vscode.FileDeleteEvent>(), rename: new EventEmitter<vscode.FileRenameEvent>() };
  private nextId = 0;
  readonly fs: vscode.FileSystem;

  constructor(
    private readonly host: Host,
    private readonly folders: () => readonly vscode.WorkspaceFolder[],
  ) {
    this.fs = this.createFileSystem();
    this.providers.set("vscode", { provider: this.createOwnFiles(), readonly: true });
  }

  /** What the app has for extensions to read. The window says when it is something else. */
  private createOwnFiles(): vscode.FileSystemProvider {
    const refuse = (uri: vscode.Uri) => {
      throw FileSystemError.NoPermissions(uri);
    };
    const readFile = (uri: vscode.Uri) => this.host.window.files.readOwn(uri);
    return {
      onDidChangeFile: new EventEmitter<vscode.FileChangeEvent[]>().event,
      watch: () => new Disposable(() => undefined),
      stat: async (uri) => ({ type: FileType.File, ctime: 0, mtime: 0, size: (await readFile(uri)).length }),
      readFile,
      readDirectory: refuse,
      createDirectory: refuse,
      writeFile: refuse,
      delete: refuse,
      rename: refuse,
    };
  }

  // ---- Reading and writing ----

  /** The provider of a scheme, starting the extension that has it. */
  private async provider(uri: vscode.Uri): Promise<Provided> {
    if (!this.providers.has(uri.scheme)) await this.host.activator.activateByEvent(`onFileSystem:${uri.scheme}`);
    const found = this.providers.get(uri.scheme);
    if (!found) throw FileSystemError.Unavailable(`No file system provider found for resource '${uri.toString()}'`);
    return found;
  }
  private async provided<T>(uri: vscode.Uri, call: (provider: vscode.FileSystemProvider) => T, writes = false): Promise<Awaited<T>> {
    const { extension, provider, readonly } = await this.provider(uri);
    if (writes && readonly) throw FileSystemError.NoPermissions(uri);
    return await (extension ? extension.run(() => call(provider)) : call(provider));
  }

  private createFileSystem(): vscode.FileSystem {
    const isDisk = (uri: vscode.Uri) => asUri(uri).scheme === "file";
    const move = async (source: vscode.Uri, target: vscode.Uri, overwrite: boolean, copy: boolean): Promise<void> => {
      if (isDisk(source) && isDisk(target)) return copy ? disk.copy(source, target, overwrite) : disk.rename(source, target, overwrite);
      if (source.scheme === target.scheme) {
        const { provider } = await this.provider(source);
        if (!copy) return this.provided(source, (own) => own.rename(source, target, { overwrite }), true);
        if (provider.copy) return this.provided(source, (own) => own.copy!(source, target, { overwrite }), true);
      }
      // From one file system to the other, piece by piece.
      if (!overwrite && (await this.fs.stat(target).then(Boolean, () => false))) throw FileSystemError.FileExists(target);
      const { type } = await this.fs.stat(source);
      if (type & FileType.Directory) {
        await this.fs.createDirectory(target);
        for (const [name] of await this.fs.readDirectory(source)) await move(Uri.joinPath(source, name), Uri.joinPath(target, name), overwrite, true);
      } else {
        await this.fs.writeFile(target, await this.fs.readFile(source));
      }
      if (!copy) await this.fs.delete(source, { recursive: true });
    };
    return Object.freeze<vscode.FileSystem>({
      stat: async (uri) => (isDisk(uri) ? disk.stat(uri) : this.provided(uri, (provider) => provider.stat(uri))),
      readDirectory: async (uri) => (isDisk(uri) ? disk.readDirectory(uri) : this.provided(uri, (provider) => provider.readDirectory(uri))),
      createDirectory: async (uri) => (isDisk(uri) ? disk.createDirectory(uri) : this.provided(uri, (provider) => provider.createDirectory(uri), true)),
      readFile: async (uri) => (isDisk(uri) ? disk.readFile(uri) : asBuffer(await this.provided(uri, (provider) => provider.readFile(uri)))),
      writeFile: async (uri, content) => (isDisk(uri) ? disk.writeFile(uri, content) : this.provided(uri, (provider) => provider.writeFile(uri, content, { create: true, overwrite: true }), true)),
      delete: async (uri, options) => {
        if (!isDisk(uri)) return this.provided(uri, (provider) => provider.delete(uri, { recursive: !!options?.recursive }), true);
        if (!options?.useTrash) return disk.delete(uri, !!options?.recursive);
        await disk.stat(uri);
        await this.host.window.files.trash(uri);
      },
      rename: async (source, target, options) => move(source, target, !!options?.overwrite, false),
      copy: async (source, target, options) => move(source, target, !!options?.overwrite, true),
      isWritableFileSystem: (scheme) => (scheme === "file" ? true : this.providers.has(scheme) ? !this.providers.get(scheme)!.readonly : undefined),
    });
  }

  ignoresCase({ scheme }: vscode.Uri): boolean {
    return scheme === "file" ? process.platform !== "linux" : !!this.providers.get(scheme)?.ignoresCase;
  }

  registerProvider(extension: Extension, scheme: string, provider: vscode.FileSystemProvider, options: { readonly isReadonly?: boolean | vscode.MarkdownString; readonly isCaseSensitive?: boolean } = {}): Disposable {
    if (["file", "untitled", "http", "https"].includes(scheme) || this.providers.has(scheme)) throw new Error(`a provider for the scheme '${scheme}' is already registered`);
    const provided = { extension, provider, readonly: !!options.isReadonly, ignoresCase: options.isCaseSensitive === false };
    const { files } = this.host.window;
    this.providers.set(scheme, provided);
    files.onProvider(scheme, { readonly: provided.readonly });
    const listening = extension.event(provider.onDidChangeFile)((events) => {
      const changes = events.map(({ type, uri }) => ({ type, uri }));
      files.onProviderChanges(changes);
      this.fireWatchers(changes);
    });
    return new Disposable(() => {
      if (this.providers.get(scheme) !== provided) return;
      listening.dispose();
      this.providers.delete(scheme);
      files.onProviderGone(scheme);
    });
  }

  // ---- What changes ----

  private matches({ pattern, base }: PatternData, uri: UriLike): boolean {
    if (base) {
      if (uri.scheme !== base.scheme) return false;
      const inside = uri.scheme === "file" ? relative(base.fsPath, uri.fsPath) : uri.path === base.path ? "" : uri.path.startsWith(`${base.path.replace(/\/$/, "")}/`) ? uri.path.slice(base.path.replace(/\/$/, "").length + 1) : undefined;
      return inside !== undefined && matchGlob(pattern, inside.replace(/\\/g, "/"));
    }
    if (uri.scheme !== "file") return matchGlob(pattern, uri.path);
    const within = this.folders().flatMap((folder) => relative(folder.uri.fsPath, uri.fsPath)?.replace(/\\/g, "/") ?? []);
    return within.length > 0 && [...within, uri.fsPath.replace(/\\/g, "/")].some((path) => matchGlob(pattern, path));
  }

  private fireWatchers(changes: readonly FileChangeData[]): void {
    for (const { type, uri } of changes) {
      for (const watcher of [...this.watchers]) if (this.matches(watcher.pattern, uri)) watcher.fire({ type, uri: uri as vscode.Uri });
    }
  }

  createWatcher(extension: Extension, glob: vscode.GlobPattern, ignoreCreateEvents = false, ignoreChangeEvents = false, ignoreDeleteEvents = false): vscode.FileSystemWatcher {
    const pattern = patternData(glob);
    const emitters = { [FileChangeType.Created]: new EventEmitter<vscode.Uri>(), [FileChangeType.Changed]: new EventEmitter<vscode.Uri>(), [FileChangeType.Deleted]: new EventEmitter<vscode.Uri>() };
    const ignored: Record<number, boolean> = { [FileChangeType.Created]: ignoreCreateEvents, [FileChangeType.Changed]: ignoreChangeEvents, [FileChangeType.Deleted]: ignoreDeleteEvents };
    const watcher: Watcher = {
      pattern,
      fire: ({ type, uri }) => {
        if (!ignored[type]) emitters[type as FileChangeType]?.fire(uri);
      },
    };
    this.watchers.add(watcher);
    // The window watches the workspace anyway.
    const { base } = pattern;
    const id = ++this.nextId;
    const recursive = pattern.pattern.includes("**") || pattern.pattern.includes("/");
    let outside = false;
    let provider: vscode.Disposable | undefined;
    if (base?.scheme === "file") {
      outside = !this.folders().some((folder) => relative(folder.uri.fsPath, base.fsPath) !== undefined);
      if (outside) this.host.window.files.onWatch(id, base.fsPath, recursive);
    } else if (base) {
      // Not at once: who has the provider may make the watcher itself.
      setImmediate(() => {
        const provided = this.providers.get(base.scheme);
        if (!provided || !this.watchers.has(watcher)) return;
        const watch = () => provided.provider.watch(base as vscode.Uri, { recursive, excludes: [] });
        try {
          provider = provided.extension ? provided.extension.run(watch) : watch();
        } catch (error) {
          this.host.log("warn", `Cannot watch ${base.toString()}: ${error instanceof Error ? error.message : String(error)}`, extension.id);
        }
      });
    }
    return Object.freeze<vscode.FileSystemWatcher>({
      ignoreCreateEvents,
      ignoreChangeEvents,
      ignoreDeleteEvents,
      onDidCreate: extension.event(emitters[FileChangeType.Created].event),
      onDidChange: extension.event(emitters[FileChangeType.Changed].event),
      onDidDelete: extension.event(emitters[FileChangeType.Deleted].event),
      dispose: () => {
        if (!this.watchers.delete(watcher)) return;
        if (outside) this.host.window.files.onUnwatch(id);
        provider?.dispose();
      },
    });
  }

  // ---- Files that the user or an edit creates, renames and deletes ----

  /** `event` makes the API's event of the files. */
  private onWill<E extends object>(extension: Extension, operation: FileOperation, event: (files: OperatedFile[]) => object): vscode.Event<E> {
    return (listener, thisArgs, disposables) => {
      const entry: WillListener = async (files, token, limit) => {
        const { results, late } = await callWaiting(extension, (one: object) => listener.call(thisArgs, one as E), { ...event(files), token }, limit);
        if (late) this.host.log("warn", `It took too long before files were ${operation}d, so that went on without it.`, extension.id);
        const edits = results.filter((result) => typeof result === "object" && result !== null && editEntries.has(result)) as vscode.WorkspaceEdit[];
        return (await Promise.all(edits.map(fromWorkspaceEdit))).flat();
      };
      this.will[operation].add(entry);
      const registration = new Disposable(() => this.will[operation].delete(entry));
      if (Array.isArray(disposables)) disposables.push(registration);
      return registration;
    };
  }

  events(extension: Extension) {
    return {
      onWillCreateFiles: this.onWill<vscode.FileWillCreateEvent>(extension, "create", (files) => ({ files: created(files) })),
      onWillDeleteFiles: this.onWill<vscode.FileWillDeleteEvent>(extension, "delete", (files) => ({ files: deleted(files) })),
      onWillRenameFiles: this.onWill<vscode.FileWillRenameEvent>(extension, "rename", (files) => ({ files: renamed(files) })),
      onDidCreateFiles: extension.event(this.did.create.event),
      onDidDeleteFiles: extension.event(this.did.delete.event),
      onDidRenameFiles: extension.event(this.did.rename.event),
    };
  }

  // ---- Marks beside names ----

  registerDecorations(extension: Extension, provider: vscode.FileDecorationProvider): Disposable {
    const id = ++this.nextId;
    const { files } = this.host.window;
    this.decorations.set(id, { extension, provider });
    files.onDecorationProvider(id);
    const listening = provider.onDidChangeFileDecorations && extension.event(provider.onDidChangeFileDecorations)((changed) => files.onDecorationsChanged(id, changed === undefined ? undefined : Array.isArray(changed) ? changed : [changed]));
    return new Disposable(() => {
      listening?.dispose();
      if (this.decorations.delete(id)) files.onDecorationProviderGone(id);
    });
  }

  readonly service: HostServices["files"] = {
    onChanged: (changes) => this.fireWatchers(changes),
    willRun: async (operation, files, token) => (await askListeners([...this.will[operation]].map((ask) => (limit: number) => ask(files, tokenFor(token), limit)), OPERATION_LIMIT)).flat(),
    onDidRun: (operation, files) => {
      if (operation === "create") this.did.create.fire(Object.freeze({ files: created(files) }));
      else if (operation === "delete") this.did.delete.fire(Object.freeze({ files: deleted(files) }));
      else this.did.rename.fire(Object.freeze({ files: renamed(files) }));
    },
    decorate: async (id, uri, token) => {
      const entry = this.decorations.get(id);
      const found = await entry?.extension.run(() => entry.provider.provideFileDecoration(uri as vscode.Uri, tokenFor(token)));
      return found ? { badge: found.badge, tooltip: found.tooltip, color: found.color?.id, propagate: found.propagate } : undefined;
    },
    stat: async (uri) => {
      const { type, ctime, mtime, size, permissions } = await this.fs.stat(uri as vscode.Uri);
      return { type, ctime, mtime, size, readonly: permissions === FilePermission.Readonly || this.fs.isWritableFileSystem(uri.scheme) === false };
    },
    read: async (uri) => this.fs.readFile(uri as vscode.Uri),
    write: async (uri, content, options) => this.provided(uri as vscode.Uri, (provider) => provider.writeFile(uri as vscode.Uri, asBuffer(content), options), true),
    list: async (uri) => this.fs.readDirectory(uri as vscode.Uri),
    createDirectory: async (uri) => this.fs.createDirectory(uri as vscode.Uri),
    remove: async (uri, options) => this.fs.delete(uri as vscode.Uri, options),
    move: async (from, to, options) => this.fs.rename(from as vscode.Uri, to as vscode.Uri, options),
  };
}

const created = (files: OperatedFile[]) => files.flatMap(({ to }) => (to ? [to as vscode.Uri] : []));
const deleted = (files: OperatedFile[]) => files.flatMap(({ from }) => (from ? [from as vscode.Uri] : []));
const renamed = (files: OperatedFile[]) => files.flatMap(({ from, to }) => (from && to ? [{ oldUri: from as vscode.Uri, newUri: to as vscode.Uri }] : []));

/** A pattern as the window takes it. */
export function patternData(glob: vscode.GlobPattern): PatternData {
  if (typeof glob === "string") return { pattern: glob };
  const { pattern, baseUri, base } = glob;
  if (typeof pattern !== "string") throw new Error("Illegal argument: pattern");
  // Older extensions make such objects themselves, with a path only.
  return { pattern, base: isUri(baseUri) ? baseUri : Uri.file(base) };
}
