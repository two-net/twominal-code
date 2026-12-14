// Editors that extensions have for files (custom editors, SRS EXT-9). A
// document that is no text lives here, with what can be undone in it; the
// window asks for it to be saved, undone or kept safe.

import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join, sep } from "node:path";
import type * as vscode from "vscode";
import type { CustomDocumentState, CustomEditorKind, HostCustomEditors } from "../../protocol/customEditors";
import { storageFolder } from "../context";
import { asUri, tokenFor } from "../convert";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { Uri } from "./basics";
import type { Documents } from "./documents";
import { Disposable, reportError } from "./events";
import { optionsOf, type Webviews } from "./webviews";

type AnyProvider = vscode.CustomTextEditorProvider | vscode.CustomReadonlyEditorProvider | vscode.CustomEditorProvider;
interface Registered {
  extension: Extension;
  kind: CustomEditorKind;
  provider: AnyProvider;
}

/** Backups that are being deleted, which ends before the host does. */
const deleting = new Set<Promise<void>>();
export async function flushBackups(): Promise<void> {
  await Promise.all(deleting);
}

/** A document of an extension. */
export class CustomDocument {
  /** What was done, oldest first. */
  private edits: vscode.CustomDocumentEditEvent[] = [];
  /** How many of them hold now. */
  private at = 0;
  /** How many of them the file has; undefined once those are gone. */
  private saved: number | undefined = 0;
  /** A change that cannot be undone. */
  private changed = false;
  /** Oldest first. Usually one; the window needs the one before until it knows of the other. */
  private backups: { delete(): unknown }[] = [];

  constructor(
    readonly extension: Extension,
    readonly provider: vscode.CustomReadonlyEditorProvider,
    readonly document: vscode.CustomDocument,
    private readonly tell: (state: CustomDocumentState) => void,
    /** Where its backups go. */
    private readonly folder: string,
    /** It comes from this backup, so it has changes that the file has not. */
    restoredFrom: string | undefined,
  ) {
    if (restoredFrom === undefined) return;
    this.changed = true;
    this.backups.push({ delete: () => this.remove(restoredFrom) });
  }

  /** The extension knows its backups only as long as it runs. Those from before are files where we told it to put them. */
  private remove(id: string): Promise<void> | undefined {
    const path = id.startsWith("file:") ? Uri.parse(id).fsPath : id;
    return path.startsWith(this.folder + sep) && !path.includes("..") ? rm(path, { recursive: true, force: true }) : undefined;
  }

  get state(): CustomDocumentState {
    return { dirty: this.changed || this.at !== this.saved, canUndo: this.at > 0, canRedo: this.at < this.edits.length };
  }

  private editable(): vscode.CustomEditorProvider {
    if (!("saveCustomDocument" in this.provider)) throw new Error("This editor only shows the file.");
    return this.provider as vscode.CustomEditorProvider;
  }

  add(event: vscode.CustomDocumentEditEvent | vscode.CustomDocumentContentChangeEvent): void {
    if ("undo" in event && "redo" in event) {
      if (this.saved !== undefined && this.saved > this.at) this.saved = undefined;
      this.edits = [...this.edits.slice(0, this.at), event];
      this.at++;
    } else this.changed = true;
    this.tell(this.state);
  }

  async undo(): Promise<void> {
    if (this.at === 0) return;
    const edit = this.edits[--this.at]!;
    await this.extension.run(() => edit.undo());
    this.tell(this.state);
  }
  async redo(): Promise<void> {
    if (this.at === this.edits.length) return;
    const edit = this.edits[this.at++]!;
    await this.extension.run(() => edit.redo());
    this.tell(this.state);
  }

  async save(cancel: vscode.CancellationToken): Promise<void> {
    const { at } = this;
    await this.extension.run(() => this.editable().saveCustomDocument(this.document, cancel));
    this.isSaved(at);
  }
  async saveAs(to: vscode.Uri, cancel: vscode.CancellationToken): Promise<void> {
    await this.extension.run(() => this.editable().saveCustomDocumentAs(this.document, to, cancel));
  }
  async revert(cancel: vscode.CancellationToken): Promise<void> {
    await this.extension.run(() => this.editable().revertCustomDocument(this.document, cancel));
    this.edits = [];
    this.at = 0;
    this.isSaved(0);
  }
  private isSaved(at: number): void {
    this.saved = at;
    this.changed = false;
    this.tell(this.state);
    this.dropBackups(0);
  }

  async keepSafe(cancel: vscode.CancellationToken): Promise<string> {
    await mkdir(this.folder, { recursive: true });
    const destination = Uri.file(join(this.folder, randomUUID()));
    const backup = await this.extension.run(() => this.editable().backupCustomDocument(this.document, { destination }, cancel));
    this.backups.push(backup);
    return String(backup.id);
  }
  /** All but the last `left`. */
  dropBackups(left: number): void {
    const gone = this.backups.splice(0, Math.max(0, this.backups.length - left));
    for (const backup of gone) {
      const done: Promise<void> = (async () => void (await this.extension.run(() => backup.delete())))()
        .catch(reportError)
        .finally(() => deleting.delete(done));
      deleting.add(done);
    }
  }

  /** The window has no editor for it. Its changes are saved by then, or dropped, or in the backup that is kept. */
  dispose(keepBackup: boolean): void {
    this.dropBackups(keepBackup ? 1 : 0);
    void (async () => this.extension.run(() => this.document.dispose()))().catch(reportError);
  }
}

