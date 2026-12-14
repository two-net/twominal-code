// Notebooks between the window and the extension host (SRS EXT-15). The
// window has the notebooks and tells the host of every change. Extensions
// read and write the files, and have the kernels.

import { effect, untracked } from "@preact/signals";
import { DisposableStore } from "../../../base/event";
import { t } from "../../../base/l10n";
import { until } from "../../../base/until";
import type { monaco } from "../../../editor-core/monaco";
import type { HostRun } from "../../../extension-host/client/hostClient";
import { packMessage, unpackMessage } from "../../../extension-host/protocol/webviews";
import type { CellData, NotebookChange, NotebookEditorData, NotebookState, WindowNotebooks } from "../../../extension-host/protocol/notebooks";
import { executeCommand } from "../../commands";
import { saveFile } from "../../editor/editorActions";
import { editors } from "../../editor/editors";
import { dropKernel, kernelOf, putKernel, setKernelHost, setPreferred, setRun } from "../../notebook/kernels";
import type { Notebook, NotebookHost } from "../../notebook/notebookFile";
import { activeNotebookView, allViews, NotebookInput, viewNamed } from "../../notebook/notebookInput";
import type { Cell, ModelChange } from "../../notebook/notebookModel";
import { notebooks, type NotebookType } from "../../notebook/notebooks";
import type { NotebookView, Reveal } from "../../notebook/notebookView";
import { rendererMessages } from "../../notebook/outputPage";
import { usedRenderers } from "../../notebook/renderers";
import { statusProviders, type CellStatusItem, type StatusProvider } from "../../notebook/statusItems";
import { editorsFor } from "../editorPoints";
import { monacoUri, type HostDocuments } from "./documents";
import { tryEditData } from "./edits";
import { groupFor } from "./editors";
import { monacoCommand } from "./languageData";

/** How long an editor may take until it is on the screen. */
const SHOW_LIMIT = 10_000;
const REASONS = { explicit: 1, delay: 2, focus: 3 } as const;

/** What the host does when a notebook is read and saved. */
export const notebookHostOf = ({ host }: HostRun): NotebookHost => ({
  read: (type, bytes) => host.notebooks.read(type, bytes),
  write: (uri) => host.notebooks.write(uri),
  prepareSave: async (notebook, reason) => {
    const edits = await host.notebooks.willSave(notebook.resource, REASONS[reason]);
    if (edits.length) await tryEditData(edits);
  },
});

/** The views that are on the screen, by group. */
const shownViews = (): { view: NotebookView; column: number }[] =>
  editors.groups.value.flatMap((group, i) => {
    const input = group.active.value?.input;
    const view = input instanceof NotebookInput ? input.view.value : undefined;
    return view ? [{ view, column: i + 1 }] : [];
  });

