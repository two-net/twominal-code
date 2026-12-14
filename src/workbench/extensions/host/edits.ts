// Does what an extension wants done to files (`workspace.applyEdit` and the
// edits that come with a rename, SRS EXT-6): texts, cells of notebooks, and
// files that are made, moved and deleted, in the extension's order.

import { untracked } from "@preact/signals";
import { message } from "@tauri-apps/plugin-dialog";
import { SnippetController2 } from "monaco-editor/editor/contrib/snippet/browser/snippetController2";
import { SnippetParser } from "monaco-editor/editor/contrib/snippet/browser/snippetParser";
import type { AgentEdits } from "../../../agent-host/extensionTools";
import { t } from "../../../base/l10n";
import { os } from "../../../base/os";
import { monaco } from "../../../editor-core/monaco";
import { resources } from "../../../editor-core/resources";
import { textFiles } from "../../../editor-core/textFiles";
import type { TextFile } from "../../../editor-core/textFile";
import { editTexts, openForEdit } from "../../../editor-core/workspaceEdit";
import type { EditData } from "../../../extension-host/protocol/services";
import { errorMessage } from "../../../platform/ipc";
import { settingValue } from "../../config/settingValue";
import { unsaved, type Unsaved } from "../../editor/documents";
import { editors, inputDocument } from "../../editor/editors";
import { createFiles, deleteResources, moveFiles, type Move, type NewFile } from "../../files/fileOperations";
import type { Notebook } from "../../notebook/notebookFile";
import { notebooks } from "../../notebook/notebooks";
import { mainLog } from "../../output/output";
import { product } from "../../product";
import { keepForAWhile, monacoRange, monacoUri } from "./documents";

type TextData = Extract<EditData, { kind: "text" | "snippet" }>;
type NotebookData = Extract<EditData, { kind: "notebook" }>;
type FileData = Extract<EditData, { kind: "file" }>;

type Operation = "create" | "rename" | "delete";
const operationOf = ({ from, to }: FileData): Operation => (from && to ? "rename" : to ? "create" : "delete");

/**
 * Files that are made, moved or deleted, all in the same way: who takes part
 * hears of them once. Gives the open texts that took the place of others.
 */
async function changeFiles(operation: Operation, edits: readonly FileData[]): Promise<Map<TextFile, TextFile>> {
  // What one of them makes or takes away counts for the next ones.
  const there = new Map<string, boolean>();
  const isThere = async (uri: monaco.Uri) => there.get(uri.toString()) ?? (await resources.tree(uri)).exists(uri);
  /** Whether something in the way may be overwritten, or is a reason to leave this one out. */
  const mayBe = async (uri: monaco.Uri, { overwrite, ignoreIfExists }: FileData["options"]) => {
    if (overwrite || !(await isThere(uri))) return true;
    // Who says that it must not be overwritten wants to hear of it.
    if (ignoreIfExists && overwrite === undefined) return false;
    throw new Error(t("{0} exists already.", uri.toString(true)));
  };

  if (operation === "create") {
    const files: NewFile[] = [];
    for (const { to, options } of edits) {
      const uri = monacoUri(to!);
      // That needs no file yet.
      if (uri.scheme === "untitled") await textFiles.openResource(uri);
      else if (await mayBe(uri, options)) files.push({ uri, contents: options.contents && new Uint8Array(options.contents), overwrite: options.overwrite });
      there.set(uri.toString(), true);
    }
    if (files.length) await createFiles(files);
  } else if (operation === "rename") {
    const moves: Move[] = [];
    for (const { from, to, options } of edits) {
      const [source, target] = [monacoUri(from!), monacoUri(to!)];
      if (!(await isThere(source))) throw new Error(t("{0} does not exist.", source.toString(true)));
      if (source.toString() === target.toString()) continue;
      // On macOS and Windows, a name that differs only in case is the same file.
      const isOther = source.scheme !== "file" || os() === "linux" || source.fsPath.toLowerCase() !== target.fsPath.toLowerCase();
      if (isOther && !(await mayBe(target, options))) continue;
      moves.push({ from: source, to: target, overwrite: options.overwrite });
      there.set(source.toString(), false).set(target.toString(), true);
    }
    if (moves.length) return moveFiles(moves);
  } else {
    const uris: monaco.Uri[] = [];
    for (const { from, options } of edits) {
      const uri = monacoUri(from!);
      if (await isThere(uri)) uris.push(uri);
      else if (!options.ignoreIfNotExists) throw new Error(t("{0} does not exist.", uri.toString(true)));
      there.set(uri.toString(), false);
    }
    const [failure] = uris.length ? await deleteResources(uris, settingValue("files.enableTrash", true)) : [];
    if (failure) throw failure.error;
  }
  return new Map();
}

