// What Monaco's features need of the window around an editor: the texts of
// other files for peeking, edits of many files for a rename, questions, and
// where links and definitions open. Monaco alone knows only texts that are
// open already, and changes nothing but these (SRS ARC-4).

import { message } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ICodeEditorService } from "monaco-editor/editor/browser/services/codeEditorService";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { IOpenerService } from "monaco-editor/platform/opener/common/opener";
import { externalAddress } from "../../base/address";
import { plural, t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { errorMessage } from "../../platform/ipc";
import { clipboardService } from "../clipboard";
import { settingValue } from "../config/settingValue";
import { applyEditData, showUnsaved } from "../extensions/host/edits";
import { editData } from "../extensions/host/languageData";
import { CELL_SCHEME } from "../notebook/notebookModel";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { editors, type EditorGroup } from "./editors";

type Model = monaco.editor.ITextModel;
type CodeEditor = monaco.editor.ICodeEditor;

const textModelService = {
  /** The text at an address, which stays loaded until whoever asked is done with it. */
  async createModelReference(uri: monaco.Uri) {
    const referenceTo = (model: Model, dispose: () => void) => ({
      object: { textEditorModel: model, isReadonly: () => textFiles.byUri(uri.toString())?.readonly.peek() ?? false, isDisposed: () => model.isDisposed(), onWillDispose: model.onWillDispose.bind(model), dispose: () => undefined },
      dispose,
    });
    // Some texts are no file, such as one side of a comparison.
    const other = textFiles.byUri(uri.toString()) ? null : monaco.editor.getModel(uri);
    if (other) return referenceTo(other, () => undefined);
    // To mark the word at the cursor in all cells, Monaco still asks for the
    // cell that had it when that is gone, and does not expect an error.
    if (uri.scheme === CELL_SCHEME) {
      const nothing = monaco.editor.createModel("", "plaintext");
      return referenceTo(nothing, () => nothing.dispose());
    }
    const file = await textFiles.openResource(uri);
    textFiles.acquire(file);
    let done = false;
    return referenceTo(file.model, () => {
      if (done) return;
      done = true;
      // It can be changed where it is peeked at.
      showUnsaved([file]);
      textFiles.release(file);
    });
  },
  registerTextModelContentProvider: () => ({ dispose: () => undefined }),
  canHandleResource: () => true,
};

/** An edit as Monaco's features make it, or a list of its parts. */
type Edits = monaco.languages.WorkspaceEdit | monaco.languages.WorkspaceEdit["edits"];
interface BulkEditOptions {
  editor?: CodeEditor;
  label?: string;
  quotableLabel?: string;
  /** It may save what it changes, as the setting says. */
  respectAutoSaveConfig?: boolean;
}

const bulkEditService = {
  hasPreviewHandler: () => false,
  setPreviewHandler: () => ({ dispose: () => undefined }),
  async apply(given: Edits, { editor, label, quotableLabel, respectAutoSaveConfig }: BulkEditOptions = {}) {
    const edits = "edits" in given ? given.edits : given;
    for (const edit of edits) {
      if (!("textEdit" in edit) || typeof edit.versionId !== "number") continue;
      const model = monaco.editor.getModel(edit.resource);
      if (model && model.getVersionId() !== edit.versionId) throw new Error(t("The text has changed in the meantime."));
    }
    const { applied, files, count } = await applyEditData(editData(edits), { editor, label: quotableLabel ?? label, isRefactoring: respectAutoSaveConfig });
    return { isApplied: applied, ariaSummary: applied ? (files === 1 ? plural(count, "Made 1 edit in 1 file", "Made {0} edits in 1 file") : t("Made {0} edits in {1} files", count, files)) : "" };
  },
};

interface PromptButton {
  label: string;
  run(state: { checkboxChecked?: boolean }): unknown;
}
const plainLabel = (text: string) => text.replace(/&&/g, "");
const dialogService = {
  async confirm({ message: text, detail, primaryButton }: { message: string; detail?: string; primaryButton?: string }) {
    const ok = plainLabel(primaryButton ?? "OK");
    const answer = await message(detail ? `${text}\n\n${detail}` : text, { title: product.name, buttons: { ok, cancel: t("Cancel") } });
    return { confirmed: answer === ok || answer === "Ok", checkboxChecked: false };
  },
  /** Monaco asks with at most two buttons beside "Cancel", as when undoing in many files. */
  async prompt({ message: text, detail, buttons = [], cancelButton }: { message: string; detail?: string; buttons?: PromptButton[]; cancelButton?: PromptButton | string | boolean }) {
    const [first, second] = buttons;
    const [yes, no] = [plainLabel(first?.label ?? "OK"), second && plainLabel(second.label)];
    const answer = await message(detail ? `${text}\n\n${detail}` : text, { title: product.name, buttons: no ? { yes, no, cancel: t("Cancel") } : { ok: yes, cancel: t("Cancel") } });
    const chosen = answer === yes || answer === "Yes" || answer === "Ok" ? first : answer === no || answer === "No" ? second : typeof cancelButton === "object" ? cancelButton : undefined;
    return { result: await chosen?.run({ checkboxChecked: false }) };
  },
  error: async (text: string, detail?: string) => void (await message(detail ? `${text}\n\n${detail}` : text, { title: product.name, kind: "error" })),
};

/** In place of Monaco's own, by the names it looks them up with. */
export const monacoOverrides = { textModelService, IWorkspaceEditService: bulkEditService, dialogService, clipboardService };

/** How long a tab takes at most to show its text. */
const SHOWN = 2_000;
async function editorWith(group: EditorGroup, uri: string): Promise<CodeEditor | undefined> {
  for (const end = Date.now() + SHOWN; Date.now() < end; await new Promise((done) => setTimeout(done, 5))) {
    const editor = group.view?.codeEditor();
    if (editor?.getModel()?.uri.toString() === uri) return editor;
  }
  return undefined;
}

/** "Go to Definition" and the like: the place opens in a tab, as a preview. */
async function openPlace(uri: monaco.Uri, selection: monaco.IRange | undefined, source: CodeEditor | null, aside: boolean, pinned: boolean): Promise<CodeEditor | null> {
  const from = editors.activeGroup.peek();
  // The tab that one leaves stays.
  const left = from.active.peek();
  if (left && source && source === from.view?.codeEditor() && !settingValue("workbench.editor.enablePreviewFromCodeNavigation", false)) editors.pin(from, left);
  const group = aside ? (editors.neighbourOf(from, "right") ?? editors.splitGroup(from, "right", false)) : from;
  const entry = await editors.openPlace(uri, { group, selection, preview: !pinned });
  const shown = editors.groups.peek().find((one) => one.find(entry.input.id) === entry) ?? group;
  return (await editorWith(shown, uri.toString())) ?? null;
}

const OUTSIDE = new Set(["http", "https", "mailto", "tel"]);
/** Opens an address that is for another app, or says that it is not. */
export async function openOutside(target: string | monaco.Uri): Promise<boolean> {
  const scheme = typeof target === "string" ? /^([a-z][a-z0-9+.-]*):/i.exec(target)?.[1]?.toLowerCase() : target.scheme;
  if (!scheme || !OUTSIDE.has(scheme)) return false;
  await openUrl(typeof target === "string" ? target : externalAddress(target)).catch((error) => notifications.error(errorMessage(error)));
  return true;
}

export function startMonacoBridge(): void {
  StandaloneServices.get(ICodeEditorService).registerCodeEditorOpenHandler(async ({ resource, options }, source, aside) => {
    // In the same text, Monaco moves there itself.
    if (!aside && source?.getModel()?.uri.toString() === resource.toString()) return null;
    const { selection, pinned } = options ?? {};
    const range = selection && { startLineNumber: selection.startLineNumber, startColumn: selection.startColumn, endLineNumber: selection.endLineNumber ?? selection.startLineNumber, endColumn: selection.endColumn ?? selection.startColumn };
    try {
      return await openPlace(resource, range, source, aside ?? false, pinned ?? false);
    } catch (error) {
      notifications.error(t("Cannot open {0}: {1}", resource.scheme === "file" ? resource.fsPath : resource.toString(), errorMessage(error)));
      return null;
    }
  });
  StandaloneServices.get(IOpenerService).registerOpener({ open: openOutside });
}
