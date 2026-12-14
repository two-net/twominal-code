// What keys, menus and extensions do with the cells of notebooks (SRS
// EXT-15). The commands have VS Code's ids, as extensions run them, too.
// They are about the cells they are given, or else those that are selected
// in the active editor.

import { effect, untracked } from "@preact/signals";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { RedoCommand, SelectAllCommand, UndoCommand } from "monaco-editor/editor/browser/editorExtensions";
import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands";
import { t } from "../../base/l10n";
import { languageName } from "../../editor-core/languages";
import { monaco } from "../../editor-core/monaco";
import { Reference } from "../../extension-host/client/sharedTypes";
import { CODE, MARKUP, type CellContent, type CellKind } from "../../extension-host/protocol/notebooks";
import { registerCommand, type CommandDescriptor } from "../commands";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { languageItems } from "../editor/editorStatus";
import { registerDefaultKeybindings } from "../keybindings/defaults";
import { quickInput } from "../quickinput/quickinput";
import { ask } from "../ui/ask";
import { showContextMenu } from "../ui/contextMenu";
import { cellContext, newCell } from "./CellView";
import { interrupt, kernelOf, kernelsFor, likelyKernel, pickKernel, runCells, selectKernel } from "./kernels";
import type { Notebook } from "./notebookFile";
import { activeNotebookView, viewsOf } from "./notebookInput";
import type { Cell } from "./notebookModel";
import { notebooks } from "./notebooks";
import { REVEAL, type NotebookView } from "./notebookView";
import { outputMenu, startOutputActions } from "./outputActions";

// ---- What a command is about ----

interface Target {
  notebook: Notebook;
  /** An editor that shows it. */
  view: NotebookView | undefined;
  cells: Cell[];
}
type Address = { toString(): string };
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/**
 * What a command is about, or else what is selected. Extensions name a
 * notebook, cells by `{ ranges, document }`, or a range and its notebook
 * (`of`); the app's menus name one cell.
 */
function targetOf(given?: unknown, of?: unknown): Target | undefined {
  const active = untracked(activeNotebookView);
  const about = (notebook: Notebook | undefined, cells?: (notebook: Notebook) => Cell[]): Target | undefined => {
    if (!notebook) return undefined;
    const view = active?.notebook === notebook ? active : viewsOf(notebook)[0];
    return { notebook, view, cells: cells ? cells(notebook) : view ? view.selectedCells : [...notebook.cells.peek()] };
  };
  if (given instanceof Reference && given.kind === "notebookCell") {
    const { uri, handle } = given.data as { uri: Address; handle: number };
    const named = notebooks.get(uri)?.byHandle(handle);
    // A menu on one of several selected cells is about all of them.
    const all = named && active?.selected.peek().has(named) ? active.selectedCells : named ? [named] : [];
    return named && about(notebooks.get(uri), () => all);
  }
  if (given instanceof monaco.Uri) return about(notebooks.get(given));
  if (isObject(given)) {
    const { document, notebookEditor } = given;
    const uri = document ?? of ?? (isObject(notebookEditor) ? notebookEditor.notebookUri : undefined);
    const ranges = given.ranges ?? (typeof given.start === "number" && typeof given.end === "number" ? [given] : undefined);
    const notebook = uri ? notebooks.get(uri as Address) : active?.notebook;
    if (Array.isArray(ranges)) return about(notebook, ({ cells }) => (ranges as { start: number; end: number }[]).flatMap(({ start, end }) => cells.peek().slice(start, end)));
    if (uri) return about(notebook);
  }
  return about(active?.notebook);
}
/** The last of the cells, where one goes on after them. */
const lastOf = ({ notebook, cells }: Target) => Math.max(-1, ...cells.map((cell) => notebook.cells.peek().indexOf(cell)));
const firstOf = ({ notebook, cells }: Target) => Math.min(...cells.map((cell) => notebook.cells.peek().indexOf(cell)).filter((i) => i >= 0));

