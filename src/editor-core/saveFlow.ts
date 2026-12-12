// Runs the save participants on a model before it is written, in VS Code's
// order: what extensions want changed, trim trailing whitespace, final
// newline, trim final newlines, then format. Each is one undoable edit.

import type { Disposable } from "../base/event";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { ILanguageFeaturesService } from "monaco-editor/editor/common/services/languageFeatures";
import { monaco } from "./monaco";
import { insertFinalNewline, trimFinalNewlines, trimTrailingWhitespace, type TextEdit } from "./saveParticipants";
import { settings } from "./settings";

export type SaveReason = "explicit" | "auto";

/** Says what else is to be changed before a model is saved (SRS EXT-6). */
export type SaveParticipant = (model: monaco.editor.ITextModel, reason: SaveReason) => Promise<TextEdit[]>;
const participants = new Set<SaveParticipant>();
export function registerSaveParticipant(participant: SaveParticipant): Disposable {
  participants.add(participant);
  return { dispose: () => void participants.delete(participant) };
}

/** How long format on save may take before the save goes ahead without it. */
const FORMAT_TIMEOUT = 5000;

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
  const keep = reason === "auto" ? new Set(cursorLines) : new Set<number>();
  model.pushStackElement();
  for (const participant of participants) {
    const version = model.getVersionId();
    const edits = await participant(model, reason).catch((error: unknown) => (console.error("A save participant failed", error), []));
    if (model.isDisposed()) return;
    // Typing meanwhile makes the edits stale.
    if (model.getVersionId() === version) apply(model, edits);
  }
  if (get<boolean>("files.trimTrailingWhitespace")) {
    apply(model, trimTrailingWhitespace(model.getLinesContent(), keep));
  }
  if (get<boolean>("files.insertFinalNewline")) {
    apply(model, insertFinalNewline(model.getLinesContent(), model.getEOL()));
  }
  if (get<boolean>("files.trimFinalNewlines")) {
    apply(model, trimFinalNewlines(model.getLinesContent(), reason === "auto" ? Math.max(0, ...cursorLines) : 0));
  }
  if (reason === "explicit" && get<boolean>("editor.formatOnSave")) {
    await format(model);
  }
  model.pushStackElement();
}

async function format(model: monaco.editor.ITextModel): Promise<void> {
  const provider = StandaloneServices.get(ILanguageFeaturesService).documentFormattingEditProvider.ordered(model)[0];
  if (!provider) return;
  const source = new monaco.CancellationTokenSource();
  const timer = setTimeout(() => source.cancel(), FORMAT_TIMEOUT);
  const versionId = model.getVersionId();
  try {
    const options = model.getOptions();
    const edits = await provider.provideDocumentFormattingEdits(
      model,
      { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
      source.token,
    );
    // Typing during the format makes its edits stale.
    if (!edits || source.token.isCancellationRequested || model.getVersionId() !== versionId) return;
    model.pushEditOperations([], edits.map((e) => ({ range: e.range, text: e.text })), () => null);
  } catch (err) {
    console.error("Format on save failed", err);
  } finally {
    clearTimeout(timer);
    source.dispose();
  }
}