/** A snippet as plain text: only an editor can have its places to fill in. */
const plain = (snippet: string): string => new SnippetParser().parse(snippet).toString();

type CodeEditor = monaco.editor.ICodeEditor;

/** With its places to fill in, if the editor shows the text. */
function changeWithSnippets(editor: CodeEditor, edits: readonly TextData[]): boolean {
  const controller = SnippetController2.get(editor);
  if (!controller || !edits.some(({ kind }) => kind === "snippet")) return false;
  controller.insert(
    edits.map((edit) => ({
      range: monacoRange(edit.range),
      template: edit.kind === "snippet" ? edit.snippet : SnippetParser.escape(edit.text),
      keepWhitespace: edit.kind === "snippet" ? edit.keepWhitespace : true,
    })),
    { undoStopBefore: true, undoStopAfter: true },
  );
  return true;
}

/** What edits have changed. */
interface Changed {
  files: Set<TextFile>;
  notebooks: Set<Notebook>;
}

/** The text of a file, or that of a cell. */
async function textAt(uri: monaco.Uri, changed: Changed): Promise<monaco.editor.ITextModel> {
  const cell = notebooks.withCell(monaco.editor.getModel(uri));
  if (cell) {
    changed.notebooks.add(cell.notebook);
    return cell.cell.model;
  }
  const file = await openForEdit(uri);
  if (file.isUntitled && !changed.files.has(file)) keepForAWhile(file);
  changed.files.add(file);
  return file.model;
}

/** One step to undo for all of them together. */
async function changeTexts(edits: readonly TextData[], changed: Changed, label: string, editor: CodeEditor | undefined): Promise<void> {
  const byModel = new Map<monaco.editor.ITextModel, TextData[]>();
  for (const edit of edits) {
    const model = await textAt(monacoUri(edit.uri), changed);
    byModel.set(model, [...(byModel.get(model) ?? []), edit]);
  }
  editTexts(
    [...byModel].map(([model, own]) => {
      const eol = own.findLast((edit) => edit.kind === "text" && edit.eol);
      return {
        model,
        edits: own.map((edit) => ({ range: monacoRange(edit.range), text: edit.kind === "snippet" ? plain(edit.snippet) : edit.text })),
        eol: eol?.kind !== "text" ? undefined : eol.eol === "\r\n" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF,
        instead: () => editor?.getModel() === model && changeWithSnippets(editor, own),
      };
    }),
    label,
  );
}

/** Cells of notebooks. The places are those before any of the edits, so the last one is done first. */
async function changeNotebooks(edits: readonly NotebookData[], changed: Changed): Promise<void> {
  const byNotebook = new Map<Notebook, NotebookData["edit"][]>();
  for (const { uri, edit } of edits) {
    const notebook = notebooks.get(monacoUri(uri));
    if (!notebook) throw new Error(t("{0} is not an open notebook.", uri.toString()));
    byNotebook.set(notebook, [...(byNotebook.get(notebook) ?? []), edit]);
  }
  for (const [notebook, own] of byNotebook) {
    changed.notebooks.add(notebook);
    const cells = notebook.cells.peek();
    notebook.edit(() => {
      for (const edit of own) {
        if (edit.kind === "metadata") notebook.setMetadata(edit.metadata);
        const cell = edit.kind === "cellMetadata" ? cells[edit.index] : undefined;
        if (edit.kind === "cellMetadata" && cell) notebook.setCellMetadata(cell, edit.metadata);
      }
      const places = own.flatMap((edit, i) => (edit.kind === "cells" ? [{ ...edit, i }] : []));
      for (const { start, remove, cells: added } of places.sort((a, b) => b.start + b.remove - (a.start + a.remove) || b.i - a.i)) notebook.replace(start, remove, added);
    });
  }
}

/** Some edits say that the user has to agree. */
async function confirmed(edits: readonly EditData[], label: string | undefined): Promise<boolean> {
  const asking = [...new Set(edits.flatMap(({ metadata }) => (metadata?.needsConfirmation ? [metadata.description ? `${metadata.label}: ${metadata.description}` : metadata.label] : [])))];
  if (!asking.length) return true;
  const answer = await message(`${label ?? t("An extension wants to change files.")}\n\n${asking.slice(0, 10).join("\n")}${asking.length > 10 ? `\n${t("… and {0} more", asking.length - 10)}` : ""}`, { title: product.name, kind: "warning", buttons: { ok: t("Apply"), cancel: t("Cancel") } });
  return answer === t("Apply") || answer === "Ok";
}