// ---- What they do ----

/** Code runs, and text is shown rendered. */
async function execute({ notebook, view, cells }: Target): Promise<void> {
  view?.closeSource(cells.filter((cell) => !cell.isCode));
  await runCells(notebook, cells);
}

function insert(kind: CellKind, below: boolean) {
  return (given?: unknown) => {
    const target = targetOf(given);
    if (!target?.view) return;
    const at = target.cells.length ? (below ? lastOf(target) + 1 : firstOf(target)) : below ? target.notebook.cells.peek().length : 0;
    newCell(target.view, kind, at);
  };
}

async function remove(target: Target): Promise<void> {
  const { notebook, cells, view } = target;
  if (!cells.length) return;
  if (cells.some((cell) => cell.run.peek()) && settingValue("notebook.confirmDeleteRunningCell", true)) {
    if ((await ask("A cell that is still running would be deleted. Delete it anyway?", "warning", ["Delete", "Cancel"])) !== 0) return;
  }
  const next = firstOf(target);
  notebook.edit(() => {
    for (const cell of cells) notebook.replace(notebook.cells.peek().indexOf(cell), 1, []);
  });
  const now = notebook.cells.peek();
  const cell = now[Math.min(next, now.length - 1)];
  if (cell) view?.focus(cell, { reveal: REVEAL.default });
}

/** Another kind or language is another cell, as extensions see it. */
function changeKind(kind: CellKind, language?: string) {
  return (target: Target): void => {
    const { notebook, view } = target;
    const cells = target.cells.filter((cell) => cell.kind !== kind || (language !== undefined && cell.language.peek() !== language));
    if (!cells.length) return;
    const editing = view?.mode.peek() === "edit" && cells.includes(view.focused.peek()!);
    const code = notebook.cells.peek().find((cell) => cell.isCode)?.language.peek() ?? view?.defaultLanguage() ?? "plaintext";
    const made: Cell[] = [];
    notebook.edit(() => {
      for (const cell of cells) {
        const to = language ?? (kind === MARKUP ? "markdown" : code);
        if (cell.kind === kind) notebook.setLanguage(cell, to);
        else made.push(...notebook.replace(notebook.cells.peek().indexOf(cell), 1, [{ kind, text: cell.model.getValue(), language: to, metadata: cell.metadata.peek(), outputs: [] }]));
      }
    });
    if (!view || !made.length) return;
    view.focus(made[0]!, { mode: editing ? "edit" : "command" });
    if (!editing) view.selected.value = new Set(made);
    view.takeFocus();
  };
}

const PLAIN_TEXT = /^plaintext$/;
async function changeLanguage(target: Target): Promise<void> {
  const [cell] = target.cells;
  if (!cell) return;
  const current = cell.language.peek();
  type Item = ReturnType<typeof languageItems>[number];
  const item = (languageId: string): Item => ({ label: languageName(languageId), description: languageId === current ? t("({0}) - Current Language", languageId) : `(${languageId})`, languageId });
  const kernel = likelyKernel(target.notebook)?.data.languages ?? [];
  const top = [...new Set([...kernel, "markdown", ...target.notebook.cells.peek().map(({ language }) => language.peek())])].filter((id) => !PLAIN_TEXT.test(id)).map(item);
  const rest = languageItems(current).filter(({ languageId }) => !top.some((one) => one.languageId === languageId));
  const chosen = await quickInput.pick<Item>([...top, { ...rest[0]!, separator: t("languages (identifier)") }, ...rest.slice(1)], { placeholder: t("Select Cell Language Mode"), matchOnDescription: true });
  if (chosen) changeKind(chosen.languageId === "markdown" ? MARKUP : CODE, chosen.languageId)(target);
}

