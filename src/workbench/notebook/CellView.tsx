// One cell in the editor of a notebook (SRS EXT-15). Its text is an editor,
// and its outputs, or the text as it is rendered, are in the page behind it:
// here is only the space for them.

import { untracked, useSignal } from "@preact/signals";
import { useCallback, useEffect } from "preact/hooks";
import { plural, t } from "../../base/l10n";
import { languageName } from "../../editor-core/languages";
import { Reference } from "../../extension-host/client/sharedTypes";
import { CODE, MARKUP } from "../../extension-host/protocol/notebooks";
import { executeCommand } from "../commands";
import { asContextMenu, contextMenu, menuItems, type MenuContext } from "../menus";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { Codicon, IconLabel } from "../ui/labels";
import { MenuActions } from "../ui/MenuActions";
import { CellEditor, estimatedHeight } from "./CellEditor";
import type { CellLayout } from "./cellLayout";
import { interrupt, runCells } from "./kernels";
import { nameOfCell, textCell, type Cell } from "./notebookModel";
import type { NotebookView } from "./notebookView";
import { zoneOf, type OutputPage } from "./outputPage";
import { useStatusItems, type CellStatusItem } from "./statusItems";

/** A cell for a command: the app's own find the cell by it, and extensions get the API's object. */
export const cellArgument = (view: NotebookView, cell: Cell): Reference => new Reference("notebookCell", { uri: view.notebook.resource, handle: cell.handle });

export type ExecutionState = "idle" | "pending" | "executing" | "succeeded" | "failed";
export function executionState(cell: Cell): ExecutionState {
  const run = cell.run.value;
  if (run) return run.state === "waiting" ? "pending" : "executing";
  const success = cell.summary.value?.success;
  return success === undefined ? "idle" : success ? "succeeded" : "failed";
}

const SPOKEN_STATES: Record<ExecutionState, string> = { idle: "", pending: t("waits"), executing: t("is running"), succeeded: t("succeeded"), failed: t("failed") };

/** What one sees of a cell at a glance, for those who do not see it. */
export function spokenCell(view: NotebookView, cell: Cell): string {
  const { length } = cell.outputs.value;
  return [
    nameOfCell(view.notebook, cell),
    cell.model.findNextMatch("\\S.{0,200}", { lineNumber: 1, column: 1 }, true, false, null, true)?.matches?.[0] ?? t("empty"),
    cell.isCode && SPOKEN_STATES[executionState(cell)],
    length && (plural(length, "1 output", "{0} outputs")),
    view.selected.value.size > 1 && view.selected.value.has(cell) && t("selected"),
  ]
    .filter(Boolean)
    .join(", ");
}

/** The context keys of a cell, for its menus. */
export function cellContext(view: NotebookView, cell: Cell): MenuContext {
  const state = executionState(cell);
  return {
    notebookCellType: cell.isCode ? "code" : "markup",
    notebookCellFocused: view.focused.value === cell,
    notebookCellEditorFocused: view.focused.value === cell && view.mode.value === "edit",
    notebookCellEditable: true,
    notebookCellMarkdownEditMode: !cell.isCode && view.opened.value.has(cell),
    notebookCellExecutionState: state,
    notebookCellExecuting: state === "executing" || state === "pending",
    notebookCellHasOutputs: cell.outputs.value.length > 0,
    notebookCellInputIsCollapsed: view.hiddenInputs.value.has(cell),
    notebookCellOutputIsCollapsed: view.hiddenOutputs.value.has(cell),
    notebookCellResource: cell.uri.toString(),
    notebookCellLanguage: cell.language.value,
    notebookType: view.notebook.type,
  };
}

export function newCell(view: NotebookView, kind: typeof CODE | typeof MARKUP, at: number): Cell {
  const cells = view.notebook.cells.peek();
  // In the language of the code around it.
  const near = [...cells.slice(0, at).reverse(), ...cells.slice(at)].find((cell) => cell.isCode);
  const language = kind === MARKUP ? "markdown" : (near?.language.peek() ?? view.defaultLanguage());
  const [cell] = view.notebook.replace(at, 0, [textCell(kind, "", language)]);
  view.focus(cell!, { mode: "edit", reveal: 0 });
  view.takeFocus();
  return cell!;
}

