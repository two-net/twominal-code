// The active editor's status bar entries (cursor position and selection,
// indentation, encoding, line endings, language) and the pickers behind them.

import { effect, signal } from "@preact/signals";
import { ENCODINGS, encodingInfo } from "../../editor-core/encoding";
import { languageName, monaco } from "../../editor-core/monaco";
import { extname, basename } from "../../base/paths";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { notifications } from "../notifications/notifications";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { removeStatusbarItem, setStatusbarItem } from "../statusbar/statusbar";
import { editors, inputFile } from "./editors";
import { errorMessage } from "../../platform/ipc";

const IDS = ["status.editor.selection", "status.editor.indentation", "status.editor.encoding", "status.editor.eol", "status.editor.mode"];

/** Bumped when the active editor's cursor, model or options change. */
const editorTick = signal(0);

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
    return `${selections.length} selections${chars ? ` (${chars} characters selected)` : ""}`;
  }
  const s = selections[0];
  const line = s.positionLineNumber;
  const col = visibleColumn(model.getLineContent(line), s.positionColumn, model.getOptions().tabSize);
  const chars = model.getValueLengthInRange(s);
  return `Ln ${line}, Col ${col}${chars ? ` (${chars} selected)` : ""}`;
}

function startTracking(): void {
  let attached: monaco.editor.ICodeEditor | undefined;
  let listeners: monaco.IDisposable[] = [];
  const attach = (editor: monaco.editor.ICodeEditor | undefined) => {
    if (editor === attached) return;
    for (const l of listeners) l.dispose();
    attached = editor;
    listeners = editor
      ? [
          editor.onDidChangeCursorSelection(() => editorTick.value++),
          editor.onDidChangeModel(() => editorTick.value++),
          editor.onDidChangeModelOptions(() => editorTick.value++),
          editor.onDidChangeModelLanguage(() => editorTick.value++),
          editor.onDidChangeModelContent((e) => {
            if (e.eol) editorTick.value++;
          }),
          editor.onDidDispose(() => attach(undefined)),
        ]
      : [];
    editorTick.value++;
  };
  effect(() => {
    void editors.activeEntry.value;
    void editors.activeGroup.value.viewVersion.value;
    // The group's view sets its editor's model in its own effect: look after it.
    queueMicrotask(() => attach(editors.activeCodeEditor()));
  });
}