function split({ notebook, view, cells }: Target): void {
  const cell = cells.length === 1 ? cells[0]! : view?.focused.peek();
  const editor = view?.editorOf(cell);
  if (!cell || !editor) return;
  const { model } = cell;
  const all = model.getValue();
  const places = [...new Set((editor.getSelections() ?? []).flatMap((one) => [one.getStartPosition(), one.getEndPosition()]).map((place) => model.getOffsetAt(place)))].sort((a, b) => a - b).filter((at) => at > 0 && at < all.length);
  // The line break where it is split goes.
  const parts = [0, ...places].map((from, i, starts) => all.slice(from, starts[i + 1]).replace(i ? /^\r?\n/ : /$^/, "").replace(i < starts.length - 1 ? /\r?\n$/ : /$^/, ""));
  if (parts.length < 2) parts.push("");
  const { content } = cell;
  // What came out belongs to all of it, so it stays at its end.
  const made = notebook.replace(notebook.cells.peek().indexOf(cell), 1, parts.map((text, i): CellContent => ({ ...content, text, ...(i < parts.length - 1 && { outputs: [], summary: undefined }) })));
  view?.focus(made.at(-1)!, { mode: "edit" });
  view?.takeFocus();
}

function join(below: boolean) {
  return (target: Target): void => {
    const { notebook, view } = target;
    const all = notebook.cells.peek();
    // Those that are selected become one, or the one and its neighbour.
    const [from, to] = target.cells.length > 1 ? [firstOf(target), lastOf(target)] : below ? [lastOf(target), lastOf(target) + 1] : [firstOf(target) - 1, firstOf(target)];
    const cells = all.slice(Math.max(0, from), to + 1);
    if (from < 0 || cells.length < 2 || cells.some((cell) => cell.kind !== cells[0]!.kind)) return;
    const { content } = cells[0]!;
    const [made] = notebook.replace(from, cells.length, [{ ...content, text: cells.map((cell) => cell.model.getValue()).join("\n"), outputs: cells.flatMap((cell) => cell.outputs.peek()), summary: undefined }]);
    const editing = view?.mode.peek() === "edit";
    view?.focus(made!, { mode: editing ? "edit" : "command" });
    view?.takeFocus();
  };
}

function move(by: 1 | -1) {
  return (target: Target): void => {
    const [from, to] = [firstOf(target), lastOf(target) + 1];
    const { notebook, view, cells } = target;
    if (by < 0 ? from <= 0 : to >= notebook.cells.peek().length) return;
    // Cells between those that are selected come along.
    notebook.move(from, to - from, by < 0 ? from - 1 : to + 1);
    if (cells[0]) view?.page?.reveal(by < 0 ? cells[0] : cells.at(-1)!, REVEAL.default);
  };
}

/** The content with new outputs, as their ids are only there once. */
const copyOf = ({ content }: Cell): CellContent => ({ ...content, outputs: content.outputs.map((output) => ({ ...output, id: crypto.randomUUID() })) });
let copied: readonly CellContent[] = [];
async function copy({ cells }: Target): Promise<void> {
  if (!cells.length) return;
  copied = cells.map((cell) => cell.content);
  await writeText(cells.map((cell) => cell.model.getValue()).join("\n\n"));
}
function paste(below: boolean) {
  return (target: Target): void => {
    if (!copied.length) return;
    const at = target.cells.length ? (below ? lastOf(target) + 1 : firstOf(target)) : target.notebook.cells.peek().length;
    put(target, at, copied.map((content) => ({ ...content, outputs: content.outputs.map((output) => ({ ...output, id: crypto.randomUUID() })) })));
  };
}
function put({ notebook, view }: Target, at: number, contents: readonly CellContent[]): void {
  const made = notebook.replace(at, 0, contents);
  view?.focus(made[0]!, { reveal: REVEAL.default });
  if (view) view.selected.value = new Set(made);
}