/** Between two cells: buttons for a new one, and where a dragged one would go. Tab goes past them, for there are commands that do the same. */
export function Between({ view, at }: { view: NotebookView; at: number }) {
  return (
    <div class={`notebook-between${view.dropAt.value === at ? " drop" : ""}`} aria-hidden="true">
      <div class="notebook-between-buttons">
        <button type="button" class="action-button labelled" tabIndex={-1} onClick={() => newCell(view, CODE, at)} title={t("Add a code cell here")}>
          <Codicon name="add" /> {t("Code")}
        </button>
        <button type="button" class="action-button labelled" tabIndex={-1} onClick={() => newCell(view, MARKUP, at)} title={t("Add a Markdown cell here")}>
          <Codicon name="add" /> {t("Markdown")}
        </button>
      </div>
    </div>
  );
}

const run = (command: string, view: NotebookView, cell: Cell) => void executeCommand(command, cellArgument(view, cell));

function RunButton({ view, cell }: { view: NotebookView; cell: Cell }) {
  const running = cell.run.value;
  const order = cell.summary.value?.executionOrder;
  const more = menuItems("notebook/cell/execute", cellContext(view, cell));
  return (
    <div class="cell-run">
      <button
        type="button"
        class="action-button"
        title={running ? t("Stop Cell Execution") : t("Execute Cell (Ctrl+Enter)")}
        aria-label={running ? t("Stop Cell Execution") : t("Execute Cell")}
        onClick={() => {
          view.focus(cell);
          void (running ? interrupt(view.notebook, [cell]) : runCells(view.notebook, [cell]));
        }}
      >
        <Codicon name={running ? "debug-stop" : "play"} />
      </button>
      {more.length > 0 && (
        <button type="button" class="action-button narrow" title={t("More...")} aria-label={t("More ways to run the cell")} aria-haspopup="menu" onClick={() => void showContextMenu(asContextMenu(more, [cellArgument(view, cell)]))}>
          <Codicon name="chevron-down" />
        </button>
      )}
      <span class="cell-order" role="img" aria-label={running?.state === "running" ? t("Is running") : order === undefined ? t("Has not been run") : t("Execution order {0}", order)}>
        [{running?.state === "running" ? "*" : (order ?? " ")}]
      </span>
    </div>
  );
}

function ownItems(view: NotebookView, cell: Cell): ContextMenuItem[] {
  const item = (label: string, command: string, enabled = true): ContextMenuItem => ({ label, command, args: [cellArgument(view, cell)], enabled });
  return [
    { group: "1_copy" },
    item(t("Cut Cell"), "notebook.cell.cut"),
    item(t("Copy Cell"), "notebook.cell.copy"),
    item(t("Paste Cell"), "notebook.cell.paste"),
    item(t("Delete Cell"), "notebook.cell.delete"),
    { group: "2_insert" },
    item(t("Insert Code Cell Above"), "notebook.cell.insertCodeCellAbove"),
    item(t("Insert Code Cell Below"), "notebook.cell.insertCodeCellBelow"),
    item(t("Insert Markdown Cell Above"), "notebook.cell.insertMarkdownCellAbove"),
    item(t("Insert Markdown Cell Below"), "notebook.cell.insertMarkdownCellBelow"),
    { group: "3_edit" },
    item(t("Split Cell"), "notebook.cell.split", view.editorOf(cell) !== undefined),
    item(t("Join With Previous Cell"), "notebook.cell.joinAbove"),
    item(t("Join With Next Cell"), "notebook.cell.joinBelow"),
    cell.isCode ? item(t("Change Cell to Markdown"), "notebook.cell.changeToMarkdown") : item(t("Change Cell to Code"), "notebook.cell.changeToCode"),
    { group: "4_collapse" },
    ...(cell.isCode ? [view.hiddenInputs.peek().has(cell) ? item(t("Expand Cell Input"), "notebook.cell.expandCellInput") : item(t("Collapse Cell Input"), "notebook.cell.collapseCellInput")] : []),
    ...(cell.outputs.peek().length ? [view.hiddenOutputs.peek().has(cell) ? item(t("Expand Cell Output"), "notebook.cell.expandCellOutput") : item(t("Collapse Cell Output"), "notebook.cell.collapseCellOutput"), item(t("Clear Cell Outputs"), "notebook.cell.clearOutputs")] : []),
  ];
}