export interface EditOptions {
  isRefactoring?: boolean;
  label?: string;
  /** The edit is for an agent. */
  forAgent?: AgentEdits;
  /** Snippets are filled in here, if it shows their text. */
  editor?: CodeEditor;
}

interface Applied {
  applied: boolean;
  files: number;
  count: number;
}

/** Not applied if the user did not want it; it fails if it cannot be done. What was changed is not saved, except for a refactoring and for an agent. */
export async function applyEditData(edits: readonly EditData[], options: EditOptions = {}): Promise<Applied> {
  if (!(await confirmed(edits, options.label))) return { applied: false, files: 0, count: 0 };
  const change = () => changeAll(edits, options);
  return options.forAgent ? options.forAgent(pathsIn(edits), change) : change();
}

/** The files on the disk that edits are about. */
const pathsIn = (edits: readonly EditData[]): string[] =>
  edits.flatMap((edit) => (edit.kind === "file" ? [edit.from, edit.to] : [edit.uri])).flatMap((given) => {
    if (!given) return [];
    const uri = monacoUri(given);
    const file = notebooks.withCell(monaco.editor.getModel(uri))?.notebook.resource ?? uri;
    return file.scheme === "file" ? [file.fsPath] : [];
  });

async function changeAll(edits: readonly EditData[], options: EditOptions): Promise<Applied> {
  const changed: Changed = { files: new Set(), notebooks: new Set() };
  const wasDirty = new Set<Unsaved>(unsaved.peek());
  let files = 0;
  try {
    for (let i = 0; i < edits.length; ) {
      const edit = edits[i]!;
      if (edit.kind === "file") {
        const operation = operationOf(edit);
        const alike: FileData[] = [];
        for (let next = edits[i]; next?.kind === "file" && operationOf(next) === operation; next = edits[++i]) alike.push(next);
        for (const [old, moved] of await changeFiles(operation, alike)) {
          if (changed.files.delete(old)) changed.files.add(moved);
          if (wasDirty.has(old)) wasDirty.add(moved);
        }
        files += alike.length;
        continue;
      }
      const together: (TextData | NotebookData)[] = [];
      for (let next = edits[i]; next && next.kind !== "file"; next = edits[++i]) together.push(next);
      const texts = together.filter((one): one is TextData => one.kind !== "notebook");
      if (texts.length) await changeTexts(texts, changed, options.label ?? t("Changes of an extension"), options.editor);
      await changeNotebooks(together.filter((one): one is NotebookData => one.kind === "notebook"), changed);
    }
  } finally {
    await settle(changed, wasDirty, options);
  }
  return { applied: true, files: files + changed.files.size + changed.notebooks.size, count: edits.length };
}

/** The same for an extension, which only hears whether it was done. */
export async function tryEditData(edits: readonly EditData[], options: EditOptions = {}): Promise<boolean> {
  try {
    return (await applyEditData(edits, options)).applied;
  } catch (error) {
    mainLog.warn(`An extension's edit could not be applied: ${errorMessage(error)}`);
    return false;
  }
}

/**
 * Saves what a refactoring or an agent has changed, if it had no unsaved
 * changes before, and shows the rest. A text is saved for an agent in any
 * case, as when it writes it itself: the agent goes on from what is on the disk.
 */
async function settle(changed: Changed, wasDirty: ReadonlySet<Unsaved>, { isRefactoring, forAgent }: EditOptions): Promise<void> {
  const open = [...changed.files].filter((file) => !file.model.isDisposed() && file.dirty.peek());
  const save = (one: TextFile | Notebook, saving: () => Promise<void>) => (one.isUntitled ? undefined : saving().catch((error: unknown) => mainLog.warn(`Cannot save ${one.name.peek()}: ${errorMessage(error)}`)));
  if (forAgent) for (const file of open) await save(file, () => file.save({ reason: "explicit", skipParticipants: true }));
  if (forAgent || (isRefactoring && settingValue("files.refactoring.autoSave", true))) {
    for (const one of [...(forAgent ? [] : open), ...[...changed.notebooks].filter((notebook) => notebook.dirty.peek())]) if (!wasDirty.has(one)) await save(one, () => one.save());
  }
  showUnsaved(open);
}

/** What is not saved has to be where the user sees it. */
export function showUnsaved(files: readonly TextFile[]): void {
  const shown = new Set(editors.groups.peek().flatMap((group) => group.editors.peek().map(({ input }) => untracked(() => inputDocument(input)))));
  // Each goes beside the one that is shown, so the last comes first.
  for (const file of [...files].reverse()) {
    if (file.dirty.peek() && !shown.has(file)) editors.openInput({ kind: "text", id: file.resource.toString(), file }, { background: true, preview: false });
  }
}
