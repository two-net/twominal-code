// The notebooks that are open in this window (SRS EXT-15), whoever shows
// them: an editor, or an extension that only works with one.

import { signal } from "@preact/signals";
import type { Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import { isEqualOrParent } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { resources } from "../../editor-core/resources";
import { freeName, textFiles } from "../../editor-core/textFiles";
import type { ContentOptions, NotebookContent } from "../../extension-host/protocol/notebooks";
import { otherDocuments } from "../editor/documents";
import { Notebook } from "./notebookFile";
import type { Cell } from "./notebookModel";

/** How long a notebook that only an extension opened stays. */
const KEEP_TIME = 3 * 60_000;

/** A kind of notebook, from the manifest of the extension that reads and writes it. */
export interface NotebookType {
  type: string;
  name: string;
  extension: string;
  /** Names of files, such as "*.ipynb". */
  patterns: readonly string[];
  excludes: readonly string[];
}
export const notebookTypes = signal<readonly NotebookType[]>([]);
export function typeNamed(type: string): NotebookType {
  const found = notebookTypes.peek().find((one) => one.type === type);
  if (!found) throw new Error(t("There is no type of notebook '{0}'.", type));
  return found;
}

class Notebooks {
  readonly all = signal<readonly Notebook[]>([]);
  private readonly loading = new Map<string, Promise<Notebook>>();
  private readonly held = new Map<Notebook, { count: number; care: Disposable }>();
  /** What goes into the files of each type, as their serializers say. */
  private readonly options = new Map<string, ContentOptions>();

  constructor() {
    textFiles.onDidChangeDisk((changes) => {
      for (const notebook of this.all.peek()) if (notebook.path !== undefined && changes.some(({ path }) => isEqualOrParent(notebook.path!, path))) void notebook.diskChanged();
    });
    resources.onDidChange((uris) => {
      for (const uri of uris) for (const notebook of this.all.peek()) if (notebook.resource.toString() === uri.toString()) void notebook.diskChanged();
    });
  }

  get(uri: { toString(): string }): Notebook | undefined {
    const address = uri.toString();
    return this.all.peek().find(({ resource }) => resource.toString() === address);
  }
  /** The notebook that a text is a cell of. */
  withCell(model: monaco.editor.ITextModel | null | undefined): { notebook: Notebook; cell: Cell } | undefined {
    if (!model) return undefined;
    for (const notebook of this.all.value) {
      const cell = notebook.cells.value.find((one) => one.model === model);
      if (cell) return { notebook, cell };
    }
    return undefined;
  }

  /** Opens a notebook for whoever releases it later. What an earlier run kept of it comes first. */
  async open(resource: monaco.Uri, type: string): Promise<Notebook> {
    const key = Notebook.keyOf(type, resource);
    const known = this.all.peek().find((one) => one.key === key);
    if (known) return this.hold(known);
    let loading = this.loading.get(key);
    if (!loading) {
      const { extension } = typeNamed(type);
      const backup = otherDocuments.takeBackup(key)?.content;
      loading = (backup ? Promise.resolve(Notebook.fromBackup(resource, type, extension, backup)) : resource.scheme === "untitled" ? Notebook.untitled(resource, type, extension) : Notebook.load(resource, type, extension)).then((notebook) => this.add(notebook));
      this.loading.set(key, loading);
      const done = () => this.loading.delete(key);
      loading.then(done, done);
    }
    return this.hold(await loading);
  }

  /** A new one without a file. */
  async create(type: string, content?: NotebookContent): Promise<Notebook> {
    const { extension, patterns } = typeNamed(type);
    const ending = /^\*(\.[^*?{[]+)$/.exec(patterns[0] ?? "")?.[1] ?? "";
    const taken = [...this.all.peek().map(({ resource }) => resource), ...textFiles.files.peek().map(({ resource }) => resource)].filter(({ scheme }) => scheme === "untitled").map(({ path }) => path);
    const notebook = await Notebook.untitled(monaco.Uri.from({ scheme: "untitled", path: freeName(taken, ending) }), type, extension, content);
    return this.hold(this.add(notebook));
  }

  /** The file went to another place, with what is not saved. */
  async moved(from: Notebook, to: monaco.Uri): Promise<Notebook> {
    const known = this.all.peek().find((one) => one.key === Notebook.keyOf(from.type, to));
    if (known) return this.hold(known);
    const { content = "" } = await from.backup();
    return this.hold(this.add(Notebook.fromBackup(to, from.type, from.extension, content)));
  }

  private add(notebook: Notebook): Notebook {
    notebook.options.value = this.options.get(notebook.type) ?? {};
    this.held.set(notebook, { count: 0, care: otherDocuments.add(notebook) });
    this.all.value = [...this.all.peek(), notebook];
    return notebook;
  }

  hold(notebook: Notebook): Notebook {
    this.held.get(notebook)!.count++;
    return notebook;
  }
  release(notebook: Notebook): void {
    const held = this.held.get(notebook);
    if (!held || --held.count > 0) return;
    this.held.delete(notebook);
    this.all.value = this.all.peek().filter((one) => one !== notebook);
    held.care.dispose();
    notebook.dispose();
  }
  /** For one that nothing shows. With unsaved changes it stays until something does. */
  releaseLater(notebook: Notebook): void {
    const release = () => (notebook.dirty.peek() ? void setTimeout(release, KEEP_TIME) : this.release(notebook));
    setTimeout(release, KEEP_TIME);
  }

  setOptions(type: string, options: ContentOptions): void {
    this.options.set(type, options);
    for (const notebook of this.all.peek()) if (notebook.type === type) notebook.options.value = options;
  }
}

export const notebooks = new Notebooks();
