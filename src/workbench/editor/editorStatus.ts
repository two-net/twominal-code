// The active editor's status bar entries (cursor position and selection,
// indentation, encoding, line endings, language) and the pickers behind them.

import { effect } from "@preact/signals";
import { t } from "../../base/l10n";
import { activeEditorTick, trackActiveEditor } from "./activeEditor";
import { ENCODINGS, encodingInfo } from "../../editor-core/encoding";
import { knownLanguages, languageFor, languageName } from "../../editor-core/languages";
import { monaco } from "../../editor-core/monaco";
import { changeLineEnds } from "../../editor-core/textEdits";
import { extname } from "../../base/paths";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { notifications } from "../notifications/notifications";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { removeStatusbarItem, setStatusbarItem } from "../statusbar/statusbar";
import { editors, inputFile } from "./editors";
import { startHierarchyKeys } from "./hierarchyKeys";
import { startLanguageStatus } from "./languageStatus";
import { errorMessage } from "../../platform/ipc";

const IDS = ["status.editor.selection", "status.editor.indentation", "status.editor.encoding", "status.editor.eol", "status.editor.mode"];

function visibleColumn(line: string, column: number, tabSize: number): number {
  let visible = 0;
  for (let i = 0; i < column - 1 && i < line.length; i++) {
    visible = line[i] === "\t" ? visible + tabSize - (visible % tabSize) : visible + 1;
  }
  return visible + 1;
}

function selectionText(editor: monaco.editor.ICodeEditor, model: monaco.editor.ITextModel): string {
  const selections = editor.getSelections() ?? [];
  if (selections.length === 0) return "";
  if (selections.length > 1) {
    const chars = selections.reduce((n, s) => n + model.getValueLengthInRange(s), 0);
    return chars ? t("{0} selections ({1} characters selected)", selections.length, chars) : t("{0} selections", selections.length);
  }
  const s = selections[0];
  const line = s.positionLineNumber;
  const col = visibleColumn(model.getLineContent(line), s.positionColumn, model.getOptions().tabSize);
  const chars = model.getValueLengthInRange(s);
  return chars ? t("Ln {0}, Col {1} ({2} selected)", line, col, chars) : t("Ln {0}, Col {1}", line, col);
}

function startItems(): void {
  effect(() => {
    void activeEditorTick.value;
    const entry = editors.activeEntry.value;
    const file = entry ? inputFile(entry.input) : undefined;
    const editor = editors.activeCodeEditor();
    const model = editor?.getModel();
    if (!file || !editor || !model || model !== file.model) {
      IDS.forEach(removeStatusbarItem);
      return;
    }
    const options = model.getOptions();
    setStatusbarItem({
      id: "status.editor.selection",
      text: selectionText(editor, model),
      tooltip: t("Go to Line/Column"),
      command: "workbench.action.gotoLine",
      alignment: "right",
      priority: 100.5,
    });
    setStatusbarItem({
      id: "status.editor.indentation",
      text: options.insertSpaces ? t("Spaces: {0}", options.indentSize) : t("Tab Size: {0}", options.tabSize),
      tooltip: t("Select Indentation"),
      command: "changeEditorIndentation",
      alignment: "right",
      priority: 100.4,
    });
    setStatusbarItem({
      id: "status.editor.encoding",
      text: encodingInfo(file.encoding.value).label,
      tooltip: t("Select Encoding"),
      command: "workbench.action.editor.changeEncoding",
      alignment: "right",
      priority: 100.3,
    });
    setStatusbarItem({
      id: "status.editor.eol",
      text: model.getEOL() === "\n" ? "LF" : "CRLF",
      tooltip: t("Select End of Line Sequence"),
      command: "workbench.action.editor.changeEOL",
      alignment: "right",
      priority: 100.2,
    });
    setStatusbarItem({
      id: "status.editor.mode",
      text: languageName(model.getLanguageId()),
      tooltip: t("Select Language Mode"),
      command: "workbench.action.editor.changeLanguageMode",
      alignment: "right",
      priority: 100,
    });
  });
}

function activeModel(): { editor: monaco.editor.ICodeEditor; model: monaco.editor.ITextModel } | undefined {
  const editor = editors.activeCodeEditor();
  const model = editor?.getModel();
  return editor && model ? { editor, model } : undefined;
}

/** All languages to choose from, by name. */
export const languageItems = (current: string): (QuickPickItem & { languageId: string })[] =>
  knownLanguages()
    .filter((l) => l.aliases?.length)
    .map((l) => ({ label: l.aliases![0], description: l.id === current ? t("({0}) - Configured Language", l.id) : `(${l.id})`, languageId: l.id }))
    .sort((a, b) => a.label.localeCompare(b.label));

