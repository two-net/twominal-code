// An open notebook with its file (SRS EXT-15): reading, saving with a check
// that nobody else has changed the file, and a copy of what is not saved
// yet. An extension knows how the file is written (its serializer). The
// copy is in a form of our own, so it is there before any extension runs.

import { signal } from "@preact/signals";
import { Emitter } from "../../base/event";
import { t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { resources, type Store, type Version } from "../../editor-core/resources";
import type { SaveReason } from "../../editor-core/saveFlow";
import type { HostNotebooks, NotebookContent, Output } from "../../extension-host/protocol/notebooks";
import { errorMessage, isPlatformError } from "../../platform/ipc";
import { NewerOnDiskError, otherDocuments, type DocumentBackup, type OtherDocument } from "../editor/documents";
import { mainLog } from "../output/output";
import { NotebookModel } from "./notebookModel";

/** What the extension host does for notebooks, once it is there. Fails if it does not run. */
export interface NotebookHost extends Pick<HostNotebooks, "read" | "write"> {
  /** Lets extensions change it before it is saved. */
  prepareSave(notebook: Notebook, reason: SaveReason): Promise<void>;
}
let findHost: () => Promise<NotebookHost | undefined> = async () => undefined;
export function setNotebookHost(find: typeof findHost): void {
  findHost = find;
}
export async function notebookHost(): Promise<NotebookHost> {
  const host = await findHost();
  if (!host) throw new Error(t("Extensions do not run now, and one of them is needed for notebooks of this type."));
  return host;
}

/** An editor of this kind brings a notebook back. */
export const NOTEBOOK_EDITOR = "notebookEditor";
/** What a saved layout has of a notebook's editor. */
export interface SavedNotebookEditor {
  type: string;
  extension: string;
  resource: string;
  view?: unknown;
}

// ---- The copy of what is not saved ----

const encode = (bytes: Uint8Array): string => {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
};
const decode = (text: string): Uint8Array => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

interface Kept {
  /** The file that the changes were made to. */
  version?: Version;
  notebook: NotebookContent;
}
/** The bytes of outputs as text. */
export const packNotebook = (kept: Kept): string => JSON.stringify(kept, (key, value: unknown) => (key === "data" && value instanceof Uint8Array ? encode(value) : value));
export function unpackNotebook(text: string): Kept {
  const { version, notebook } = JSON.parse(text) as Kept;
  const outputs = (list: readonly Output[]): Output[] => list.map((output) => ({ ...output, items: output.items.map(({ mime, data }) => ({ mime, data: decode(data as unknown as string) })) }));
  return { version, notebook: { ...notebook, cells: notebook.cells.map((cell) => ({ ...cell, outputs: outputs(cell.outputs) })) } };
}

const sameVersion = (a: Version | undefined, b: Version | undefined) => a?.mtime === b?.mtime && a?.size === b?.size;

export class Notebook extends NotebookModel implements OtherDocument {
  static readonly keyOf = (type: string, resource: monaco.Uri): string => `notebook:${type}:${resource.toString()}`;

  readonly key: string;
  readonly name;
  readonly path: string | undefined;
  readonly isUntitled: boolean;
  /** The file was deleted while it was open. */
  readonly orphaned = signal(false);
  private readonly saveEmitter = new Emitter<void>();
  readonly onDidSave = this.saveEmitter.event;
  private saving: Promise<void> | undefined;

  private constructor(
    resource: monaco.Uri,
    type: string,
    /** Whose type of notebook it is. */
    readonly extension: string,
    content: NotebookContent,
    private version: Version | undefined,
  ) {
    super(resource, type, content);
    this.key = Notebook.keyOf(type, resource);
    this.name = signal(basename(resource.path));
    this.path = resource.scheme === "file" ? resource.fsPath : undefined;
    this.isUntitled = resource.scheme === "untitled";
  }

  static async load(resource: monaco.Uri, type: string, extension: string): Promise<Notebook> {
    const store = await resources.store(resource);
    const { bytes, version } = await store.read();
    const host = await notebookHost();
    return new Notebook(resource, type, extension, await host.read(type, bytes), version);
  }
  static async untitled(resource: monaco.Uri, type: string, extension: string, content?: NotebookContent): Promise<Notebook> {
    const notebook = new Notebook(resource, type, extension, content ?? (await (await notebookHost()).read(type, new Uint8Array())), undefined);
    // What somebody has put in would be lost.
    if (content) notebook.markUnsaved();
    return notebook;
  }
  static fromBackup(resource: monaco.Uri, type: string, extension: string, backup: string): Notebook {
    const { version, notebook: content } = unpackNotebook(backup);
    const notebook = new Notebook(resource, type, extension, content, version);
    notebook.markUnsaved();
    return notebook;
  }

  private store(): Promise<Store> {
    return resources.store(this.resource);
  }

  // ---- Saving ----

  /** One at a time. A later one has what came in the meantime. */
  save(options: { reason?: SaveReason; overwrite?: boolean } = {}): Promise<void> {
    const saving = (this.saving ?? Promise.resolve()).catch(() => undefined).then(() => this.write(options));
    this.saving = saving;
    const done = () => {
      if (this.saving === saving) this.saving = undefined;
    };
    saving.then(done, done);
    return saving;
  }

  private async write({ reason = "explicit", overwrite }: { reason?: SaveReason; overwrite?: boolean }): Promise<void> {
    const host = await notebookHost();
    await host.prepareSave(this, reason).catch((error: unknown) => mainLog.warn(`Extensions could not prepare ${this.name.peek()} for saving: ${errorMessage(error)}`));
    // The host has every change that was made until now.
    const state = this.state;
    const bytes = await host.write(this.resource);
    // Writing can end in the middle.
    await otherDocuments.ensure(this);
    try {
      const create = this.orphaned.peek();
      this.version = await (await this.store()).write(bytes, { expect: overwrite || create ? undefined : this.version, create });
    } catch (error) {
      if (isPlatformError(error, "ECONFLICT")) throw new NewerOnDiskError(this.name.peek());
      throw error;
    }
    this.orphaned.value = false;
    this.markSaved(state);
    this.saveEmitter.fire();
  }

  async saveAs(target: string): Promise<void> {
    const host = await notebookHost();
    await host.prepareSave(this, "explicit").catch(() => undefined);
    const bytes = await host.write(this.resource);
    await (await resources.store(monaco.Uri.file(target))).write(bytes, { create: true });
  }

  async revert(): Promise<void> {
    if (this.isUntitled) return this.update(await (await notebookHost()).read(this.type, new Uint8Array()));
    try {
      await this.reload();
    } catch (error) {
      if (!isPlatformError(error, "ENOENT")) throw error;
      this.orphaned.value = true;
      this.markSaved();
    }
  }

  private async reload(): Promise<void> {
    const { bytes, version } = await (await this.store()).read();
    const content = await (await notebookHost()).read(this.type, bytes);
    this.version = version;
    this.orphaned.value = false;
    this.update(content);
  }

  /** Another program may have written the file, or taken it away. With changes of its own it stays, and saving tells of the conflict. */
  async diskChanged(): Promise<void> {
    if (this.isUntitled || this.saving) return;
    const now = await this.store().then((store) => store.stat()).catch(() => undefined);
    if (!now) return void (this.orphaned.value = true);
    this.orphaned.value = false;
    if (sameVersion(now, this.version) || this.saving || this.dirty.peek()) return;
    await this.reload().catch((error: unknown) => mainLog.warn(`Cannot read ${this.name.peek()} again: ${errorMessage(error)}`));
  }

  // ---- Keeping it safe ----

  async backup(): Promise<DocumentBackup> {
    const { type, extension, resource } = this;
    return {
      id: "",
      editor: { type: NOTEBOOK_EDITOR, data: { type, extension, resource: resource.toString() } satisfies SavedNotebookEditor },
      content: packNotebook({ version: this.version, notebook: this.content }),
    };
  }
  hasBackup(): void {}
}