function startItems(): void {
  effect(() => {
    void editorTick.value;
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
      tooltip: "Go to Line/Column",
      command: "workbench.action.gotoLine",
      alignment: "right",
      priority: 100.5,
    });
    setStatusbarItem({
      id: "status.editor.indentation",
      text: options.insertSpaces ? `Spaces: ${options.indentSize}` : `Tab Size: ${options.tabSize}`,
      tooltip: "Select Indentation",
      command: "changeEditorIndentation",
      alignment: "right",
      priority: 100.4,
    });
    setStatusbarItem({
      id: "status.editor.encoding",
      text: encodingInfo(file.encoding.value).label,
      tooltip: "Select Encoding",
      command: "workbench.action.editor.changeEncoding",
      alignment: "right",
      priority: 100.3,
    });
    setStatusbarItem({
      id: "status.editor.eol",
      text: model.getEOL() === "\n" ? "LF" : "CRLF",
      tooltip: "Select End of Line Sequence",
      command: "workbench.action.editor.changeEOL",
      alignment: "right",
      priority: 100.2,
    });
    setStatusbarItem({
      id: "status.editor.mode",
      text: languageName(model.getLanguageId()),
      tooltip: "Select Language Mode",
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

async function changeLanguageMode(): Promise<void> {
  const active = activeModel();
  if (!active) return;
  const { model } = active;
  const current = model.getLanguageId();
  const file = inputFile(editors.activeInput!);
  const ext = file?.path ? extname(file.path) : "";
  type Item = QuickPickItem & { languageId?: string; action?: "auto" | "associate" };
  const languages: Item[] = monaco.languages
    .getLanguages()
    .filter((l) => l.aliases?.length)
    .map((l) => ({
      label: l.aliases![0],
      description: l.id === current ? `(${l.id}) - Configured Language` : `(${l.id})`,
      languageId: l.id,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const top: Item[] = [{ label: "Auto Detect", action: "auto" }];
  if (ext) top.push({ label: `Configure File Association for '${ext}'...`, action: "associate" });
  const chosen = await quickInput.pick<Item>([...top, { ...languages[0], separator: "languages (identifier)" }, ...languages.slice(1)], {
    placeholder: "Select Language Mode",
    matchOnDescription: true,
  });
  if (!chosen) return;
  if (chosen.action === "auto") {
    const guess = monaco.languages.getLanguages().find((l) => l.extensions?.includes(ext) || l.filenames?.includes(basename(file?.path ?? "")));
    monaco.editor.setModelLanguage(model, guess?.id ?? "plaintext");
    return;
  }
  if (chosen.action === "associate") {
    const language = await quickInput.pick<Item>(languages, { placeholder: `Select Language Mode to Associate with '${ext}'`, matchOnDescription: true });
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
    { placeholder: "Select End of Line Sequence", activeItem: { label: crlf ? "CRLF" : "LF", eol: 0 } },
  );
  if (!chosen) return;
  model.pushStackElement();
  model.pushEOL(chosen.eol);
  model.pushStackElement();
}

async function changeEncoding(): Promise<void> {
  const file = editors.activeInput && inputFile(editors.activeInput);
  if (!file) return;
  type Action = QuickPickItem & { action: "reopen" | "save" };
  const actions: Action[] = [{ label: "Reopen with Encoding", action: "reopen" }, { label: "Save with Encoding", action: "save" }];
  const action = file.isUntitled ? actions[1] : await quickInput.pick(actions, { placeholder: "Select Action" });
  if (!action) return;
  if (action.action === "reopen" && file.dirty.value) {
    notifications.info("Save or revert the file before reopening it with another encoding.");
    return;
  }
  const current = file.encoding.value;
  const items = ENCODINGS.map((e) => ({ label: e.label, description: e.id, id: e.id }));
  const chosen = await quickInput.pick(items, {
    placeholder: action.action === "reopen" ? "Select File Encoding to Reopen File" : "Select File Encoding to Save with",
    matchOnDescription: true,
    activeItem: items.find((i) => i.id === current),
  });
  if (!chosen) return;
  try {
    if (action.action === "reopen") await file.reopenWithEncoding(chosen.id);
    else file.setEncodingForSave(chosen.id);
  } catch (err) {
    notifications.error(`Cannot reopen '${file.name.value}': ${errorMessage(err)}`);
  }
}

async function changeIndentation(): Promise<void> {
  const active = activeModel();
  if (!active) return;
  const { editor, model } = active;
  type Item = QuickPickItem & { run: () => unknown };
  const pickSize = async (insertSpaces: boolean) => {
    const current = model.getOptions().tabSize;
    const sizes = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ label: String(n), description: n === current ? "Configured Tab Size" : undefined }));
    const size = await quickInput.pick(sizes, { placeholder: "Select Tab Size for the Current File", activeItem: sizes[current - 1] });
    if (size) model.updateOptions({ tabSize: Number(size.label), indentSize: Number(size.label), insertSpaces });
  };
  const run = (id: string) => () => editor.getAction(id)?.run();
  const items: Item[] = [
    { label: "Indent Using Spaces", run: () => pickSize(true) },
    { label: "Indent Using Tabs", run: () => pickSize(false) },
    { label: "Change Tab Display Size", run: () => pickSize(model.getOptions().insertSpaces) },
    { label: "Detect Indentation from Content", separator: "change view", run: run("editor.action.detectIndentation") },
    { label: "Convert Indentation to Spaces", separator: "convert file", run: run("editor.action.indentationToSpaces") },
    { label: "Convert Indentation to Tabs", run: run("editor.action.indentationToTabs") },
    { label: "Trim Trailing Whitespace", run: run("editor.action.trimTrailingWhitespace") },
  ];
  const chosen = await quickInput.pick(items, { placeholder: "Select Action", keepOrder: true });
  await chosen?.run();
}

async function gotoLine(): Promise<void> {
  const active = activeModel();
  if (!active) return;
  const { editor, model } = active;
  const position = editor.getPosition();
  const value = await quickInput.input({
    placeholder: `Current Line: ${position?.lineNumber ?? 1}, Character: ${position?.column ?? 1}. Type a line number between 1 and ${model.getLineCount()} to navigate to.`,
    validate: (v) => (!v || /^\d+(\s*[:,]\s*\d+)?$/.test(v.trim()) ? undefined : "Type a line number, or line:column."),
  });
  if (!value) return;
  const [line, column] = value.split(/[:,]/).map((n) => Number(n.trim()));
  const target = { lineNumber: Math.min(Math.max(1, line), model.getLineCount()), column: Math.max(1, column || 1) };
  editor.setPosition(target);
  editor.revealPositionInCenter(target);
  editor.focus();
}

export function startEditorStatus(): void {
  registerCommand({ id: "workbench.action.editor.changeLanguageMode", title: "Change Language Mode", run: changeLanguageMode });
  registerCommand({ id: "workbench.action.editor.changeEOL", title: "Change End of Line Sequence", run: changeEOL });
  registerCommand({ id: "workbench.action.editor.changeEncoding", title: "Change File Encoding", run: changeEncoding });
  registerCommand({ id: "changeEditorIndentation", title: "Change Indentation", run: changeIndentation });
  registerCommand({ id: "workbench.action.gotoLine", title: "Go to Line/Column...", category: "Go", run: gotoLine });
  startTracking();
  startItems();
}
