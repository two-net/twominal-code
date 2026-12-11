// The one way to change many files at once (ARC-4): search and replace
// today, agents and extensions later. Edits go through each file's text
// model, so they are undoable there; files with no unsaved changes before
// are saved after, and the whole edit can be undone in one step.

import { basename } from "../base/paths";
import { writeTextFile } from "../platform/ipc";
import { monaco } from "./monaco";
import { textFiles } from "./textFiles";
import type { TextFile } from "./textFile";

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
      file = await textFiles.open(change.path);
    } catch (error) {
      failures.push({ path: change.path, error });
      continue;
    }
    if (file.readonly.value) {
      failures.push({ path: change.path, error: new Error("The file is read-only.") });
      continue;
    }
    retain(file);
    const wasDirty = file.dirty.value;
    const model = file.model;
    model.pushStackElement();
    model.pushEditOperations(
      [],
      change.edits.map((e) => ({ range: e.range, text: e.text })),
      () => null,
    );
    model.pushStackElement();
    edits += change.edits.length;
    const entry: Applied = { file, version: model.getAlternativeVersionId(), saved: false };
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

/**
 * Writes `text` to `path`. A file open in an editor is changed through its
 * model, as one undoable edit, and saved; one with unsaved changes is
 * refused, as VS Code refuses to write a settings file that is dirty.
 */
export async function writeFileThroughEditor(path: string, text: string): Promise<void> {
  const open = textFiles.get(path);
  if (!open) {
    await writeTextFile(path, text, { mkdirp: true });
    return;
  }
  if (open.dirty.peek()) throw new Error(`${basename(path)} has unsaved changes: save or revert it, then try again.`);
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
