// The editor of a notebook as a tab (SRS EXT-15): it opens the notebook,
// keeps it as long as the tab is there, and comes back with the window.

import { effect, signal, untracked } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { until } from "../../base/until";
import { monaco } from "../../editor-core/monaco";
import { errorMessage } from "../../platform/ipc";
import { otherDocuments } from "../editor/documents";
import { editors, OWN_EDITOR, registerEditorType, setPlaceOpener, type CustomInput, type EditorEntry, type OpenOptions } from "../editor/editors";
import { Notebook, NOTEBOOK_EDITOR, type SavedNotebookEditor } from "./notebookFile";
import { NotebookEditor } from "./NotebookEditor";
import { notebooks, notebookTypes } from "./notebooks";
import { CELL_SCHEME } from "./notebookModel";
import { NotebookView, REVEAL } from "./notebookView";

/** How long the text of a cell may take until it is on the screen. */
const EDITOR_LIMIT = 2000;

const all = new Set<NotebookInput>();

export class NotebookInput implements CustomInput {
  readonly kind = "custom";
  readonly id: string;
  /** The `activeEditor` context key, as in VS Code. */
  readonly type = "workbench.editor.notebook";
  readonly context;
  /** Frames load again if they are taken off the page, so it stays there while the tab does. */
  readonly keepMounted = true;
  readonly view = signal<NotebookView | undefined>(undefined);
  /** Why there is no notebook. */
  readonly problem = signal<string | undefined>(undefined);
  private opening: Promise<NotebookView | undefined> | undefined;
  private disposed = false;
  private wantsFocus = false;
  private stop: (() => void) | undefined;

  constructor(
    readonly editorType: string,
    private readonly extension: string,
    readonly resource: monaco.Uri,
    /** Opened before, and held for this editor. */
    notebook?: Notebook,
  ) {
    this.id = Notebook.keyOf(editorType, resource);
    this.context = { activeNotebookType: editorType };
    all.add(this);
    if (notebook) this.show(notebook);
  }

  get title(): string {
    return basename(this.resource.path);
  }
  get icon() {
    return { path: this.resource.path };
  }
  get document(): Notebook | undefined {
    return this.view.value?.notebook;
  }

  private show(notebook: Notebook): NotebookView {
    const view = (this.view.value = new NotebookView(notebook));
    if (this.wantsFocus) view.takeFocus();
    // With changes, it is not only a preview.
    this.stop = effect(() => {
      if (!notebook.dirty.value) return;
      untracked(() => {
        for (const group of editors.groups.peek()) for (const entry of group.editors.peek()) if (entry.input === this) editors.pin(group, entry);
      });
    });
    return view;
  }

  /** Opens the notebook, once. Undefined if that failed or nobody wants it any more. */
  open(): Promise<NotebookView | undefined> {
    const known = this.view.peek();
    if (known) return Promise.resolve(known);
    this.opening ??= this.load().finally(() => (this.opening = undefined));
    return this.opening;
  }
  private async load(): Promise<NotebookView | undefined> {
    this.problem.value = undefined;
    try {
      const notebook = await notebooks.open(this.resource, this.editorType);
      if (!this.disposed) return this.show(notebook);
      notebooks.release(notebook);
    } catch (error) {
      this.problem.value = errorMessage(error);
    }
    return undefined;
  }

  render(): ComponentChildren {
    return <NotebookEditor input={this} />;
  }
  focus(): void {
    this.wantsFocus = true;
    this.view.peek()?.takeFocus();
  }
  codeEditor(): monaco.editor.ICodeEditor | undefined {
    const view = this.view.value;
    return view?.mode.value === "edit" ? view.editorOf(view.focused.value) : undefined;
  }
  /** That of the cell with the focus, also while nobody types there. For extensions it is the active one. */
  focusedEditor(): monaco.editor.ICodeEditor | undefined {
    const view = this.view.value;
    return view?.editorOf(view.focused.value);
  }
  codeEditors(): monaco.editor.ICodeEditor[] {
    return [...(this.view.value?.editors.value.values() ?? [])];
  }

