// Runs the save participants on a model before it is written, in VS Code's
// order: what extensions want changed, trim trailing whitespace, final
// newline, trim final newlines, then fixes and formatting. Each is one
// undoable edit.

import type { Disposable } from "../base/event";
import type { monaco } from "./monaco";
import { insertFinalNewline, trimFinalNewlines, trimTrailingWhitespace, type TextEdit } from "./saveParticipants";
import { settings } from "./settings";
import { changeLineEnds } from "./textEdits";

/** Saved by the user, some time after the last change, or because the user looks elsewhere. */
export type SaveReason = "explicit" | "delay" | "focus";

/** Says what else is to be changed before a model is saved (SRS EXT-6). */
export type SaveParticipant = (model: monaco.editor.ITextModel, reason: SaveReason) => Promise<{ edits: TextEdit[]; eol?: "\n" | "\r\n" }>;
const participants = new Set<SaveParticipant>();
export function registerSaveParticipant(participant: SaveParticipant): Disposable {
  participants.add(participant);
  return { dispose: () => void participants.delete(participant) };
}

/** Fixes and formats, which needs languages and their settings. It changes the model itself. */
type SaveActions = (model: monaco.editor.ITextModel, path: string | undefined, reason: SaveReason) => Promise<void>;
let saveActions: SaveActions = async () => undefined;
export function setSaveActions(actions: SaveActions): void {
  saveActions = actions;
}

function apply(model: monaco.editor.ITextModel, edits: TextEdit[]): void {
  if (edits.length === 0) return;
  model.pushEditOperations([], edits.map((e) => ({ range: e.range, text: e.text })), () => null);
}

export async function runSaveParticipants(
  model: monaco.editor.ITextModel,
  path: string | undefined,
  reason: SaveReason,
  cursorLines: number[],
): Promise<void> {
  const scope = { resource: path, language: model.getLanguageId() };
  const get = <T>(key: string) => settings().get<T>(key, scope);
  // On automatic saves, lines with a cursor keep their whitespace, so text
  // does not move while the user types.
  const keep = reason === "explicit" ? new Set<number>() : new Set(cursorLines);
  model.pushStackElement();
  for (const participant of participants) {
    const version = model.getVersionId();
    const { edits, eol } = await participant(model, reason).catch((error: unknown) => (console.error("A save participant failed", error), { edits: [], eol: undefined }));
    if (model.isDisposed()) return;
    // Typing meanwhile makes the edits stale.
    if (model.getVersionId() !== version) continue;
    apply(model, edits);
    // 0 is "\n" and 1 is "\r\n" in Monaco.
    if (eol && eol !== model.getEOL()) changeLineEnds(model, eol === "\n" ? 0 : 1);
  }
  if (get<boolean>("files.trimTrailingWhitespace")) {
    apply(model, trimTrailingWhitespace(model.getLinesContent(), keep));
  }
  if (get<boolean>("files.insertFinalNewline")) {
    apply(model, insertFinalNewline(model.getLinesContent(), model.getEOL()));
  }
  if (get<boolean>("files.trimFinalNewlines")) {
    apply(model, trimFinalNewlines(model.getLinesContent(), reason === "explicit" ? 0 : Math.max(0, ...cursorLines)));
  }
  await saveActions(model, path, reason);
  if (!model.isDisposed()) model.pushStackElement();
}
