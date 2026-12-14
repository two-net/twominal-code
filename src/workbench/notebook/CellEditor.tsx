// The text of a cell in the editor of a notebook (SRS EXT-15): an editor of
// its own that is as high as its text, so that only the notebook scrolls.

import { effect, untracked } from "@preact/signals";
import { useLayoutEffect, useRef } from "preact/hooks";
import { isMac } from "../../base/os";
import { FONT_FEATURES_SETTING } from "../../editor-core/fonts";
import { editorMotionOptions, editorOptions, monaco } from "../../editor-core/monaco";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { autoSaveOn } from "../editor/documents";
import { wordWrapOverrides } from "../editor/wordWrap";
import type { CellLayout } from "./cellLayout";
import { nameOfCell, type Cell } from "./notebookModel";
import type { NotebookView } from "./notebookView";

const PADDING = 8;
/** A longer text scrolls in its editor, which would otherwise have to draw all of it. */
const MAX_HEIGHT = 6000;

const scopeOf = (view: NotebookView, cell: Cell) => ({ resource: view.notebook.path, language: cell.model.getLanguageId() });

function optionsOf(view: NotebookView, cell: Cell): monaco.editor.IEditorOptions {
  const own = Object.fromEntries(Object.entries(settingValue<Record<string, unknown>>("notebook.editorOptionsCustomizations", {}) ?? {}).map(([key, value]) => [key.replace(/^editor\./, ""), value]));
  const options = { ...editorOptions(scopeOf(view, cell)), ...own };
  const wrap = wordWrapOverrides.get(cell.model);
  return {
    ...options,
    ...(wrap ? { wordWrap: wrap } : !cell.isCode && own.wordWrap === undefined ? { wordWrap: "on" as const } : {}),
    automaticLayout: false,
    fixedOverflowWidgets: true,
    padding: { top: PADDING, bottom: PADDING },
    scrollBeyondLastLine: false,
    scrollbar: { vertical: "hidden", horizontal: "auto", alwaysConsumeMouseWheel: false, useShadows: false, verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
    minimap: { enabled: false },
    stickyScroll: { enabled: false },
    overviewRulerLanes: 0,
    overviewRulerBorder: false,
    hideCursorInOverviewRuler: true,
    renderLineHighlightOnlyWhenFocus: true,
    lineNumbers: settingValue<string>("notebook.lineNumbers", "off") === "on" ? "on" : "off",
    lineNumbersMinChars: 3,
    lineDecorationsWidth: 8,
    glyphMargin: cell.isCode,
    rulers: [],
    cursorSurroundingLines: 0,
  };
}

/** How high the editor of a cell is, before there is one. */
export function estimatedHeight(view: NotebookView, cell: Cell): number {
  const options = editorOptions(scopeOf(view, cell));
  // A setting can be anything. Monaco takes its default then, too.
  const number = (value: unknown, otherwise: number) => (typeof value === "number" && value >= 0 ? value : otherwise);
  const [fontSize, lineHeight] = [number(options.fontSize, isMac() ? 12 : 14), number(options.lineHeight, 0)];
  const line = lineHeight === 0 ? Math.round(fontSize * 1.5) : lineHeight < 8 ? Math.round(lineHeight * fontSize) : lineHeight;
  return Math.min(MAX_HEIGHT, cell.model.getLineCount() * line + 2 * PADDING);
}

export function CellEditor({ view, cell, layout }: { view: NotebookView; cell: Cell; layout: CellLayout }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = host.current!;
    const editor = monaco.editor.create(element, { ...untracked(() => optionsOf(view, cell)), model: cell.model });
    // Its number changes with the cells before it.
    const naming = effect(() => editor.updateOptions({ ariaLabel: nameOfCell(view.notebook, cell) }));
    const state = view.viewStates.get(cell);
    if (state) editor.restoreViewState(state);
    const fit = () => {
      const height = Math.min(MAX_HEIGHT, editor.getContentHeight());
      view.heights.set(cell, height);
      layout.resize([[element, height]]);
      editor.layout({ width: element.clientWidth, height });
    };
    fit();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => element.clientWidth !== editor.getLayoutInfo().width && fit());
    observer?.observe(element);
    const motion = effect(() => editor.updateOptions(editorMotionOptions(scopeOf(view, cell))));
    const disposables = [
      editor.onDidContentSizeChange((e) => e.contentHeightChanged && fit()),
      editor.onDidFocusEditorWidget(() => (view.focused.peek() === cell && view.mode.peek() === "edit" ? undefined : view.focus(cell, { mode: "edit" }))),
      editor.onDidBlurEditorWidget(() => autoSaveOn("focusChange")),
      editor.onDidChangeCursorPosition(({ position, source }) => {
        if (!editor.hasWidgetFocus() && source !== "api") return;
        if (view.focused.peek() !== cell) return;
        const top = element.getBoundingClientRect().top + editor.getTopForPosition(position.lineNumber, position.column) - editor.getScrollTop();
        layout.revealLine(top, editor.getOption(monaco.editor.EditorOption.lineHeight));
      }),
      editor.onKeyDown((e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || !settingValue("notebook.navigation.allowNavigateToSurroundingCells", true)) return;
        const by = e.keyCode === monaco.KeyCode.UpArrow ? -1 : e.keyCode === monaco.KeyCode.DownArrow ? 1 : 0;
        if (!by || !atEdge(editor, by) || !leave(view, cell, by)) return;
        e.preventDefault();
        e.stopPropagation();
      }),
      configuration.onDidChange((e) => {
        if (["editor", "notebook", "workbench", FONT_FEATURES_SETTING].some((key) => e.affects(key))) editor.updateOptions(optionsOf(view, cell));
      }),
      cell.model.onDidChangeLanguage(() => editor.updateOptions(optionsOf(view, cell))),
    ];
    view.setEditor(cell, editor);
    return () => {
      view.viewStates.set(cell, cell.model.isDisposed() ? null : editor.saveViewState());
      view.setEditor(cell, undefined);
      observer?.disconnect();
      motion();
      naming();
      for (const one of disposables) one.dispose();
      editor.dispose();
    };
  }, [view, cell, layout]);
  return <div class="cell-editor" ref={host} style={{ height: `${untracked(() => view.heights.get(cell) ?? estimatedHeight(view, cell))}px` }} />;
}

