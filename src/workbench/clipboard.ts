// The system's clipboard for Monaco and for text fields (SRS §4.4).
//
// ⌘C and ⌘V are the menu bar's, and the web view does them itself. A command
// from the palette or from another key comes too late for that: a page may
// write to the clipboard only right after a key or a click, and may read it
// only after a question. The app may do both at any time.

import { readText, writeImage, writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { MultiCommand } from "monaco-editor/editor/browser/editorExtensions";
import { ICodeEditorService } from "monaco-editor/editor/browser/services/codeEditorService";
import { CopyAction, CutAction } from "monaco-editor/editor/contrib/clipboard/browser/clipboard";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { isWindows } from "../base/os";
import { monaco } from "../editor-core/monaco";
import { clipboardFiles, clipboardSetFiles } from "../platform/ipc";
import { executeCommand } from "./commands";

/** What the plugin gives no answer for is no text. */
const textOfClipboard = () => readText().catch(() => "");

const inMemory = new Map<string, string>();
/** In place of Monaco's own, which has only what a page may do. */
export const clipboardService = {
  /** Undefined in an editor, where Monaco pastes what `readText` gives. */
  triggerPaste: (): Promise<void> | undefined => (focusedEditor() ? undefined : pasteIntoField()),
  writeText: async (text: string, type?: string): Promise<void> => void (type ? inMemory.set(type, text) : await writeText(text)),
  readText: async (type?: string): Promise<string> => (type ? (inMemory.get(type) ?? "") : textOfClipboard()),
  readFindText: async (): Promise<string> => inMemory.get("find") ?? "",
  writeFindText: async (text: string): Promise<void> => void inMemory.set("find", text),
  writeResources: (resources: monaco.Uri[]): Promise<void> => clipboardSetFiles(resources.map(({ fsPath }) => fsPath)),
  readResources: async (): Promise<monaco.Uri[]> => (await clipboardFiles()).map((path) => monaco.Uri.file(path)),
  hasResources: async (): Promise<boolean> => (await clipboardFiles()).length > 0,
  readImage: async (): Promise<Uint8Array> => new Uint8Array(),
  writeImage: async (data: Uint8Array | Promise<Uint8Array>): Promise<void> => writeImage(await data),
};

function focusedEditor(): monaco.editor.ICodeEditor | undefined {
  const editor = StandaloneServices.get(ICodeEditorService).getFocusedCodeEditor();
  return editor?.hasTextFocus() && editor.getModel() ? editor : undefined;
}

type Field = HTMLInputElement | HTMLTextAreaElement;
const isField = (element: Element | null): element is Field => element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement;

async function pasteIntoField(): Promise<void> {
  const target = document.activeElement;
  // A terminal decides itself what a program gets, such as brackets around it.
  if (target?.closest(".xterm")) return executeCommand("workbench.action.terminal.paste");
  if (!isField(target) && !(target instanceof HTMLElement && target.isContentEditable)) return;
  const text = await textOfClipboard();
  // This keeps the field's undo, and tells it like a key does.
  if (text && document.activeElement === target) document.execCommand("insertText", false, text);
}

/** Has the page copy or cut by itself, and says whether it did. */
function byThePage(what: "copy" | "cut"): boolean {
  let did = false;
  const heard = () => void (did = true);
  document.addEventListener(what, heard, true);
  document.execCommand(what);
  document.removeEventListener(what, heard, true);
  return did;
}

/** What is selected where the focus is, outside an editor. */
function selectedText(): string {
  const at = document.activeElement;
  // A password does not leave its field.
  if (isField(at)) return at.type === "password" ? "" : at.value.slice(at.selectionStart ?? 0, at.selectionEnd ?? 0);
  return document.getSelection()?.toString() ?? "";
}

/** The selected text, or whole lines where nothing is selected, as Monaco copies it. */
function selectedInEditor(editor: monaco.editor.ICodeEditor): string {
  const model = editor.getModel()!;
  const selections = [...(editor.getSelections() ?? [])].sort(monaco.Range.compareRangesUsingStarts);
  if (selections.some((selection) => !selection.isEmpty())) return selections.map((selection) => model.getValueInRange(selection)).join(model.getEOL());
  if (!editor.getOption(monaco.editor.EditorOption.emptySelectionClipboard)) return "";
  return [...new Set(selections.map(({ startLineNumber }) => startLineNumber))].map((line) => model.getLineContent(line) + model.getEOL()).join("");
}

function copy(cut: boolean): void {
  if (byThePage(cut ? "cut" : "copy")) return;
  const editor = focusedEditor();
  const text = editor ? selectedInEditor(editor) : selectedText();
  if (!text) return;
  void writeText(text);
  if (!cut) return;
  if (editor) editor.trigger("keyboard", "cut", undefined);
  else if (isField(document.activeElement)) document.execCommand("delete");
}

/** Above what Monaco does, and below the pages of extensions. */
const PRIORITY = 20_000;
export function startClipboard(): void {
  // There the page may always, and Monaco has its own way to ask for it.
  if (isWindows()) return;
  const does = (command: MultiCommand | undefined, run: () => void) => command?.addImplementation(PRIORITY, "system-clipboard", () => (run(), true));
  does(CopyAction, () => copy(false));
  does(CutAction, () => copy(true));
}