/** Tells the host of every notebook, and which of them editors show. */
export function followNotebooks(run: HostRun, documents: HostDocuments): void {
  const { host, store } = run;
  const { notebooks: remote } = host;
  const followed = new Map<Notebook, DisposableStore>();
  store.add({ dispose: () => followed.forEach((one) => one.dispose()) });

  const dataOf = (notebook: Notebook, cell: Cell): CellData => ({
    handle: cell.handle,
    kind: cell.kind,
    document: documents.followCell(cell, notebook.dirty),
    metadata: cell.metadata.peek(),
    outputs: cell.outputs.peek(),
    summary: cell.summary.peek(),
  });
  const changeOf = (notebook: Notebook, change: ModelChange): NotebookChange => {
    switch (change.kind) {
      case "cells":
        return { kind: "cells", start: change.start, removed: change.removed.length, added: change.added.map((cell) => dataOf(notebook, cell)) };
      case "metadata":
        return { kind: "metadata", metadata: notebook.metadata.peek() };
      case "cellMetadata":
        return { kind: "cellMetadata", cell: change.cell.handle, metadata: change.cell.metadata.peek() };
      case "summary":
        return { kind: "summary", cell: change.cell.handle, summary: change.cell.summary.peek() };
      default:
        // What the host has sent itself does not go back.
        return change.number === undefined ? { kind: "outputs", cell: change.cell.handle, outputs: change.cell.outputs.peek() } : { kind: "sent", cell: change.cell.handle, number: change.number };
    }
  };

  const follow = (notebook: Notebook): DisposableStore => {
    const own = new DisposableStore();
    const { resource } = notebook;
    remote.onOpened({ uri: resource, type: notebook.type, dirty: notebook.dirty.peek(), metadata: notebook.metadata.peek(), cells: notebook.cells.peek().map((cell) => dataOf(notebook, cell)) } satisfies NotebookState);
    void host.extensions.activateByEvent(`onNotebook:${notebook.type}`).catch(() => undefined);
    own.add(
      notebook.onDidChangeCells((changes) => {
        remote.onChanged(resource, changes.map((change) => changeOf(notebook, change)), notebook.dirty.peek());
        const now = notebook.cells.peek();
        for (const change of changes) if (change.kind === "cells") for (const cell of change.removed) if (!now.includes(cell)) documents.letGo(cell);
      }),
    );
    let first = true;
    own.add({
      dispose: effect(() => {
        const dirty = notebook.dirty.value;
        if (!first) remote.onDirty(resource, dirty);
        first = false;
      }),
    });
    own.add(notebook.onDidSave(() => remote.onSaved(resource)));
    // The kernel that it has, as long as it has it.
    let kernel: number | undefined;
    own.add({
      dispose: effect(() => {
        const next = kernelOf(notebook)?.handle;
        if (next === kernel) return;
        if (kernel !== undefined) remote.onKernel(kernel, resource, false);
        if (next !== undefined) remote.onKernel(next, resource, true);
        kernel = next;
      }),
    });
    return own;
  };

  store.add({
    dispose: effect(() => {
      const now = notebooks.all.value;
      untracked(() => {
        for (const [notebook, own] of followed) {
          if (now.includes(notebook)) continue;
          followed.delete(notebook);
          own.dispose();
          remote.onClosed(notebook.resource);
          for (const cell of notebook.cells.peek()) documents.letGo(cell);
        }
        for (const notebook of now) if (!followed.has(notebook)) followed.set(notebook, follow(notebook));
      });
    }),
  });

  // ---- Editors ----

  const views = new Map<NotebookView, () => void>();
  store.add({ dispose: () => views.forEach((stop) => stop()) });
  const followView = (view: NotebookView) => {
    const tell = <T>(read: () => T, send: (value: T) => void) => {
      let last = JSON.stringify(untracked(read));
      return effect(() => {
        const value = read();
        const text = JSON.stringify(value);
        if (text !== last) send(value);
        last = text;
      });
    };
    const stops = [tell(() => view.selections.value, (selections) => remote.onSelections(view.id, selections)), tell(() => view.visible.value, (range) => remote.onVisible(view.id, [range]))];
    return () => stops.forEach((stop) => stop());
  };
  let sent = "";
  store.add({
    dispose: effect(() => {
      const shown = shownViews();
      const active = activeNotebookView()?.id;
      untracked(() => {
        const data = shown.map(({ view, column }): NotebookEditorData => ({ id: view.id, uri: view.notebook.resource, selections: view.selections.peek(), visible: [view.visible.peek()], column }));
        const key = JSON.stringify([shown.map(({ view, column }) => [view.id, column]), active]);
        if (key !== sent) remote.onEditors(data, active);
        sent = key;
        for (const [view, stop] of views) {
          if (shown.some((one) => one.view === view)) continue;
          stop();
          views.delete(view);
        }
        for (const { view } of shown) if (!views.has(view)) views.set(view, followView(view));
      });
    }),
  });

  // ---- Renderers ----

  store.add(rendererMessages.event(({ view, renderer, message }) => remote.onRendererMessage(renderer, view.id, packMessage(message))));
  const told = new Set<string>();
  store.add({
    dispose: effect(() => {
      for (const id of usedRenderers.value) {
        if (told.has(id)) continue;
        told.add(id);
        void host.extensions.activateByEvent(`onRenderer:${id}`).catch(() => undefined);
      }
    }),
  });

  // ---- Kernels ----

  setKernelHost({
    run: (kernel, notebook, cells) => remote.run(kernel.handle, notebook.resource, cells.map(({ handle }) => handle)),
    interrupt: (kernel, notebook) => remote.interrupt(kernel.handle, notebook.resource),
    cancel: (notebook, cells) => remote.onCancelled(notebook.resource, cells.map(({ handle }) => handle)),
  });
  store.add({
    dispose: () => {
      setKernelHost(undefined);
      // Whatever ran has ended with it.
      for (const notebook of notebooks.all.peek()) for (const cell of notebook.cells.peek()) cell.run.value = undefined;
    },
  });
}

