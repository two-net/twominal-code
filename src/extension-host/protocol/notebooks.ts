// Notebooks (SRS EXT-15): what the window and the extension host tell each
// other. The window has the notebooks that are open, and the host a copy of
// each, as with texts. Extensions read and write the files (serializers) and
// run the cells (kernels, "controllers" in the API).
//
// What a kernel puts out can be large and come in small pieces. It goes to
// the window once, with a number, and the window answers with that number
// when it has taken it in. The host then does the same with its copy.

import type { Token } from "./rpc";
import type { CommandData } from "./languages";
import type { DocumentData, EditData, EditMetadata, UriLike } from "./services";
import type { PageMessage } from "./webviews";

/** The API's numbers. */
export const MARKUP = 1;
export const CODE = 2;
export type CellKind = typeof MARKUP | typeof CODE;

export type Metadata = Readonly<Record<string, unknown>>;

export interface OutputItem {
  mime: string;
  data: Uint8Array;
}
/** One result, in one or more forms. */
export interface Output {
  id: string;
  items: readonly OutputItem[];
  metadata?: Metadata;
}

/** How the last run of a cell went. */
export interface Summary {
  executionOrder?: number;
  success?: boolean;
  timing?: { startTime: number; endTime: number };
}

/** A cell that is not in an open notebook yet, or as a file has it. */
export interface CellContent {
  kind: CellKind;
  text: string;
  language: string;
  metadata?: Metadata;
  outputs: readonly Output[];
  summary?: Summary;
}
export interface NotebookContent {
  cells: CellContent[];
  metadata?: Metadata;
}

/** A cell of an open notebook. Its text is a document like others. */
export interface CellData {
  /** Its number in the window, which it keeps wherever it goes. */
  handle: number;
  kind: CellKind;
  document: DocumentData;
  metadata?: Metadata;
  outputs: readonly Output[];
  summary?: Summary;
}
export interface NotebookState {
  uri: UriLike;
  type: string;
  dirty: boolean;
  metadata?: Metadata;
  cells: CellData[];
}

export type NotebookChange =
  | { kind: "cells"; start: number; removed: number; added: CellData[] }
  | { kind: "metadata"; metadata: Metadata | undefined }
  | { kind: "cellMetadata"; cell: number; metadata: Metadata | undefined }
  | { kind: "outputs"; cell: number; outputs: readonly Output[] }
  /** What the host has sent under this number. */
  | { kind: "sent"; cell: number; number: number }
  | { kind: "summary"; cell: number; summary: Summary | undefined };

/** What an extension wants changed. */
export type NotebookEditData =
  | { kind: "cells"; start: number; remove: number; cells: CellContent[] }
  | { kind: "cellMetadata"; index: number; metadata: Metadata }
  | { kind: "metadata"; metadata: Metadata };
export interface NotebookEditEntry {
  kind: "notebook";
  uri: UriLike;
  edit: NotebookEditData;
  metadata?: EditMetadata;
}

// ---- Outputs ----

export type OutputChange =
  | { kind: "replace"; outputs: readonly Output[] }
  | { kind: "append"; outputs: readonly Output[] }
  | { kind: "replaceItems"; output: string; items: readonly OutputItem[] }
  | { kind: "appendItems"; output: string; items: readonly OutputItem[] };

/** What a program prints. More of it goes on where the last piece ended. */
const STREAMS = new Set(["application/vnd.code.notebook.stdout", "application/vnd.code.notebook.stderr", "application/x.notebook.stdout", "application/x.notebook.stderr", "application/x.notebook.stream"]);
export const isStream = (mime: string): boolean => STREAMS.has(mime);

function join(a: Uint8Array, b: Uint8Array): Uint8Array {
  const all = new Uint8Array(a.length + b.length);
  all.set(a);
  all.set(b, a.length);
  return all;
}

/** An output has each of its forms once, so pieces of a stream become one. */
export function mergeItems(items: readonly OutputItem[]): OutputItem[] {
  const found: OutputItem[] = [];
  for (const item of items) {
    const last = found.at(-1);
    if (last && last.mime === item.mime && isStream(item.mime)) found[found.length - 1] = { mime: item.mime, data: join(last.data, item.data) };
    else found.push(item);
  }
  return found;
}

const merged = (output: Output): Output => ({ ...output, items: mergeItems(output.items) });

export function changeOutputs(outputs: readonly Output[], change: OutputChange): readonly Output[] {
  switch (change.kind) {
    case "replace":
      return change.outputs.map(merged);
    case "append":
      return [...outputs, ...change.outputs.map(merged)];
    case "replaceItems":
      return outputs.map((output) => (output.id === change.output ? merged({ ...output, items: change.items }) : output));
    case "appendItems":
      return outputs.map((output) => (output.id === change.output ? merged({ ...output, items: [...output.items, ...change.items] }) : output));
  }
}

