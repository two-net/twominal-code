// The one way to change files from a program (ARC-4): agents, extensions,
// Monaco's own refactorings, search and replace, and the settings. Edits go
// through each file's text model, so they can be undone there and an open
// editor shows them at once. `openForEdit` gives the text and `editTexts`
// changes it. What differs is only what happens then: an extension's edit
// stays unsaved, as in VS Code, and an agent's is saved and can be reviewed.

import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { MultiModelEditStackElement, SingleModelEditStackElement } from "monaco-editor/editor/common/model/editStack";
import { IUndoRedoService } from "monaco-editor/platform/undoRedo/common/undoRedo";
import { t } from "../base/l10n";
import { basename } from "../base/paths";
import { isPlatformError, readFile, stat } from "../platform/ipc";
import type { FileText } from "../base/lines";
import { backups } from "./backups";
import { decode, encode, encodingFromBOM, sniff } from "./encoding";
import { monaco } from "./monaco";
import { diskStore, resources } from "./resources";
import { settings } from "./settings";
import { changeLineEnds, minimalLineEdit } from "./textEdits";
import { textFiles } from "./textFiles";
import { BinaryFileError, type TextFile } from "./textFile";

export interface TextEdit {
  range: monaco.IRange;
  text: string;
}

export interface FileEdit {
  path: string;
  edits: TextEdit[];
}

export interface WorkspaceEditResult {
  /** Files changed, and edits made. */
  files: number;
  edits: number;
  /** Files that could not be changed or saved, with why. */
  failures: { path: string; error: unknown }[];
  /** Undoes the files not changed since; returns how many it undid. */
  undo(): Promise<number>;
}

interface Applied {
  file: TextFile;
  /** The model's alternative version after the edit. */
  version: number;
  saved: boolean;
}

/** Files changed by recent workspace edits stay loaded, so undo can reach them. */
const retained: TextFile[] = [];
const RETAIN_LIMIT = 200;

function retain(file: TextFile): void {
  const index = retained.indexOf(file);
  if (index >= 0) {
    retained.splice(index, 1);
    retained.push(file);
    return;
  }
  textFiles.acquire(file);
  retained.push(file);
  while (retained.length > RETAIN_LIMIT) {
    // A file with unsaved changes stays: releasing it would lose them.
    const oldest = retained.findIndex((f) => !f.dirty.value);
    if (oldest < 0) break;
    textFiles.release(retained.splice(oldest, 1)[0]);
  }
}

/**
 * The text of a file, to be changed: that of its editor, if it has one. It
 * stays loaded, so that the edit can be undone later. One without a file yet
 * has nothing to go back to and is for whoever shows it to keep.
 */
export async function openForEdit(uri: monaco.Uri): Promise<TextFile> {
  const file = await textFiles.openResource(uri);
  if (file.readonly.peek()) throw new Error(t("{0} is read-only.", file.name.peek()));
  if (!file.isUntitled) retain(file);
  return file;
}

/** What one text gets. */
export interface TextChange {
  model: monaco.editor.ITextModel;
  edits: readonly TextEdit[];
  eol?: monaco.editor.EndOfLineSequence;
  /** Makes the edits in another way, as an editor does that has the user fill in a snippet. If it gives false, they are made as they are. */
  instead?(): boolean;
}

const UNDO_CODE = "undoredo.workspaceEdit";

/** Changes texts, all of them in one step to undo, and then line ends. `label` is what that step is called where the user is asked about it. */
export function editTexts(changes: readonly TextChange[], label: string): void {
  const models = changes.map(({ model }) => model);
  models.forEach((model) => model.pushStackElement());
  const together = models.length > 1 ? new MultiModelEditStackElement(label, UNDO_CODE, models.map((model) => new SingleModelEditStackElement(label, UNDO_CODE, model, null))) : undefined;
  if (together) StandaloneServices.get(IUndoRedoService).pushElement(together);
  for (const { model, edits, instead } of changes) {
    if (!instead?.()) model.pushEditOperations([], edits.map(({ range, text }) => ({ range, text })), () => null);
  }
  together?.close();
  models.forEach((model) => model.pushStackElement());
  for (const { model, eol } of changes) if (eol !== undefined) changeLineEnds(model, eol);
}

export interface WorkspaceEditOptions {
  /** Save files that had no unsaved changes before. Default true. */
  saveIfNotDirty?: boolean;
}

