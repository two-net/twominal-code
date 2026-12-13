// Where the text of a file comes from and goes to (SRS EXT-6): the disk, or
// an extension that provides files under a scheme of its own, such as
// "git:". Everything else about a text file is the same for both.

import { Emitter, type Disposable } from "../base/event";
import { readFile, stat, writeFile } from "../platform/ipc";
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
    const { mtime, size } = await writeFile(path, bytes, { expect, mkdirp: create });
    return { mtime, size };
  },
});

/** Gives the files of one scheme. */
export type ResourceProvider = (uri: monaco.Uri) => Store;

class Resources {
  /** By scheme, the one that counts last: an extension can have files that the app knows too. */
  private readonly providers = new Map<string, readonly ResourceProvider[]>();
  private readonly changeEmitter = new Emitter<readonly monaco.Uri[]>();
  /** Files of a provider that are others now, or gone. */
  readonly onDidChange = this.changeEmitter.event;
  /** Gets the provider of a scheme to register, if anything can. */
  findProvider: (scheme: string) => Promise<void> = async () => undefined;

  register(scheme: string, provider: ResourceProvider): Disposable {
    this.providers.set(scheme, [...(this.providers.get(scheme) ?? []), provider]);
    return {
      dispose: () => {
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
    if (!this.providers.has(uri.scheme)) throw new Error(`Nothing can open ${uri.toString(true)}: no extension provides "${uri.scheme}:".`);
    // Asked for each time: an extension that was started again has another one.
    const provided = () => {
      const provider = this.providers.get(uri.scheme)?.at(-1);
      if (!provider) throw new Error(`The extension that provides "${uri.scheme}:" does not run any more.`);
      return provider(uri);
    };
    return {
      read: async () => provided().read(),
      stat: async () => provided().stat(),
      write: async (bytes, options) => provided().write(bytes, options),
    };
  }

  changed(uris: readonly monaco.Uri[]): void {
    this.changeEmitter.fire(uris);
  }
}

export const resources = new Resources();