/** Goes on in the cell below, which is a new one at the end. */
function selectBelow(target: Target): void {
  const { notebook, view } = target;
  if (!view) return;
  const cells = notebook.cells.peek();
  const next = cells[lastOf(target) + 1];
  if (!next) return void newCell(view, CODE, cells.length);
  view.focus(next, { reveal: REVEAL.default });
  view.takeFocus();
}

// ---- Their names and keys ----

const LIST = "notebookCellListFocused";
const EDITOR = "notebookCellEditorFocused";
const ANY = `${LIST} || ${EDITOR}`;
/** Above what Monaco does in its editors with the same keys, and below what closes its boxes. */
const IN_EDITOR = 190;

const all = (key: string) => ({ mac: key, win: key, linux: key });
const cmd = (key: string) => ({ mac: `cmd+${key}`, win: `ctrl+${key}`, linux: `ctrl+${key}` });

export function startNotebookCommands(): void {
  const add = (id: string, title: string, run: (...args: unknown[]) => unknown, more: Partial<CommandDescriptor> = {}) => registerCommand({ id, title, category: t("Notebook"), precondition: "activeNotebookType", run, ...more });
  const on = (run: (target: Target) => unknown) => (given?: unknown, of?: unknown) => {
    const target = targetOf(given, of);
    return target && run(target);
  };

  add("notebook.cell.execute", t("Execute Cell"), on(execute));
  add("notebook.cell.executeAndSelectBelow", t("Execute Notebook Cell and Select Below"), on((target) => {
    const running = execute(target);
    selectBelow(target);
    return running;
  }));
  add("notebook.cell.executeAndInsertBelow", t("Execute Notebook Cell and Insert Below"), on((target) => {
    const running = execute(target);
    if (target.view) newCell(target.view, target.cells.at(-1)?.kind ?? CODE, lastOf(target) + 1);
    return running;
  }));
  add("notebook.cell.executeCellsAbove", t("Execute Above Cells"), on((target) => execute({ ...target, cells: target.notebook.cells.peek().slice(0, firstOf(target)) })));
  add("notebook.cell.executeCellAndBelow", t("Execute Cell and Below"), on((target) => execute({ ...target, cells: target.notebook.cells.peek().slice(firstOf(target)) })));
  add("notebook.execute", t("Run All"), on((target) => execute({ ...target, cells: [...target.notebook.cells.peek()] })));
  add("notebook.renderAllMarkdownCells", t("Render All Markdown Cells"), on(({ notebook, view }) => view?.closeSource(notebook.cells.peek().filter((cell) => !cell.isCode))));
  add("notebook.cell.cancelExecution", t("Stop Cell Execution"), on(({ notebook, cells }) => interrupt(notebook, cells)));
  for (const id of ["notebook.cancelExecution", "notebook.interruptExecution"]) add(id, t("Interrupt"), on(({ notebook }) => interrupt(notebook)), { f1: id === "notebook.cancelExecution" });
  add("notebook.selectKernel", t("Select Notebook Kernel"), async (given?: unknown) => {
    const target = targetOf(given);
    if (!target) return false;
    // An extension names one of its own: `{ id, extension }`.
    const { id, extension } = (isObject(given) ? given : {}) as { id?: string; extension?: string };
    const known = id === undefined ? undefined : kernelsFor(target.notebook).find(({ data }) => data.id === `${extension}/${id}` || data.id === id);
    if (known) selectKernel(target.notebook, known.data.id);
    return known ? true : !!(await pickKernel(target.notebook));
  });

  add("notebook.cell.insertCodeCellAbove", t("Insert Code Cell Above"), insert(CODE, false));
  add("notebook.cell.insertCodeCellBelow", t("Insert Code Cell Below"), insert(CODE, true));
  add("notebook.cell.insertMarkdownCellAbove", t("Insert Markdown Cell Above"), insert(MARKUP, false));
  add("notebook.cell.insertMarkdownCellBelow", t("Insert Markdown Cell Below"), insert(MARKUP, true));
  add("notebook.cell.delete", t("Delete Cell"), on(remove));
  add("notebook.cell.moveUp", t("Move Cell Up"), on(move(-1)));
  add("notebook.cell.moveDown", t("Move Cell Down"), on(move(1)));
  add("notebook.cell.copyUp", t("Copy Cell Up"), on((target) => put(target, firstOf(target), target.cells.map(copyOf))));
  add("notebook.cell.copyDown", t("Copy Cell Down"), on((target) => put(target, lastOf(target) + 1, target.cells.map(copyOf))));
  add("notebook.cell.copy", t("Copy Cell"), on(copy));
  add("notebook.cell.cut", t("Cut Cell"), on(async (target) => {
    await copy(target);
    await remove(target);
  }));
  add("notebook.cell.paste", t("Paste Cell"), on(paste(true)));
  add("notebook.cell.pasteAbove", t("Paste Cell Above"), on(paste(false)));
  add("notebook.cell.split", t("Split Cell"), on(split));
  add("notebook.cell.joinAbove", t("Join With Previous Cell"), on(join(false)));
  add("notebook.cell.joinBelow", t("Join With Next Cell"), on(join(true)));
  add("notebook.cell.joinSelected", t("Join Selected Cells"), on(join(true)));
  add("notebook.cell.changeToCode", t("Change Cell to Code"), on(changeKind(CODE)));
  add("notebook.cell.changeToMarkdown", t("Change Cell to Markdown"), on(changeKind(MARKUP)));
  add("notebook.cell.changeLanguage", t("Change Cell Language"), on(changeLanguage));

  add("notebook.cell.clearOutputs", t("Clear Cell Outputs"), on(({ notebook, cells }) => notebook.clearOutputs(cells)));
  add("notebook.clearAllCellsOutputs", t("Clear All Outputs"), on(({ notebook }) => notebook.clearOutputs()));
  add("notebook.cell.outputActions", t("Show Cell Output Actions"), on(({ cells }) => cells[0] && showContextMenu([...outputMenu(cells[0]), "-", { label: t("Collapse Cell Output"), command: "notebook.cell.collapseCellOutput" }, { label: t("Clear Cell Outputs"), command: "notebook.cell.clearOutputs" }])), { precondition: "notebookCellHasOutputs" });

  const hide = (what: "inputs" | "outputs", hidden: boolean, whole = false) => on(({ notebook, view, cells }) => view?.setHidden(what, (whole ? notebook.cells.peek() : cells).filter((cell) => (what === "inputs" ? cell.isCode : cell.outputs.peek().length)), hidden));
  add("notebook.cell.collapseCellInput", t("Collapse Cell Input"), hide("inputs", true));
  add("notebook.cell.expandCellInput", t("Expand Cell Input"), hide("inputs", false));
  add("notebook.cell.collapseCellOutput", t("Collapse Cell Output"), hide("outputs", true));
  add("notebook.cell.expandCellOutput", t("Expand Cell Output"), hide("outputs", false));
  add("notebook.cell.collapseAllCellInputs", t("Collapse All Cell Inputs"), hide("inputs", true, true));
  add("notebook.cell.expandAllCellInputs", t("Expand All Cell Inputs"), hide("inputs", false, true));
  add("notebook.cell.collapseAllCellOutputs", t("Collapse All Cell Outputs"), hide("outputs", true, true));
  add("notebook.cell.expandAllCellOutputs", t("Expand All Cell Outputs"), hide("outputs", false, true));
  add("notebook.cell.toggleOutputs", t("Toggle Outputs"), on(({ view, cells }) => view?.setHidden("outputs", cells, !cells.every((cell) => view.hiddenOutputs.peek().has(cell)))));
  add("notebook.toggleLineNumbers", t("Toggle Notebook Line Numbers"), () => configuration.update("notebook.lineNumbers", settingValue<string>("notebook.lineNumbers", "off") === "on" ? "off" : "on"));

  add("notebook.cell.edit", t("Edit Cell"), on(({ view, cells }) => {
    const cell = cells.length === 1 ? cells[0] : view?.focused.peek();
    if (!cell) return;
    view?.focus(cell, { mode: "edit" });
    view?.takeFocus();
  }));
  add("notebook.cell.quitEdit", t("Stop Editing Cell"), on(({ view, cells }) => {
    const cell = cells[0] ?? view?.focused.peek();
    if (!cell || !view) return;
    view.closeSource([cell]);
    view.focus(cell);
    view.takeFocus();
  }));
  add("notebook.cell.focusInOutput", t("Focus Active Cell Output"), on(({ view, cells }) => cells[0]?.outputs.peek().length && view?.page?.output.focusOutput(cells[0])));
  add("notebook.cell.focusOutOutput", t("Focus Out of Cell Output"), on(({ view }) => view?.takeFocus()));
  const ends = (last: boolean) => on(({ notebook, view }) => {
    const cell = notebook.cells.peek().at(last ? -1 : 0);
    if (cell) view?.focus(cell, { reveal: REVEAL.default });
    view?.takeFocus();
  });
  add("notebook.focusTop", t("Focus First Cell"), ends(false));
  add("notebook.focusBottom", t("Focus Last Cell"), ends(true));
  const go = (by: 1 | -1, extend = false) => () => void activeNotebookView()?.go(by, { extend });
  const find = (run: (view: NotebookView) => void) => () => {
    const view = untracked(activeNotebookView);
    if (view) run(view);
    return !!view;
  };
  add("notebook.find", t("Find in Notebook"), find((view) => view.find.show()));
  add("notebook.findNext", t("Find Next in Notebook"), find((view) => view.find.go(1)), { precondition: "notebookFindWidgetVisible" });
  add("notebook.findPrevious", t("Find Previous in Notebook"), find((view) => view.find.go(-1)), { precondition: "notebookFindWidgetVisible" });
  add("notebook.hideFind", t("Hide Find in Notebook"), find((view) => view.find.hide()), { precondition: "notebookFindWidgetVisible" });
  add("twominal.notebook.find.toggleReplace", t("Show or Hide Replace in Notebook Find"), find((view) => (view.find.replacing.value = !view.find.replacing.peek())), { precondition: "notebookFindWidgetVisible" });
  for (const [option, title] of [["matchCase", t("Match Case")], ["wholeWord", t("Match Whole Word")], ["regex", t("Use Regular Expression")]] as const) {
    add(`twominal.notebook.find.${option}`, t("Toggle {0} in Notebook Find", title), find((view) => view.find.setOption(option)), { precondition: "notebookFindWidgetVisible" });
  }
  add("twominal.notebook.find.replace", t("Replace in Notebook"), find((view) => view.find.replace()), { precondition: "notebookFindWidgetVisible" });
  add("twominal.notebook.find.replaceAll", t("Replace All in Notebook"), find((view) => view.find.replaceAll()), { precondition: "notebookFindWidgetVisible" });
  // The app's menu has those of texts, which do nothing without one.
  for (const [id, replacing] of [["actions.find", false], ["editor.action.startFindReplaceAction", true]] as const) {
    const ofTexts = CommandsRegistry.getCommand(id);
    CommandsRegistry.registerCommand(id, (accessor, ...args) => find((view) => view.find.show(replacing))() || ofTexts?.handler(accessor, ...args));
  }
  add("notebook.focusNextCell", t("Focus Next Cell"), go(1));
  add("notebook.focusPreviousCell", t("Focus Previous Cell"), go(-1));
  add("notebook.selectNextCell", t("Add Next Cell to Selection"), go(1, true));
  add("notebook.selectPreviousCell", t("Add Previous Cell to Selection"), go(-1, true));
  startOutputActions(() => untracked(() => activeNotebookView()?.focused.value));

  registerDefaultKeybindings([
    { command: "notebook.cell.execute", key: all("ctrl+enter"), when: ANY },
    { command: "notebook.cell.executeAndSelectBelow", key: all("shift+enter"), when: ANY },
    { command: "notebook.cell.executeAndInsertBelow", key: all("alt+enter"), when: ANY },
    { command: "notebook.cell.edit", key: all("enter"), when: LIST },
    { command: "notebook.cell.quitEdit", key: all("escape"), when: `${EDITOR} && !editorHasMultipleSelections && !suggestWidgetVisible && !findWidgetVisible && !renameInputVisible && !parameterHintsVisible && !inSnippetMode`, weight: 50 },
    { command: "notebook.cell.focusOutOutput", key: all("escape"), when: "notebookOutputFocused" },
    { command: "notebook.cell.insertCodeCellAbove", key: all("a"), when: LIST },
    { command: "notebook.cell.insertCodeCellBelow", key: all("b"), when: LIST },
    { command: "notebook.cell.delete", key: all("d d"), when: LIST },
    { command: "notebook.cell.delete", key: { mac: "cmd+backspace", win: "delete", linux: "delete" }, when: LIST },
    { command: "notebook.cell.changeToCode", key: all("y"), when: LIST },
    { command: "notebook.cell.changeToMarkdown", key: all("m"), when: LIST },
    { command: "notebook.cell.copy", key: cmd("c"), when: `${LIST} && !notebookOutputFocused`, weight: 210 },
    { command: "notebook.cell.cut", key: cmd("x"), when: `${LIST} && !notebookOutputFocused`, weight: 210 },
    { command: "notebook.cell.paste", key: cmd("v"), when: `${LIST} && !notebookOutputFocused`, weight: 210 },
    { command: "notebook.cell.pasteAbove", key: cmd("shift+v"), when: LIST, weight: 210 },
    { command: "notebook.cell.moveUp", key: all("alt+up"), when: LIST },
    { command: "notebook.cell.moveDown", key: all("alt+down"), when: LIST },
    { command: "notebook.cell.copyUp", key: all("shift+alt+up"), when: LIST },
    { command: "notebook.cell.copyDown", key: all("shift+alt+down"), when: LIST },
    { command: "notebook.cell.split", key: cmd("k ctrl+shift+\\"), when: EDITOR, weight: IN_EDITOR },
    { command: "notebook.cell.joinBelow", key: all("ctrl+alt+j"), when: ANY },
    { command: "notebook.cell.joinAbove", key: all("ctrl+shift+alt+j"), when: ANY },
    { command: "notebook.cell.clearOutputs", key: all("alt+delete"), when: LIST },
    { command: "notebook.cell.toggleOutputs", key: all("o"), when: LIST },
    { command: "notebook.toggleLineNumbers", key: all("shift+l"), when: LIST },
    { command: "notebook.focusNextCell", key: all("down"), when: LIST },
    { command: "notebook.focusNextCell", key: all("j"), when: LIST },
    { command: "notebook.focusPreviousCell", key: all("up"), when: LIST },
    { command: "notebook.focusPreviousCell", key: all("k"), when: LIST },
    { command: "notebook.selectNextCell", key: all("shift+down"), when: LIST },
    { command: "notebook.selectPreviousCell", key: all("shift+up"), when: LIST },
    { command: "notebook.focusTop", key: { mac: "cmd+up", win: "ctrl+home", linux: "ctrl+home" }, when: LIST },
    { command: "notebook.focusBottom", key: { mac: "cmd+down", win: "ctrl+end", linux: "ctrl+end" }, when: LIST },
    { command: "notebook.cell.changeLanguage", key: cmd("k m"), when: ANY },
    { command: "notebook.find", key: cmd("f"), when: "notebookEditorFocused" },
    { command: "notebook.findNext", key: { mac: "cmd+g", win: "f3", linux: "f3" }, when: "notebookEditorFocused && notebookFindWidgetVisible" },
    { command: "notebook.findPrevious", key: { mac: "cmd+shift+g", win: "shift+f3", linux: "shift+f3" }, when: "notebookEditorFocused && notebookFindWidgetVisible" },
    { command: "notebook.hideFind", key: all("escape"), when: `${LIST} && notebookFindWidgetVisible` },
  ]);

  // The commands that Monaco has for texts are about the cells when those have the keyboard.
  const whenListed = (run: (view: NotebookView) => void, alsoInOutputs: boolean) => () => {
    const view = untracked(activeNotebookView);
    if (!view || !listFocused || (outputFocused && !alsoInOutputs)) return false;
    run(view);
    return true;
  };
  // Before what pages do with them: there is nothing to undo in an output, but for a field.
  UndoCommand.addImplementation(110_000, "notebook", whenListed(({ notebook }) => notebook.undo(), true));
  RedoCommand.addImplementation(110_000, "notebook", whenListed(({ notebook }) => notebook.redo(), true));
  SelectAllCommand.addImplementation(110_000, "notebook", whenListed((view) => view.selectAll(), false));
  followContext();
}