async function changeLanguageMode(): Promise<void> {
  const active = activeModel();
  if (!active) return;
  const { model } = active;
  const current = model.getLanguageId();
  const file = inputFile(editors.activeInput!);
  const ext = file?.path ? extname(file.path) : "";
  type Item = QuickPickItem & { languageId?: string; action?: "auto" | "associate" };
  const languages: Item[] = languageItems(current);
  const top: Item[] = [{ label: t("Auto Detect"), action: "auto" }];
  if (ext) top.push({ label: t("Configure File Association for '{0}'...", ext), action: "associate" });
  const chosen = await quickInput.pick<Item>([...top, { ...languages[0], separator: t("languages (identifier)") }, ...languages.slice(1)], {
    placeholder: t("Select Language Mode"),
    matchOnDescription: true,
  });
  if (!chosen) return;
  if (chosen.action === "auto") {
    monaco.editor.setModelLanguage(model, languageFor(file?.path ?? "", model.getLineContent(1)) ?? "plaintext");
    return;
  }
  if (chosen.action === "associate") {
    const language = await quickInput.pick<Item>(languages, { placeholder: t("Select Language Mode to Associate with '{0}'", ext), matchOnDescription: true });
    if (!language?.languageId) return;
    const associations = { ...(configuration.get<Record<string, string>>("files.associations") ?? {}), [`*${ext}`]: language.languageId };
    await configuration.update("files.associations", associations);
    monaco.editor.setModelLanguage(model, language.languageId);
    return;
  }
  if (chosen.languageId) monaco.editor.setModelLanguage(model, chosen.languageId);
}

async function changeEOL(): Promise<void> {
  const active = activeModel();
  if (!active) return;
  const { model } = active;
  const crlf = model.getEOL() === "\r\n";
  const chosen = await quickInput.pick(
    [
      { label: "LF", eol: monaco.editor.EndOfLineSequence.LF },
      { label: "CRLF", eol: monaco.editor.EndOfLineSequence.CRLF },
    ],
    { placeholder: t("Select End of Line Sequence"), activeItem: { label: crlf ? "CRLF" : "LF", eol: 0 } },
  );
  if (!chosen) return;
  changeLineEnds(model, chosen.eol);
}

async function changeEncoding(): Promise<void> {
  const file = editors.activeInput && inputFile(editors.activeInput);
  if (!file) return;
  type Action = QuickPickItem & { action: "reopen" | "save" };
  const actions: Action[] = [{ label: t("Reopen with Encoding"), action: "reopen" }, { label: t("Save with Encoding"), action: "save" }];
  const action = file.isUntitled ? actions[1] : await quickInput.pick(actions, { placeholder: t("Select Action") });
  if (!action) return;
  if (action.action === "reopen" && file.dirty.value) {
    notifications.info(t("Save or revert the file before reopening it with another encoding."));
    return;
  }
  const current = file.encoding.value;
  const items = ENCODINGS.map((e) => ({ label: e.label, description: e.id, id: e.id }));
  const chosen = await quickInput.pick(items, {
    placeholder: action.action === "reopen" ? t("Select File Encoding to Reopen File") : t("Select File Encoding to Save with"),
    matchOnDescription: true,
    activeItem: items.find((i) => i.id === current),
  });
  if (!chosen) return;
  try {
    if (action.action === "reopen") await file.reopenWithEncoding(chosen.id);
    else file.setEncodingForSave(chosen.id);
  } catch (err) {
    notifications.error(t("Cannot reopen '{0}': {1}", file.name.value, errorMessage(err)));
  }
}

async function changeIndentation(): Promise<void> {
  const active = activeModel();
  if (!active) return;
  const { editor, model } = active;
  type Item = QuickPickItem & { run: () => unknown };
  const pickSize = async (insertSpaces: boolean) => {
    const current = model.getOptions().tabSize;
    const sizes = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ label: String(n), description: n === current ? t("Configured Tab Size") : undefined }));
    const size = await quickInput.pick(sizes, { placeholder: t("Select Tab Size for the Current File"), activeItem: sizes[current - 1] });
    if (size) model.updateOptions({ tabSize: Number(size.label), indentSize: Number(size.label), insertSpaces });
  };
  const run = (id: string) => () => editor.getAction(id)?.run();
  const items: Item[] = [
    { label: t("Indent Using Spaces"), run: () => pickSize(true) },
    { label: t("Indent Using Tabs"), run: () => pickSize(false) },
    { label: t("Change Tab Display Size"), run: () => pickSize(model.getOptions().insertSpaces) },
    { label: t("Detect Indentation from Content"), separator: t("change view"), run: run("editor.action.detectIndentation") },
    { label: t("Convert Indentation to Spaces"), separator: t("convert file"), run: run("editor.action.indentationToSpaces") },
    { label: t("Convert Indentation to Tabs"), run: run("editor.action.indentationToTabs") },
    { label: t("Trim Trailing Whitespace"), run: run("editor.action.trimTrailingWhitespace") },
  ];
  const chosen = await quickInput.pick(items, { placeholder: t("Select Action"), keepOrder: true });
  await chosen?.run();
}

export function startEditorStatus(): void {
  registerCommand({ id: "workbench.action.editor.changeLanguageMode", title: t("Change Language Mode"), run: changeLanguageMode });
  registerCommand({ id: "workbench.action.editor.changeEOL", title: t("Change End of Line Sequence"), run: changeEOL });
  registerCommand({ id: "workbench.action.editor.changeEncoding", title: t("Change File Encoding"), run: changeEncoding });
  registerCommand({ id: "changeEditorIndentation", title: t("Change Indentation"), run: changeIndentation });
  trackActiveEditor();
  startItems();
  startLanguageStatus();
  startHierarchyKeys();
}