// ---- Kernels, status bars, editors ----

export interface KernelData {
  /** With its extension, as the context key `notebookKernel` has it: "publisher.name/id". */
  id: string;
  extension: string;
  type: string;
  label: string;
  description?: string;
  detail?: string;
  /** Without them, it takes any language. */
  languages?: string[];
  /** It says in which order cells ran. */
  order: boolean;
  /** It can be asked to stop, and is not only told that nobody waits for a cell. */
  interrupts: boolean;
}

/** Where a run of a cell is. */
export type RunState =
  | { kind: "waiting" }
  | { kind: "started"; time?: number }
  | { kind: "order"; order: number | undefined }
  | { kind: "ended"; success?: boolean; time?: number };

export interface StatusItem {
  text: string;
  right: boolean;
  priority?: number;
  tooltip?: string;
  command?: CommandData;
  label?: string;
}

/** Cells from `start` up to, but not with, `end`. */
export type CellRange = [start: number, end: number];
export interface NotebookEditorData {
  id: string;
  uri: UriLike;
  selections: CellRange[];
  visible: CellRange[];
  column?: number;
}

export interface ContentOptions {
  /** Outputs are not in the file, so a new one is no change of it. */
  transientOutputs?: boolean;
  /** Names of what is not in the file. */
  transientCellMetadata?: string[];
  transientDocumentMetadata?: string[];
}

export interface HostNotebooks {
  /** What is in a file. An empty one is a new notebook. */
  read(type: string, content: Uint8Array, cancel?: Token): Promise<NotebookContent>;
  /** An open notebook as a file, as the host has it when this arrives. */
  write(uri: UriLike, cancel?: Token): Promise<Uint8Array>;
  onOpened(notebook: NotebookState): void;
  onClosed(uri: UriLike): void;
  onChanged(uri: UriLike, changes: NotebookChange[], dirty: boolean): void;
  onDirty(uri: UriLike, dirty: boolean): void;
  /** Before it is saved: what extensions want changed. `reason` is the API's number. */
  willSave(uri: UriLike, reason: number, cancel?: Token): Promise<EditData[]>;
  onSaved(uri: UriLike): void;

  onEditors(visible: NotebookEditorData[], active: string | undefined): void;
  onSelections(editor: string, selections: CellRange[]): void;
  onVisible(editor: string, ranges: CellRange[]): void;

  /** Whether a kernel is the one for a notebook. */
  onKernel(kernel: number, uri: UriLike, selected: boolean): void;
  run(kernel: number, uri: UriLike, cells: number[]): Promise<void>;
  interrupt(kernel: number, uri: UriLike): Promise<void>;
  /** Nobody waits for these cells any more. */
  onCancelled(uri: UriLike, cells: number[]): void;
  statusItems(provider: number, uri: UriLike, cell: number, cancel?: Token): Promise<{ items: StatusItem[]; kept?: number }>;
  onRendererMessage(renderer: string, editor: string, message: PageMessage): void;
}

export interface WindowNotebooks {
  onSerializer(type: string, options: ContentOptions): void;
  onSerializerGone(type: string): void;
  /** Opens a notebook without showing it. Its type goes by its name. */
  open(uri: UriLike): Promise<void>;
  create(type: string, content?: NotebookContent): Promise<UriLike>;
  save(uri: UriLike): Promise<boolean>;
  /** Gives the editor's id. */
  show(uri: UriLike, options: { column?: number; preserveFocus?: boolean; preview?: boolean; selections?: CellRange[] }): Promise<string | undefined>;
  onSetSelections(editor: string, selections: CellRange[]): void;
  /** `type` is the API's number. */
  onReveal(editor: string, range: CellRange, type: number): void;

  /** A kernel, or what is different about it. */
  onKernel(kernel: number, data: KernelData): void;
  onKernelGone(kernel: number): void;
  onAffinity(kernel: number, uri: UriLike, preferred: boolean): void;
  onRun(uri: UriLike, cell: number, state: RunState): void;
  /** Done when the window has it. */
  output(uri: UriLike, cell: number, change: OutputChange, number: number): Promise<void>;
  onStatusProvider(provider: number, type: string): void;
  onStatusProviderGone(provider: number): void;
  onStatusChanged(provider: number): void;
  /** Whether an editor got it. Without `editor`, all that show the renderer's type do. */
  post(renderer: string, message: PageMessage, editor: string | undefined): Promise<boolean>;
}