/** The type of notebook that a file is by its name. */
function typeFor(uri: monaco.Uri): string {
  const found = editorsFor(uri).find(({ notebook }) => notebook) satisfies Partial<NotebookType> | undefined;
  if (!found) throw new Error(t("No extension reads {0} as a notebook.", uri.toString(true)));
  return found.type;
}

export function notebookServices({ host, store }: HostRun): WindowNotebooks {
  store.add({ dispose: () => void (statusProviders.value = []) });
  const statusItems = (provider: number): StatusProvider["items"] => async (notebook, cell, token) => {
    const { items, kept } = await host.notebooks.statusItems(provider, notebook.resource, cell.handle, token);
    return {
      items: items.map(({ text, right, priority = 0, tooltip, label, command }): CellStatusItem => {
        const { id, arguments: args = [] } = command ? monacoCommand(command) : {};
        return { text, right, priority, tooltip, label, run: id === undefined ? undefined : () => executeCommand(id, ...args) };
      }),
      release: () => kept !== undefined && host.languages.onRelease(kept),
    };
  };
  const at = (uri: Parameters<typeof monacoUri>[0]): Notebook => {
    const notebook = notebooks.get(monacoUri(uri));
    if (!notebook) throw new Error(t("{0} is not open.", uri.toString()));
    return notebook;
  };
  const cellAt = (uri: Parameters<typeof monacoUri>[0], handle: number): [Notebook, Cell] | undefined => {
    const notebook = notebooks.get(monacoUri(uri));
    const cell = notebook?.byHandle(handle);
    return notebook && cell && [notebook, cell];
  };

  return {
    onSerializer: (type, options) => notebooks.setOptions(type, options),
    onSerializerGone: () => undefined,
    open: async (given) => {
      const uri = monacoUri(given);
      if (notebooks.get(uri)) return;
      notebooks.releaseLater(await notebooks.open(uri, typeFor(uri)));
    },
    create: async (type, content) => {
      const notebook = await notebooks.create(type, content);
      notebooks.releaseLater(notebook);
      return notebook.resource;
    },
    save: (uri) => saveFile(at(uri)),
    show: async (uri, { column, preserveFocus, preview, selections }) => {
      const notebook = at(uri);
      const fresh = new NotebookInput(notebook.type, notebook.extension, notebook.resource, notebooks.hold(notebook));
      const group = groupFor(column, (one) => !!one.find(fresh.id));
      const { input } = editors.openInput(fresh, { group, preserveFocus, preview: preview ?? false });
      if (!(input instanceof NotebookInput)) return undefined;
      const view = await input.open();
      if (!view) return undefined;
      await until(() => view.page, SHOW_LIMIT);
      if (selections) view.select(selections);
      return view.id;
    },
    onSetSelections: (editor, selections) => viewNamed(editor)?.select(selections),
    onReveal: (editor, [start], type) => {
      const view = viewNamed(editor);
      const cell = view?.notebook.cells.peek()[start];
      if (cell) view.page?.reveal(cell, type as Reveal);
    },

    onKernel: (handle, data) => putKernel(handle, data),
    onKernelGone: dropKernel,
    onAffinity: (handle, uri, preferred) => setPreferred(handle, monacoUri(uri).toString(), preferred),
    onRun: (uri, handle, state) => {
      const found = cellAt(uri, handle);
      if (found) setRun(...found, state);
    },
    output: async (uri, handle, change, number) => {
      const found = cellAt(uri, handle);
      if (found) found[0].output(found[1], change, number);
    },
    onStatusProvider: (id, type) => void (statusProviders.value = [...statusProviders.peek(), { id, type, version: 0, items: statusItems(id) }]),
    onStatusProviderGone: (id) => void (statusProviders.value = statusProviders.peek().filter((one) => one.id !== id)),
    onStatusChanged: (id) => void (statusProviders.value = statusProviders.peek().map((one) => (one.id === id ? { ...one, version: one.version + 1 } : one))),
    post: async (renderer, message, editor) => {
      const views = editor === undefined ? allViews() : [viewNamed(editor)];
      const sent = await Promise.all(views.map((view) => view?.page?.output.send(renderer, unpackMessage(message))));
      return sent.some(Boolean);
    },
  };
}
