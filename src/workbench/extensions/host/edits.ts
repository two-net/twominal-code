// Does what an extension wants done to files (`workspace.applyEdit` and the
// edits that come with a rename, SRS EXT-6): texts, and files that are made,
// moved and deleted, in the extension's order.

import { message } from "@tauri-apps/plugin-dialog";
import { SnippetParser } from "monaco-editor/editor/contrib/snippet/browser/snippetParser";
import { monaco } from "../../../editor-core/monaco";
import { textFiles } from "../../../editor-core/textFiles";
import type { TextFile } from "../../../editor-core/textFile";
import type { EditData } from "../../../extension-host/protocol/services";
import { errorMessage, stat } from "../../../platform/ipc";
import { settingValue } from "../../config/settingValue";
import { editors } from "../../editor/editors";
import { createFile, deleteFiles, moveFile } from "../../files/fileOperations";
import { mainLog } from "../../output/output";
import { product } from "../../product";
import { keepForAWhile, monacoRange, monacoUri } from "./documents";

type TextData = Exclude<EditData, { kind: "file" }>;
type FileData = Extract<EditData, { kind: "file" }>;

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

function pathOf(uri: { scheme: string; fsPath: string; toString(): string }): string {
  if (uri.scheme !== "file") throw new Error(`Files can only be made, moved and deleted on the disk, and ${uri.toString()} is elsewhere.`);
  return uri.fsPath;
}

async function changeFile({ from, to, options }: FileData): Promise<void> {
  if (from && to) {
    const [source, target] = [pathOf(from), pathOf(to)];
    if (!options.overwrite && source.toLowerCase() !== target.toLowerCase() && (await exists(target))) {
      if (options.ignoreIfExists) return;
      throw new Error(`${target} exists already.`);
    }
    await moveFile(source, target, options.overwrite);
  } else if (to) {
    const target = pathOf(to);
    if (!options.overwrite && (await exists(target))) {
      if (options.ignoreIfExists) return;
      throw new Error(`${target} exists already.`);
    }
    await createFile(target, options.contents && new Uint8Array(options.contents), { overwrite: options.overwrite });
  } else if (from) {
    const path = pathOf(from);
    if (!(await exists(path))) {
      if (options.ignoreIfNotExists) return;
      throw new Error(`${path} does not exist.`);
    }
    const [failure] = await deleteFiles([path], settingValue("files.enableTrash", true));
    if (failure) throw failure.error;
  }
}

/** A snippet as plain text: only an editor can have its places to fill in. */
const plain = (snippet: string): string => new SnippetParser().parse(snippet).toString();

/** One step to undo for each document. */
async function changeTexts(edits: readonly TextData[], changed: Set<TextFile>): Promise<void> {
  const byFile = new Map<TextFile, TextData[]>();
  for (const edit of edits) {
    const file = await textFiles.openResource(monacoUri(edit.uri));
    if (!byFile.has(file) && !changed.has(file)) keepForAWhile(file);
    byFile.set(file, [...(byFile.get(file) ?? []), edit]);
  }
  for (const file of byFile.keys()) if (file.readonly.peek()) throw new Error(`${file.name.peek()} is read-only.`);
  for (const [file, own] of byFile) {
    const { model } = file;
    changed.add(file);
    model.pushStackElement();
    model.pushEditOperations(
      [],
      own.map((edit) => ({ range: monacoRange(edit.range), text: edit.kind === "snippet" ? plain(edit.snippet) : edit.text })),
      () => null,
    );
    const eol = own.findLast((edit) => edit.kind === "text" && edit.eol);
    if (eol?.kind === "text") model.pushEOL(eol.eol === "\r\n" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
    model.pushStackElement();
  }
}

/** Some edits say that the user has to agree. */
async function confirmed(edits: readonly EditData[], label: string | undefined): Promise<boolean> {
  const asking = [...new Set(edits.flatMap(({ metadata }) => (metadata?.needsConfirmation ? [metadata.description ? `${metadata.label}: ${metadata.description}` : metadata.label] : [])))];
  if (!asking.length) return true;
  const answer = await message(`${label ?? "An extension wants to change files."}\n\n${asking.slice(0, 10).join("\n")}${asking.length > 10 ? `\n… and ${asking.length - 10} more` : ""}`, { title: product.name, kind: "warning", buttons: { ok: "Apply", cancel: "Cancel" } });
  return answer === "Apply" || answer === "Ok";
}

/** False if it could not be done, or the user did not want it. What was changed is not saved, except for a refactoring. */
export async function applyEditData(edits: readonly EditData[], options: { isRefactoring?: boolean; label?: string } = {}): Promise<boolean> {
  if (!(await confirmed(edits, options.label))) return false;
  const changed = new Set<TextFile>();
  const wasDirty = new Set(textFiles.dirtyFiles.peek());
  try {
    for (let i = 0; i < edits.length; ) {
      const edit = edits[i]!;
      if (edit.kind === "file") {
        await changeFile(edit);
        i++;
        continue;
      }
      const texts: TextData[] = [];
      for (let next = edits[i]; next && next.kind !== "file"; next = edits[++i]) texts.push(next);
      await changeTexts(texts, changed);
    }
  } catch (error) {
    mainLog.warn(`An extension's edit could not be applied: ${errorMessage(error)}`);
    return false;
  }
  const open = [...changed].filter((file) => !file.model.isDisposed() && file.dirty.peek());
  if (options.isRefactoring && settingValue("files.refactoring.autoSave", true)) {
    for (const file of open) if (!wasDirty.has(file) && !file.isUntitled) await file.save().catch((error: unknown) => mainLog.warn(`Cannot save ${file.name.peek()}: ${errorMessage(error)}`));
  }
  // What is not saved has to be where the user sees it.
  const shown = new Set(editors.groups.peek().flatMap((group) => group.editors.peek().map(({ input }) => input.id)));
  // Each goes beside the one that is shown, so the last comes first.
  for (const file of open.reverse()) {
    const id = file.resource.toString();
    if (file.dirty.peek() && !shown.has(id)) editors.openInput({ kind: "text", id, file }, { background: true, preview: false });
  }
  return true;
}