/** The cursor is in the first or the last line, and nothing that is open over the text takes the arrow keys. */
function atEdge(editor: monaco.editor.IStandaloneCodeEditor, by: 1 | -1): boolean {
  const selections = editor.getSelections();
  const model = editor.getModel();
  if (!model || selections?.length !== 1 || !selections[0]!.isEmpty()) return false;
  const context = (editor as unknown as { contextKeyService: { getContextKeyValue(key: string): unknown } }).contextKeyService;
  if (["suggestWidgetVisible", "parameterHintsMultipleSignatures", "renameInputVisible", "inSnippetMode"].some((key) => context.getContextKeyValue(key))) return false;
  const { lineNumber, column } = selections[0]!.getPosition();
  // A line that is wrapped has several on the screen.
  const top = (line: number, at: number) => editor.getTopForPosition(line, at);
  const last = model.getLineCount();
  return by < 0 ? top(lineNumber, column) === top(1, 1) : top(lineNumber, column) === top(last, model.getLineMaxColumn(last));
}

/** Goes on in the next cell: in its text if that is open, else on the cell. */
function leave(view: NotebookView, cell: Cell, by: 1 | -1): boolean {
  const cells = view.notebook.cells.peek();
  const next = cells[cells.indexOf(cell) + by];
  if (!next) return false;
  const edit = untracked(() => view.showsSource(next));
  view.focus(next, { mode: edit ? "edit" : "command", reveal: 0 });
  if (edit) {
    const line = by < 0 ? next.model.getLineCount() : 1;
    const at = { lineNumber: line, column: by < 0 ? next.model.getLineMaxColumn(line) : 1 };
    view.editorOf(next)?.setPosition(at);
  }
  view.takeFocus();
  return true;
}