export class CustomEditors {
  private readonly providers = new Map<string, Registered>();
  /** By the editor's type and the address. */
  private readonly documents = new Map<string, Promise<CustomDocument>>();

  constructor(
    private readonly host: Host,
    private readonly texts: Documents,
    private readonly webviews: Webviews,
  ) {}

  register(extension: Extension, viewType: string, provider: AnyProvider, options: { webviewOptions?: vscode.WebviewPanelOptions; supportsMultipleEditorsPerDocument?: boolean } = {}): Disposable {
    if (this.providers.has(viewType)) throw new Error(`Provider for '${viewType}' already registered`);
    const kind: CustomEditorKind = "resolveCustomTextEditor" in provider ? "text" : "onDidChangeCustomDocument" in provider ? "editable" : "readonly";
    const entry: Registered = { extension, kind, provider };
    this.providers.set(viewType, entry);
    const changes = extension.run(() => (kind === "editable" ? (provider as vscode.CustomEditorProvider).onDidChangeCustomDocument((event: vscode.CustomDocumentEditEvent | vscode.CustomDocumentContentChangeEvent) => void this.changed(viewType, event)) : undefined));
    const { customEditors } = this.host.window;
    customEditors.onProvider(viewType, extension.id, {
      kind,
      retain: !!options.webviewOptions?.retainContextWhenHidden,
      find: !!options.webviewOptions?.enableFindWidget,
      multiple: !!options.supportsMultipleEditorsPerDocument,
    });
    return new Disposable(() => {
      if (this.providers.get(viewType) !== entry) return;
      this.providers.delete(viewType);
      changes?.dispose();
      customEditors.onProviderGone(viewType);
    });
  }

  private async changed(viewType: string, event: vscode.CustomDocumentEditEvent | vscode.CustomDocumentContentChangeEvent): Promise<void> {
    for (const [key, opening] of this.documents) {
      if (!key.startsWith(`${viewType}\n`)) continue;
      const one = await opening.catch(() => undefined);
      if (one?.document === event.document) return one.add(event);
    }
  }

  private provider(viewType: string): Registered {
    const found = this.providers.get(viewType);
    if (!found) throw new Error(`No extension has the editor '${viewType}'.`);
    return found;
  }
  private document(viewType: string, uri: unknown): Promise<CustomDocument> {
    const found = this.documents.get(keyOf(viewType, asUri(uri)));
    if (!found) throw new Error("This document is not open.");
    return found;
  }

  readonly service: HostCustomEditors = {
    open: async (viewType, address, { backup, untitled }, cancel) => {
      const uri = asUri(address);
      const key = keyOf(viewType, uri);
      const { extension, provider } = this.provider(viewType);
      if (this.documents.has(key)) return void (await this.documents.get(key));
      const opening = (async () => {
        const readonly = provider as vscode.CustomReadonlyEditorProvider;
        const document = await extension.run(() => readonly.openCustomDocument(uri, { backupId: backup, untitledDocumentData: untitled }, tokenFor(cancel)));
        return new CustomDocument(extension, readonly, document, (state) => this.host.window.customEditors.onDocument(viewType, uri, state), join(storageFolder(this.host, extension.data.id), "backups"), backup);
      })();
      this.documents.set(key, opening);
      try {
        const opened = await opening;
        if (backup !== undefined) this.host.window.customEditors.onDocument(viewType, uri, opened.state);
      } catch (error) {
        this.documents.delete(key);
        throw error;
      }
    },
    resolve: async (viewType, address, token, data, options, state, cancel) => {
      const uri = asUri(address);
      const { extension, kind, provider } = this.provider(viewType);
      const shown = this.webviews.add(token, extension, data, optionsOf(options), state);
      const { panel } = shown;
      // The editor may close before its document is there. The extension would not hear of that any more.
      if (kind === "text") {
        const document = await this.texts.open(uri);
        if (shown.isGone) return;
        await extension.run(() => (provider as vscode.CustomTextEditorProvider).resolveCustomTextEditor(document, panel, tokenFor(cancel)));
        return;
      }
      const { document } = await this.document(viewType, uri);
      if (shown.isGone) return;
      await extension.run(() => (provider as vscode.CustomReadonlyEditorProvider).resolveCustomEditor(document, panel, tokenFor(cancel)));
    },
    onClosed: (viewType, address, keepBackup) => {
      const key = keyOf(viewType, asUri(address));
      const closing = this.documents.get(key);
      this.documents.delete(key);
      void closing?.then((one) => one.dispose(keepBackup), () => undefined);
    },
    undo: async (viewType, uri) => (await this.document(viewType, uri)).undo(),
    redo: async (viewType, uri) => (await this.document(viewType, uri)).redo(),
    save: async (viewType, uri, cancel) => (await this.document(viewType, uri)).save(tokenFor(cancel)),
    saveAs: async (viewType, uri, to, cancel) => (await this.document(viewType, uri)).saveAs(asUri(to), tokenFor(cancel)),
    revert: async (viewType, uri, cancel) => (await this.document(viewType, uri)).revert(tokenFor(cancel)),
    backup: async (viewType, uri, cancel) => (await this.document(viewType, uri)).keepSafe(tokenFor(cancel)),
    onBackedUp: (viewType, uri) => void this.documents.get(keyOf(viewType, asUri(uri)))?.then((one) => one.dropBackups(1), () => undefined),
  };
}

const keyOf = (viewType: string, uri: vscode.Uri) => `${viewType}\n${uri.toString()}`;