function CellToolbar({ view, cell }: { view: NotebookView; cell: Cell }) {
  const opened = view.opened.value.has(cell);
  const button = (command: string, title: string, icon: string) => (
    <button type="button" class="action-button" title={title} aria-label={title} onClick={() => run(command, view, cell)}>
      <Codicon name={icon} />
    </button>
  );
  return (
    <div class="cell-toolbar" role="toolbar" aria-label={t("Cell")}>
      <MenuActions menu="notebook/cell/title" shown="inline" context={cellContext(view, cell)} args={[cellArgument(view, cell)]} hideMore>
        {cell.isCode ? button("notebook.cell.executeCellsAbove", t("Execute Above Cells"), "run-above") : opened ? button("notebook.cell.quitEdit", t("Stop Editing Cell"), "check") : button("notebook.cell.edit", t("Edit Cell"), "edit")}
        {cell.isCode && button("notebook.cell.executeCellAndBelow", t("Execute Cell and Below"), "run-below")}
        {(cell.isCode || opened) && button("notebook.cell.split", t("Split Cell"), "split-vertical")}
        <button type="button" class="action-button" title={t("More Actions...")} aria-label={t("More Actions")} aria-haspopup="menu" onClick={() => void showContextMenu(cellMenu(view, cell))}>
          <Codicon name="ellipsis" />
        </button>
        {button("notebook.cell.delete", t("Delete Cell"), "trash")}
      </MenuActions>
    </div>
  );
}
const cellMenu = (view: NotebookView, cell: Cell) => contextMenu("notebook/cell/title", ownItems(view, cell), { context: untracked(() => cellContext(view, cell)), args: [cellArgument(view, cell)], without: "inline" });

/** "0.3s", "1m 5s", "2h 3m". */
export function duration(ms: number): string {
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const whole = Math.round(seconds);
  return whole < 3600 ? `${Math.floor(whole / 60)}m ${whole % 60}s` : `${Math.floor(whole / 3600)}h ${Math.floor((whole % 3600) / 60)}m`;
}

function RunStatus({ cell }: { cell: Cell }) {
  const run = cell.run.value;
  const { success, timing } = cell.summary.value ?? {};
  const now = useSignal(Date.now());
  const since = run?.state === "running" ? run.since : undefined;
  useEffect(() => {
    if (since === undefined) return;
    now.value = Date.now();
    const timer = setInterval(() => (now.value = Date.now()), 100);
    return () => clearInterval(timer);
  }, [since]);
  if (run?.state === "waiting") return <span class="cell-status"><Codicon name="clock" /> {t("Pending")}</span>;
  if (since !== undefined) return <span class="cell-status"><Codicon name="sync~spin" /> {duration(Math.max(0, now.value - since))}</span>;
  if (success === undefined) return null;
  return (
    <span class={`cell-status ${success ? "succeeded" : "failed"}`}>
      <Codicon name={success ? "check" : "error"} aria-label={success ? t("Succeeded") : t("Failed")} />
      {timing && <span>{duration(Math.max(0, timing.endTime - timing.startTime))}</span>}
    </span>
  );
}

function StatusItem({ item }: { item: CellStatusItem }) {
  const content = <IconLabel text={item.text} />;
  return item.run ? (
    <button type="button" class="cell-status-item" title={item.tooltip} aria-label={item.label} onClick={() => void item.run!()}>{content}</button>
  ) : (
    <span class="cell-status-item" title={item.tooltip} aria-label={item.label}>{content}</span>
  );
}

function CellStatusBar({ view, cell }: { view: NotebookView; cell: Cell }) {
  const items = useStatusItems(view.notebook, cell);
  return (
    <div class="cell-status-bar">
      {cell.isCode && <RunStatus cell={cell} />}
      {items.filter(({ right }) => !right).map((item, i) => <StatusItem key={i} item={item} />)}
      <span class="cell-status-space" />
      {items.filter(({ right }) => right).map((item, i) => <StatusItem key={i} item={item} />)}
      <button type="button" class="cell-status-item" title={t("Select Cell Language Mode")} onClick={() => run("notebook.cell.changeLanguage", view, cell)}>
        {languageName(cell.language.value)}
      </button>
    </div>
  );
}