let listFocused = false;
let outputFocused = false;

/** The context keys about the active notebook, its kernel and the cell with the focus. */
function followContext(): void {
  const keys = new Map<string, ReturnType<typeof createContextKey>>();
  const set = (name: string, value: unknown) => {
    if (!keys.has(name)) keys.set(name, createContextKey<unknown>(name, undefined));
    keys.get(name)!.set(value);
  };
  const focus = () => {
    const view = untracked(activeNotebookView);
    const active = document.activeElement;
    const root = active?.closest<HTMLElement>(".notebook-editor");
    const inside = !!view && !!root && !root.closest("[inert]");
    const editor = inside && !!active!.closest(".cell-editor .monaco-editor");
    outputFocused = inside && active instanceof HTMLIFrameElement;
    const typing = outputFocused ? !!view!.page?.output.typing.value : inside && !editor && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement);
    listFocused = inside && !editor && !typing;
    set("notebookEditorFocused", inside);
    set("notebookCellListFocused", listFocused);
    set("notebookCellEditorFocused", editor);
    set("notebookOutputFocused", outputFocused);
    set("notebookOutputInputFocused", outputFocused && typing);
  };
  window.addEventListener("focusin", focus, true);
  // The next element is not active yet.
  window.addEventListener("focusout", () => queueMicrotask(focus), true);
  effect(() => {
    void activeNotebookView()?.shown.value?.output.typing.value;
    void activeNotebookView()?.mode.value;
    focus();
  });
  effect(() => {
    const view = activeNotebookView();
    const notebook = view?.notebook;
    const cells = notebook?.cells.value ?? [];
    const kernel = notebook && kernelOf(notebook);
    set("notebookType", notebook?.type);
    set("notebookFindWidgetVisible", !!view?.find.open.value);
    set("notebookEditable", !!notebook);
    set("notebookHasRunningCell", cells.some((cell) => cell.run.value));
    set("notebookSomethingRunning", cells.some((cell) => cell.run.value));
    set("notebookHasOutputs", cells.some((cell) => cell.outputs.value.length > 0));
    set("notebookKernel", kernel?.data.id);
    set("notebookKernelSelected", !!kernel);
    set("notebookKernelCount", notebook ? kernelsFor(notebook).length : 0);
    set("notebookInterruptibleKernel", !!kernel?.data.interrupts);
  });
  const ofCell = new Set<string>();
  effect(() => {
    const view = activeNotebookView();
    const cell = view?.focused.value;
    const context = view && cell ? cellContext(view, cell) : {};
    // Where the keyboard is, is known better.
    for (const [name, value] of Object.entries(context)) {
      if (name === "notebookCellEditorFocused" || name === "notebookType") continue;
      ofCell.add(name);
      set(name, value);
    }
    for (const name of ofCell) if (!(name in context)) set(name, undefined);
  });
}
