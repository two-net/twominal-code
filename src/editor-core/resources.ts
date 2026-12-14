// Where the text of a file comes from and goes to (SRS EXT-6): the disk, or
// an extension that provides files under a scheme of its own, such as
// "git:". Everything else about a text file is the same for both.

import { Emitter, type Disposable } from "../base/event";
import { t } from "../base/l10n";
import { dirname } from "../base/paths";
import { deletePath, isPlatformError, mkdir, readFile, rename, stat, writeFile } from "../platform/ipc";
import type { monaco } from "./monaco";

export interface Version {
  mtime: number;
  size: number;
}

export interface Store {
  read(): Promise<{ bytes: Uint8Array; version: Version; readonly: boolean }>;
  /** Fails if there is no such file. */
  stat(): Promise<Version>;
  /** `expect`: fail if the file is another by now. `create`: make it, and the folders around it. */
  write(bytes: Uint8Array, options: { expect?: Version; create: boolean }): Promise<Version>;
}

export const diskStore = (path: string): Store => ({
  read: async () => {
    const [bytes, { mtime, size, readonly }] = await Promise.all([readFile(path), stat(path)]);
    return { bytes, version: { mtime, size }, readonly };
  },
  stat: async () => {
    const { mtime, size } = await stat(path);
    return { mtime, size };
  },
  write: async (bytes, { expect, create }) => {
    const { mtime, size } = await writeFile(path, bytes, { expect, mkdirp: create, sync: true });
    return { mtime, size };
  },
});

/** Gives the files of one scheme. */
export type ResourceProvider = (uri: monaco.Uri) => Store;

/** What can be done to the files and folders of a scheme, besides reading and writing one. */
export interface FileTree {
  exists(uri: monaco.Uri): Promise<boolean>;
  /** Makes a file, and the folders around it. Fails if there is one already, unless it may be overwritten. */
  create(uri: monaco.Uri, contents: Uint8Array, overwrite: boolean): Promise<void>;
  /** Makes the folders around `to`. */
  move(from: monaco.Uri, to: monaco.Uri, overwrite: boolean): Promise<void>;
  remove(uri: monaco.Uri, trash: boolean): Promise<void>;
}

const diskTree: FileTree = {
  exists: ({ fsPath }) =>
    stat(fsPath).then(
      () => true,
      (error: unknown) => {
        if (isPlatformError(error, "ENOENT")) return false;
        throw error;
      },
    ),
  create: async ({ fsPath }, contents, overwrite) => void (await writeFile(fsPath, contents, { mkdirp: true, noOverwrite: !overwrite })),
  move: async ({ fsPath: from }, { fsPath: to }, overwrite) => {
    if (dirname(to) !== dirname(from)) await mkdir(dirname(to), true);
    await rename(from, to, overwrite);
  },
  remove: ({ fsPath }, trash) => deletePath(fsPath, trash),
};

class Resources {
  /** By scheme, the one that counts last: an extension can have files that the app knows too. */
  private readonly providers = new Map<string, readonly ResourceProvider[]>();
  private readonly trees = new Map<string, FileTree>();
  private readonly changeEmitter = new Emitter<readonly monaco.Uri[]>();
  /** Files of a provider that are others now, or gone. */
  readonly onDidChange = this.changeEmitter.event;
  /** Gets the provider of a scheme to register, if anything can. */
  findProvider: (scheme: string) => Promise<void> = async () => undefined;

  /** Without a `tree`, its files can only be read and written. */
  register(scheme: string, provider: ResourceProvider, tree?: FileTree): Disposable {
    this.providers.set(scheme, [...(this.providers.get(scheme) ?? []), provider]);
    if (tree) this.trees.set(scheme, tree);
    return {
      dispose: () => {
        if (tree && this.trees.get(scheme) === tree) this.trees.delete(scheme);
        const left = (this.providers.get(scheme) ?? []).filter((one) => one !== provider);
        if (left.length) this.providers.set(scheme, left);
        else this.providers.delete(scheme);
      },
    };
  }

  has(scheme: string): boolean {
    return scheme === "file" || this.providers.has(scheme);
  }

  async store(uri: monaco.Uri): Promise<Store> {
    if (uri.scheme === "file") return diskStore(uri.fsPath);
    if (!this.providers.has(uri.scheme)) await this.findProvider(uri.scheme);
    if (!this.providers.has(uri.scheme)) throw new Error(t('Nothing can open {0}: no extension provides "{1}:".', uri.toString(true), uri.scheme));
    // Asked for each time: an extension that was started again has another one.
    const provided = () => {
      const provider = this.providers.get(uri.scheme)?.at(-1);
      if (!provider) throw new Error(t('The extension that provides "{0}:" does not run any more.', uri.scheme));
      return provider(uri);
    };
    return {
      read: async () => provided().read(),
      stat: async () => provided().stat(),
      write: async (bytes, options) => provided().write(bytes, options),
    };
  }

  /** The same without looking for a provider before it is needed. */
  storeLater(uri: monaco.Uri): Store {
    return {
      read: async () => (await this.store(uri)).read(),
      stat: async () => (await this.store(uri)).stat(),
      write: async (bytes, options) => (await this.store(uri)).write(bytes, options),
    };
  }

  /** Throws if files with this scheme cannot be made, moved and deleted. */
  async tree(uri: monaco.Uri): Promise<FileTree> {
    if (uri.scheme === "file") return diskTree;
    if (!this.providers.has(uri.scheme)) await this.findProvider(uri.scheme);
    const tree = this.trees.get(uri.scheme);
    if (!tree) throw new Error(t("Files cannot be made, moved or deleted where {0} is.", uri.toString(true)));
    return tree;
  }

  changed(uris: readonly monaco.Uri[]): void {
    this.changeEmitter.fire(uris);
  }
}

export const resources = new Resources();