export interface CellViewProps {
  view: NotebookView;
  cell: Cell;
  page: OutputPage;
  layout: CellLayout;
  /** It is on the screen, or could be soon. */
  near: boolean;
  watch(element: HTMLElement | null, cell: Cell): void;
}

export function CellView({ view, cell, page, layout, near, watch }: CellViewProps) {
  const zone = zoneOf(cell);
  const focused = view.focused.value === cell;
  const editing = focused && view.mode.value === "edit";
  const selected = view.selected.value.has(cell);
  const source = view.showsSource(cell);
  const shown = page.shows(cell);
  const hiddenInput = cell.isCode && !source;
  const hiddenOutput = cell.outputs.value.length > 0 && view.hiddenOutputs.value.has(cell);
  const element = useCallback((root: HTMLElement | null) => {
    layout.setCell(cell.handle, root);
    watch(root, cell);
  }, [cell, layout, watch]);
  const place = useCallback((space: HTMLElement | null) => {
    if (space) space.style.height = `${page.heights.get(zone) ?? estimateOf(cell)}px`;
    layout.setPlace(zone, space);
  }, [zone, layout, page]);

  const onGutter = (e: MouseEvent) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    if (e.shiftKey) view.extendTo(cell);
    else if (e.metaKey || e.ctrlKey) view.toggle(cell);
    else view.focus(cell);
    view.takeFocus();
  };
  const onMenu = (e: MouseEvent) => {
    // A text has a menu of its own.
    if ((e.target as Element).closest(".monaco-editor")) return;
    e.preventDefault();
    if (!view.selected.peek().has(cell)) view.focus(cell);
    void showContextMenu(cellMenu(view, cell));
  };

  return (
    <div
      ref={element}
      class={`notebook-cell ${cell.isCode ? "code" : "markup"}${focused ? " focused" : ""}${selected ? " selected" : ""}${editing ? " editing" : ""}${page.hovered.value === cell ? " hovered" : ""}`}
      role="listitem"
      aria-current={focused ? "true" : undefined}
      aria-label={spokenCell(view, cell)}
      data-handle={cell.handle}
      onContextMenu={onMenu}
    >
      <div class="cell-gutter" onMouseDown={onGutter} draggable onDragStart={(e) => view.drag(cell, e)} onDragEnd={() => view.endDrag()}>
        {cell.isCode && !hiddenInput && <RunButton view={view} cell={cell} />}
      </div>
      <div class="cell-body">
        <CellToolbar view={view} cell={cell} />
        {source && (
          <div class="cell-input">
            {near || editing ? <CellEditor view={view} cell={cell} layout={layout} /> : <div class="cell-editor" style={{ height: `${untracked(() => view.heights.get(cell) ?? estimatedHeight(view, cell))}px` }} />}
            {near ? <CellStatusBar view={view} cell={cell} /> : <div class="cell-status-bar" />}
          </div>
        )}
        {hiddenInput && (
          <button type="button" class="cell-collapsed" onClick={() => (view.setHidden("inputs", [cell], false), view.takeFocus())} title={t("Expand Cell Input")}>
            <Codicon name="chevron-right" /> <code>{cell.model.getLineContent(1)}</code>
          </button>
        )}
      </div>
      {shown && <div ref={place} class="cell-space" />}
      {cell.outputs.value.length > 0 && (
        <div class="cell-output-gutter">
          <button type="button" class="action-button" title={t("Output Actions...")} aria-label={t("Output Actions")} aria-haspopup="menu" onClick={() => void executeCommand("notebook.cell.outputActions", cellArgument(view, cell))}>
            <Codicon name="ellipsis" />
          </button>
        </div>
      )}
      {hiddenOutput && (
        <button type="button" class="cell-collapsed" onClick={() => (view.setHidden("outputs", [cell], false), view.takeFocus())}>
          <Codicon name="chevron-right" /> {t("Outputs are collapsed")}
        </button>
      )}
    </div>
  );
}

/** How high something in the page will be, until the page says it. */
function estimateOf(cell: Cell): number {
  if (!cell.isCode) return 8 + Math.max(1, cell.model.getLineCount()) * 22;
  return cell.outputs.peek().reduce((sum, { items }) => sum + (items.some(({ mime }) => mime.startsWith("image/")) ? 300 : 60), 12);
}
