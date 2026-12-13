// Problems that extensions find (SRS EXT-6): they keep them in collections of
// their own, the window shows them, and every extension can read them all,
// with those that the window has found.

import type * as vscode from "vscode";
import type { HostLanguages } from "../../protocol/languages";
import { asUri } from "../convert";
import { fromDiagnostic, toDiagnostic } from "../convertLanguages";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { isUri } from "./basics";
import { EventEmitter } from "./events";
import { soon } from "./observed";

/** More in one file help nobody, and cost everybody time. The worst ones are shown. */
const MAX_SHOWN = 1000;

type Entry = [vscode.Uri, readonly vscode.Diagnostic[]];

class Collection implements vscode.DiagnosticCollection {
  readonly #files = new Map<string, Entry>();
  #disposed = false;

  constructor(
    readonly name: string,
    private readonly changed: (files: readonly Entry[] | undefined, uris: readonly vscode.Uri[]) => void,
    private readonly disposed: () => void,
  ) {}

  #check(): void {
    if (this.#disposed) throw new Error("illegal state - object is disposed");
  }

  set(uriOrEntries: vscode.Uri | readonly (readonly [vscode.Uri, readonly vscode.Diagnostic[] | undefined])[] | null | undefined, diagnostics?: readonly vscode.Diagnostic[]): void {
    this.#check();
    if (!uriOrEntries) return this.clear();
    const files = new Map<string, [vscode.Uri, vscode.Diagnostic[] | undefined]>();
    if (isUri(uriOrEntries)) {
      files.set(uriOrEntries.toString(), [uriOrEntries, diagnostics && [...diagnostics]]);
    } else if (Array.isArray(uriOrEntries)) {
      // A file that comes twice gets both; undefined in between starts it anew.
      for (const [uri, found] of uriOrEntries as [vscode.Uri, readonly vscode.Diagnostic[] | undefined][]) {
        const before = files.get(uri.toString())?.[1];
        files.set(uri.toString(), [uri, found && [...(before ?? []), ...found]]);
      }
    }
    const changes: Entry[] = [];
    for (const [key, [uri, found]] of files) {
      const entry: Entry = [uri, Object.freeze(found ?? [])];
      if (found) this.#files.set(key, entry);
      else this.#files.delete(key);
      changes.push(entry);
    }
    this.changed(changes, changes.map(([uri]) => uri));
  }

  delete(uri: vscode.Uri): void {
    this.#check();
    if (this.#files.delete(uri.toString())) this.changed([[uri, []]], [uri]);
  }

  clear(): void {
    this.#check();
    const uris = [...this.#files.values()].map(([uri]) => uri);
    this.#files.clear();
    this.changed(undefined, uris);
  }

  forEach(callback: (uri: vscode.Uri, diagnostics: readonly vscode.Diagnostic[], collection: vscode.DiagnosticCollection) => unknown, thisArg?: unknown): void {
    this.#check();
    for (const [uri, diagnostics] of this) callback.call(thisArg, uri, diagnostics, this);
  }
  *[Symbol.iterator](): IterableIterator<[uri: vscode.Uri, diagnostics: readonly vscode.Diagnostic[]]> {
    this.#check();
    for (const [uri, diagnostics] of [...this.#files.values()]) yield [uri, diagnostics];
  }
  /** An empty list if there is nothing. The documentation also allows undefined, but extensions go through it without looking. */
  get(uri: vscode.Uri): readonly vscode.Diagnostic[] {
    this.#check();
    return this.#files.get(uri.toString())?.[1] ?? Object.freeze([]);
  }
  has(uri: vscode.Uri): boolean {
    this.#check();
    return this.#files.has(uri.toString());
  }

  dispose(): void {
    if (this.#disposed) return;
    this.clear();
    this.#disposed = true;
    this.#files.clear();
    this.disposed();
  }
}

export class Diagnostics {
  private readonly collections = new Map<string, Collection>();
  /** Those that the window has found itself, by file. */
  private readonly others = new Map<string, Entry>();
  private readonly emitter = new EventEmitter<vscode.DiagnosticChangeEvent>();
  private changedUris = new Map<string, vscode.Uri>();
  private last = 0;
  readonly onDidChange = this.emitter.event;

  constructor(private readonly host: Host) {}

  readonly onMarkers: HostLanguages["onMarkers"] = (files) => {
    for (const { uri, diagnostics } of files) {
      if (diagnostics.length) this.others.set(uri.toString(), [uri as vscode.Uri, diagnostics.map(toDiagnostic)]);
      else this.others.delete(uri.toString());
    }
    this.tell(files.map(({ uri }) => uri as vscode.Uri));
  };

  private readonly fire = soon(() => {
    const uris = Object.freeze([...this.changedUris.values()]);
    this.changedUris = new Map();
    this.emitter.fire(Object.freeze({ uris }));
  });
  private tell(uris: readonly vscode.Uri[]): void {
    if (!uris.length) return;
    for (const uri of uris) this.changedUris.set(uri.toString(), uri);
    this.fire();
  }

  create(extension: Extension, name?: string): vscode.DiagnosticCollection {
    const owner = `${extension.id}.${name ?? ""}#${++this.last}`;
    const { languages } = this.host.window;
    const collection = new Collection(
      name ?? "",
      (files, uris) => {
        if (files) languages.onDiagnostics(owner, files.map(([uri, diagnostics]) => ({ uri, diagnostics: worst(diagnostics).flatMap((one) => fromDiagnostic(one) ?? []) })));
        else if (uris.length) languages.onDiagnostics(owner, undefined);
        this.tell(uris);
      },
      () => this.collections.delete(owner),
    );
    this.collections.set(owner, collection);
    return collection;
  }

  of(uri: vscode.Uri): vscode.Diagnostic[] {
    const own = [...this.collections.values()].flatMap((collection) => collection.get(uri));
    return [...own, ...(this.others.get(uri.toString())?.[1] ?? [])];
  }

  get all(): [vscode.Uri, vscode.Diagnostic[]][] {
    const uris = new Map<string, vscode.Uri>();
    for (const collection of this.collections.values()) for (const [uri] of collection) uris.set(uri.toString(), uri);
    for (const [key, [uri]] of this.others) uris.set(key, uri);
    return [...uris.values()].map((uri) => [uri, this.of(uri)]);
  }

  get(uri?: vscode.Uri): vscode.Diagnostic[] | [vscode.Uri, vscode.Diagnostic[]][] {
    return uri ? this.of(asUri(uri)) : this.all;
  }
}

function worst(diagnostics: readonly vscode.Diagnostic[]): readonly vscode.Diagnostic[] {
  if (diagnostics.length <= MAX_SHOWN) return diagnostics;
  return [...diagnostics].sort((a, b) => a.severity - b.severity).slice(0, MAX_SHOWN);
}