export async function applyWorkspaceEdit(changes: readonly FileEdit[], options: WorkspaceEditOptions = {}): Promise<WorkspaceEditResult> {
  const saveIfNotDirty = options.saveIfNotDirty ?? true;
  const applied: Applied[] = [];
  const failures: WorkspaceEditResult["failures"] = [];
  let edits = 0;
  for (const change of changes) {
    if (change.edits.length === 0) continue;
    let file: TextFile;
    try {
      file = await openForEdit(monaco.Uri.file(change.path));
    } catch (error) {
      failures.push({ path: change.path, error });
      continue;
    }
    const wasDirty = file.dirty.value;
    // Each file is a step of its own: one that has changed since does not keep the others from being undone.
    editTexts([{ model: file.model, edits: change.edits }], "");
    edits += change.edits.length;
    const entry: Applied = { file, version: file.model.getAlternativeVersionId(), saved: false };
    applied.push(entry);
    if (saveIfNotDirty && !wasDirty) {
      try {
        await file.save({ reason: "explicit", skipParticipants: true });
        entry.saved = true;
      } catch (error) {
        failures.push({ path: change.path, error });
      }
    }
  }
  return {
    files: applied.length,
    edits,
    failures,
    undo: async () => {
      let undone = 0;
      for (const { file, version, saved } of [...applied].reverse()) {
        if (file.model.isDisposed() || file.model.getAlternativeVersionId() !== version) continue;
        await file.model.undo();
        undone++;
        if (saved) await file.save({ reason: "explicit", skipParticipants: true }).catch(() => undefined);
      }
      return undone;
    },
  };
}

/** Makes a file with a text, and the folders around it. */
async function create(path: string, text: string): Promise<void> {
  const uri = monaco.Uri.file(path);
  await (await resources.tree(uri)).create(uri, new TextEncoder().encode(text), true);
}

/**
 * Writes `text` to `path`. A file open in an editor is changed through its
 * model, as one undoable edit, and saved; one with unsaved changes is
 * refused, as VS Code refuses to write a settings file that is dirty.
 */