  /** Its file in the app's own editor, in its place. */
  async useOwnEditor(): Promise<void> {
    for (const group of editors.groups.peek()) {
      const entry = group.editors.peek().find(({ input }) => input === this);
      if (entry && this.resource.scheme === "file") editors.replace(group, entry, await editors.inputFor(this.resource.fsPath, { type: OWN_EDITOR }));
    }
  }

  copy(): NotebookInput {
    const notebook = this.document;
    return new NotebookInput(this.editorType, this.extension, this.resource, notebook && notebooks.hold(notebook));
  }
  async moved(to: monaco.Uri, saved: boolean): Promise<NotebookInput> {
    const notebook = this.document;
    if (!notebook || saved || !notebook.dirty.peek()) return new NotebookInput(this.editorType, this.extension, to);
    return new NotebookInput(this.editorType, this.extension, to, await notebooks.moved(notebook, to));
  }
  save(): { type: string; data: unknown } {
    return { type: NOTEBOOK_EDITOR, data: { type: this.editorType, extension: this.extension, resource: this.resource.toString() } satisfies SavedNotebookEditor };
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    all.delete(this);
    this.stop?.();
    const view = this.view.peek();
    if (!view) return;
    view.dispose();
    notebooks.release(view.notebook);
  }
}

export const allViews = (): NotebookView[] => [...all].flatMap(({ view }) => view.peek() ?? []);
/** The view with an id, for extensions. */
export const viewNamed = (id: string): NotebookView | undefined => allViews().find((view) => view.id === id);
export const viewsOf = (notebook: Notebook): NotebookView[] => allViews().filter((view) => view.notebook === notebook);
/** The view in the active editor, if that shows a notebook. */
export function activeNotebookView(): NotebookView | undefined {
  const input = editors.activeEntry.value?.input;
  return input instanceof NotebookInput ? input.view.value : undefined;
}

/** Goes to a cell, with the cursor in its text. */
async function openCell(address: monaco.Uri, options: OpenOptions): Promise<EditorEntry> {
  const uri = address.with({ fragment: address.fragment.replace(/\?.*$/, "") });
  const found = notebooks.withCell(monaco.editor.getModel(uri));
  if (!found) throw new Error(t("The cell is not there any more."));
  const { notebook, cell } = found;
  // Links in errors name a line behind the cell.
  const line = Number(/\?line=(\d+)$/.exec(address.fragment)?.[1]);
  const { selection = line ? new monaco.Range(line, 1, line, 1) : undefined, ...rest } = options;
  const entry = editors.openInput(new NotebookInput(notebook.type, notebook.extension, notebook.resource, notebooks.hold(notebook)), rest);
  const view = entry.input instanceof NotebookInput ? await entry.input.open() : undefined;
  view?.focus(cell, { mode: "edit", reveal: REVEAL.centerIfOutside });
  const editor = view && (await until(() => view.editorOf(cell), EDITOR_LIMIT));
  if (editor && selection) {
    editor.setSelection(selection);
    editor.revealRangeInCenterIfOutsideViewport(selection);
  }
  if (!options.preserveFocus) editor?.focus();
  return entry;
}

export function startNotebookInputs(): void {
  setPlaceOpener(CELL_SCHEME, openCell);
  registerEditorType(NOTEBOOK_EDITOR, async (saved) => {
    const { type, extension, resource } = saved as SavedNotebookEditor;
    const uri = monaco.Uri.parse(resource);
    const unsaved = otherDocuments.hasBackup(Notebook.keyOf(type, uri));
    // Without its extension, the file is still a text. What was not saved stays kept.
    if (!notebookTypes.peek().some((one) => one.type === type)) return uri.scheme === "file" ? editors.inputFor(uri.fsPath, { type: OWN_EDITOR }) : undefined;
    if (uri.scheme === "file" && !unsaved) await editors.check(uri.fsPath);
    // A new one that was empty.
    if (uri.scheme === "untitled" && !unsaved) return undefined;
    const input = new NotebookInput(type, extension, uri);
    // What was not saved is known at once, so that nobody closes it by mistake.
    if (unsaved) await input.open();
    return input;
  });
}
