// One extension in the host, and the account of the time it takes
// (SRS EXT-8).

import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync } from "node:fs";
import { sep } from "node:path";
import type * as vscode from "vscode";
import { spelled } from "../../base/paths";
import type { ExtensionData, ExtensionStats } from "../protocol/services";
import { extensionKey, readManifest, type ExtensionManifest } from "../manifest/manifest";
import { Uri } from "./api/basics";
import { Disposable, reportError } from "./api/events";

/** Knows whose code runs, also after an `await`. */
const running = new AsyncLocalStorage<Extension>();
export const currentExtension = (): Extension | undefined => running.getStore();

/** For which work of an agent code runs, if for any: what the window calls it (`useTool`, `answer`). */
const working = new AsyncLocalStorage<number>();
export const currentWork = (): number | undefined => working.getStore();
export const runWork = <T>(work: number, what: () => T): T => working.run(work, what);

/** Where the watchdog's thread sees which extension was let in last. */
let mark: (extension: Extension | undefined) => void = () => undefined;
export function setCurrentMark(set: typeof mark): void {
  mark = set;
}

export class Extension {
  readonly key: string;
  readonly manifest: ExtensionManifest;
  readonly uri: vscode.Uri;
  /** Its number, for the watchdog. */
  readonly index: number;
  stats: ExtensionStats | undefined;
  /** Where the window serves its pages (webviews). Known from its activation on. */
  pagePort: number | undefined;
  private static count = 0;
  private depth = 0;

  constructor(readonly data: ExtensionData) {
    const manifest = readManifest(data.manifest);
    if (!manifest) throw new Error(`The manifest of ${data.id} cannot be read.`);
    this.manifest = manifest;
    this.key = extensionKey(data.id);
    this.uri = Uri.file(data.path);
    this.index = ++Extension.count;
  }

  get id(): string {
    return this.data.id;
  }

  /** Runs something of the extension's, so that its time and its errors are known to be its own. */
  run<T>(what: () => T): T {
    if (this.depth > 0 && currentExtension() === this) return what();
    const start = performance.now();
    this.depth++;
    mark(this);
    try {
      return running.run(this, what);
    } finally {
      this.depth--;
      mark(undefined);
      const time = performance.now() - start;
      if (this.stats) {
        this.stats.busyTime += time;
        this.stats.longest = Math.max(this.stats.longest, time);
      }
    }
  }

  /** The same for a function that is called later. Undefined stays undefined. */
  wrap<F extends (...args: never[]) => unknown>(call: F): F;
  wrap<F extends (...args: never[]) => unknown>(call: F | undefined): F | undefined;
  wrap<F extends (...args: never[]) => unknown>(call: F | undefined): F | undefined {
    return call && (((...args: never[]) => this.run(() => call(...args))) as F);
  }

  /** An event as this extension listens to it. */
  event<T>(event: vscode.Event<T>): vscode.Event<T> {
    return (listener, thisArgs, disposables) => {
      if (typeof listener !== "function") throw new Error("Illegal argument: listener must be a function");
      const registration = event((value) => {
        try {
          const result = this.run(() => listener.call(thisArgs, value));
          if ((result as unknown) instanceof Promise) (result as Promise<unknown>).catch((error: unknown) => running.run(this, () => reportError(error)));
          return result;
        } catch (error) {
          return running.run(this, () => reportError(error));
        }
      });
      const own = new Disposable(() => registration.dispose());
      if (Array.isArray(disposables)) disposables.push(own);
      return own;
    };
  }
}

/** The extensions of this window, by id and by the files that are theirs. */
export class Extensions {
  private readonly byKey = new Map<string, Extension>();
  private roots: { path: string; extension: Extension }[] = [];

  constructor(list: readonly ExtensionData[]) {
    for (const data of list) this.add(data);
  }

  get all(): Extension[] {
    return [...this.byKey.values()];
  }
  get(id: string): Extension | undefined {
    return this.byKey.get(extensionKey(id));
  }
  byIndex(index: number): Extension | undefined {
    return this.all.find((extension) => extension.index === index);
  }

  add(data: ExtensionData): Extension {
    const extension = new Extension(data);
    this.byKey.set(extension.key, extension);
    const paths = new Set([data.path]);
    try {
      // Node.js knows modules by where they really are.
      paths.add(realpathSync.native(data.path));
    } catch {
      // It is gone; starting it will say so.
    }
    // One inside another's folder comes first.
    this.roots = [...this.roots, ...[...paths].map((path) => ({ path: spelled(path) + sep, extension }))].sort((a, b) => b.path.length - a.path.length);
    return extension;
  }

  remove(id: string): void {
    const extension = this.get(id);
    if (!extension) return;
    this.byKey.delete(extension.key);
    this.roots = this.roots.filter((root) => root.extension !== extension);
  }

  /** Each with its folders, as Node.js knows them. */
  get folders(): { index: number; id: string; paths: string[] }[] {
    return this.all.map((extension) => ({ index: extension.index, id: extension.id, paths: this.roots.filter((root) => root.extension === extension).map((root) => root.path) }));
  }

  /** The extension that a file belongs to. */
  ofFile(path: string): Extension | undefined {
    const own = spelled(path);
    return this.roots.find((root) => own.startsWith(root.path))?.extension;
  }
}