export async function writeFileThroughEditor(path: string, text: string): Promise<void> {
  const open = textFiles.get(path);
  if (!open) return create(path, text);
  if (open.dirty.peek()) throw new Error(t("{0} has unsaved changes: save or revert it, then try again.", basename(path)));
  const model = open.model;
  const before = model.getValue(monaco.editor.EndOfLinePreference.LF);
  if (before === text) return;
  // One edit over the part that differs, so the cursor and folding elsewhere stay.
  let start = 0;
  while (start < before.length && start < text.length && before[start] === text[start]) start++;
  let endBefore = before.length;
  let endAfter = text.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === text[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  const range = monaco.Range.fromPositions(positionAt(before, start), positionAt(before, endBefore));
  const result = await applyWorkspaceEdit([{ path, edits: [{ range, text: text.slice(start, endAfter) }] }]);
  if (result.failures.length) throw result.failures[0].error;
}

/**
 * The text of a file with "\n" line ends: what its editor shows, unsaved
 * changes included, or else what is on disk.
 */
export async function currentText(path: string): Promise<string> {
  const open = textFiles.get(path);
  if (open) return open.model.getValue(monaco.editor.EndOfLinePreference.LF);
  const bytes = await readFile(path);
  if (!encodingFromBOM(bytes) && sniff(bytes).binary) throw new BinaryFileError(path);
  return decode(bytes, settings().get<string>("files.encoding", { resource: path }) ?? "utf8").text.replace(/\r\n?/g, "\n");
}

/**
 * Gives a file a new text and saves it, as one edit that can be undone in an
 * editor; a file that does not exist is made. This is how agents write
 * (ARC-4). Unlike `writeFileThroughEditor` it takes files with unsaved
 * changes: an agent reads those too (`currentText`), so its text has them.
 * If it cannot be saved, the edit is taken back.
 */
export async function replaceFileText(path: string, text: string): Promise<void> {
  // Nothing to edit in an empty new file; it only has to be there.
  if ((await missing(path)) && text === "" && !textFiles.get(path)) return create(path, "");
  const file = await textFiles.open(path, { allowMissing: true });
  const wasDirty = file.dirty.peek();
  const edit = minimalLineEdit(file.model.getLinesContent(), text.split(/\r\n|\r|\n/), file.model.getEOL());
  if (!edit) return file.save({ reason: "explicit", skipParticipants: true });
  const result = await applyWorkspaceEdit([{ path, edits: [edit] }]);
  let failure: unknown = result.failures[0]?.error;
  if (!failure && wasDirty) {
    await file.save({ reason: "explicit", skipParticipants: true }).catch((error: unknown) => (failure = error));
  }
  if (failure) {
    await result.undo();
    throw failure;
  }
}

/** Files above this are not compared, kept or put back: a transcript would grow with each of them. */
export const COMPARED_SIZE_LIMIT = 1024 * 1024;

/** The bytes of a file are not a text to compare, or too long for one. */
export class NotComparableError extends Error {}
/** There is something at the path, but not a file. */
export class NotAFileError extends NotComparableError {}

export interface DiskText {
  /** With "\n" line ends. */
  text: string;
  crlf: boolean;
}

/** Bytes as a text to compare. Throws `NotComparableError` for those that are none. */
export function comparableText(bytes: Uint8Array, path: string): DiskText {
  if (bytes.length > COMPARED_SIZE_LIMIT) throw new NotComparableError(t("{0} is too large.", basename(path)));
  if (!encodingFromBOM(bytes) && sniff(bytes).binary) throw new NotComparableError(t("{0} is not text.", basename(path)));
  const encoding = textFiles.get(path)?.encoding.peek() ?? settings().get<string>("files.encoding", { resource: path }) ?? "utf8";
  const { text } = decode(bytes, encoding);
  return { text: text.replace(/\r\n?/g, "\n"), crlf: text.includes("\r\n") };
}

/**
 * What is in a file on disk now, or null if there is none. An open editor
 * without unsaved changes shows it from then on, without waiting for the
 * file watcher. For finding out what a program did to the file.
 */
export async function rereadText(path: string): Promise<DiskText | null> {
  await textFiles.get(path)?.diskChanged("changed");
  try {
    const info = await stat(path);
    if (info.kind !== "file") throw new NotAFileError(t("{0} is not a file.", basename(path)));
    if (info.size > COMPARED_SIZE_LIMIT) throw new NotComparableError(t("{0} is too large.", basename(path)));
    return comparableText(await readFile(path), path);
  } catch (error) {
    if (isPlatformError(error, "ENOENT")) return null;
    throw error;
  }
}

/** The text of a file as the user has it: what its editor shows, unsaved changes included, or else what is on disk. */
export async function presentText(path: string): Promise<FileText> {
  const open = textFiles.get(path);
  if (open && !open.orphaned.peek()) return open.model.getValue(monaco.editor.EndOfLinePreference.LF);
  return (await rereadText(path))?.text ?? null;
}

/**
 * Makes `path` have this text, as one edit that can be undone in an editor;
 * null puts the file in the trash. `crlf` is for a file that has to be made.
 * A file with unsaved changes is changed, but left for the user to save.
 */
export async function setFileText(path: string, text: FileText, options: { crlf?: boolean } = {}): Promise<void> {
  if (text !== null) {
    if (options.crlf && !textFiles.get(path) && (await missing(path))) return create(path, text.replace(/\n/g, "\r\n"));
    const open = textFiles.get(path);
    if (!open?.dirty.peek() || open.orphaned.peek()) return replaceFileText(path, text);
    const edit = minimalLineEdit(open.model.getLinesContent(), text.split("\n"), open.model.getEOL());
    const result = edit && (await applyWorkspaceEdit([{ path, edits: [edit] }]));
    if (result?.failures.length) throw result.failures[0].error;
    return;
  }
  if (await missing(path)) return;
  const uri = monaco.Uri.file(path);
  await (await resources.tree(uri)).remove(uri, true);
  textFiles.diskChanged([{ kind: "deleted", path }]);
}

/** Writes the text of `file` to another path as well, which no editor has open. The file stays as it is, with its unsaved changes. */
export async function saveCopy(file: TextFile, path: string): Promise<void> {
  // Writing can end in the middle.
  await backups.ensure(file);
  await diskStore(path).write(await encode(file.model.getValue(), file.encoding.value, false), { create: true });
}

const missing = (path: string): Promise<boolean> =>
  stat(path).then(
    () => false,
    (error: unknown) => {
      if (isPlatformError(error, "ENOENT")) return true;
      throw error;
    },
  );

/** A position in `text` (with "\n" line ends), as Monaco counts. */
function positionAt(text: string, offset: number): monaco.IPosition {
  let line = 1;
  let lineStart = 0;
  for (let i = text.indexOf("\n"); i !== -1 && i < offset; i = text.indexOf("\n", i + 1)) {
    line++;
    lineStart = i + 1;
  }
  return { lineNumber: line, column: offset - lineStart + 1 };
}
