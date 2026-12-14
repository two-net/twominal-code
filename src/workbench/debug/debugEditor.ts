// Debugging in the editor (SRS WB-13): breakpoints in the glyph margin
// (click to toggle, a hint where one would go, a menu with conditions and
// logpoints), the current and focused frames' lines, and the debug hover.

import { effect, untracked } from "@preact/signals";
import { isMac } from "../../base/os";
import { t } from "../../base/l10n";
import { evaluatableExpressions } from "../../editor-core/languageFeatures";
import { textFiles } from "../../editor-core/textFiles";
import { monaco } from "../../editor-core/monaco";
import { settingValue } from "../config/settingValue";
import { editors } from "../editor/editors";
import { quickInput } from "../quickinput/quickinput";
import { contextMenu, contextOfEditor } from "../menus";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { CELL_SCHEME } from "../notebook/notebookModel";
import { canDebugLanguage } from "./adapters";
import { cellTexts, followCells } from "./cellBreakpoints";
import { expressionAt } from "./expressions";
import { breakpointIcon, breakpointMessage, type SourceBreakpoint } from "./breakpoints";
import { breakpoints, debugState, focusedFrame, focusedSession, focusedThread } from "./debugService";
import type { DebugSession } from "./debugSession";
import type { Variable } from "./protocol";
import { placeOf, sourceUri } from "./sources";

// ---- Where breakpoints can go ----

/** VS Code's canSetBreakpointsIn: a file or a cell whose language a debugger handles (or anywhere, by setting). */
export function canSetBreakpointsIn(model: monaco.editor.ITextModel | null | undefined): boolean {
  if (!model || (model.uri.scheme !== "file" && model.uri.scheme !== CELL_SCHEME)) return false;
  if (settingValue<boolean>("debug.allowBreakpointsEverywhere", false)) return true;
  return untracked(() => canDebugLanguage(model.getLanguageId()));
}

const pathOf = (model: monaco.editor.ITextModel) => placeOf(model.uri);

// ---- Breakpoint and frame decorations ----

interface Decorated {
  breakpointIds: string[];
  /** Decoration id → breakpoint id. */
  byDecoration: Map<string, string>;
  frameIds: string[];
  listener?: monaco.IDisposable;
}

const decorated = new Map<monaco.editor.ITextModel, Decorated>();

function breakpointDecoration(model: monaco.editor.ITextModel, b: SourceBreakpoint): monaco.editor.IModelDeltaDecoration {
  const status = breakpoints.status.peek().get(b.id);
  const activated = breakpoints.activated.peek();
  const line = Math.min(Math.max(1, b.line), model.getLineCount());
  const column = Math.min(b.column ?? 1, model.getLineMaxColumn(line));
  const end = Math.min(column + 1, model.getLineMaxColumn(line));
  const icon = breakpointIcon(b, status, activated);
  return {
    range: new monaco.Range(line, column, line, end),
    options: {
      glyphMarginClassName: `codicon codicon-${icon} debug-glyph debug-${icon.includes("disabled") ? "disabled" : icon.includes("unverified") ? "unverified" : "breakpoint"}`,
      glyphMarginHoverMessage: { value: breakpointMessage(b, status, activated).replace(/[\\`*_{}[\]()#+\-.!<>]/g, "\\$&").replace(/\n/g, "  \n") },
      stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
      overviewRuler: settingValue<boolean>("debug.showBreakpointsInOverviewRuler", false) ? { color: { id: "debugIcon.breakpointForeground" }, position: monaco.editor.OverviewRulerLane.Left } : undefined,
      // As in VS Code: breakpoint and stack frame glyphs share a zIndex, so Monaco joins them in one element.
      zIndex: 9999,
    },
  };
}

function frameDecorations(model: monaco.editor.ITextModel): monaco.editor.IModelDeltaDecoration[] {
  const thread = focusedThread.peek();
  const frame = focusedFrame.peek();
  if (!thread || !thread.stopped.peek()) return [];
  const top = thread.frames.peek()[0];
  const isHere = (one: typeof top) => !!one && sourceUri(thread.session, one.source)?.toString() === model.uri.toString();
  const out: monaco.editor.IModelDeltaDecoration[] = [];
  // Monaco's font has the same arrow for both. The one of a caller is hollow.
  const add = (line: number, kind: "top" | "focused") => {
    const l = Math.min(Math.max(1, line), model.getLineCount());
    out.push({
      range: new monaco.Range(l, 1, l, 1),
      options: {
        isWholeLine: true,
        className: kind === "top" ? "debug-top-stack-frame-line" : "debug-focused-stack-frame-line",
        glyphMarginClassName: `codicon codicon-${kind === "top" ? "debug-stackframe" : "debug-stackframe-focused"} debug-glyph debug-${kind}-stack-frame`,
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        zIndex: 9999,
      },
    });
  };
  if (top && isHere(top)) add(top.line, "top");
  // By id: the frames are fetched again on each stop, so the objects differ.
  if (frame && frame.id !== top?.id && isHere(frame)) add(frame.line, "focused");
  return out;
}

function redecorate(): void {
  const models = [...textFiles.files.peek().flatMap((file) => (file.isUntitled ? [] : file.model)), ...untracked(cellTexts)].filter((model) => !model.isDisposed());
  for (const [model, d] of decorated) {
    if (!models.includes(model)) {
      d.listener?.dispose();
      decorated.delete(model);
    }
  }
  for (const model of models) {
    const path = pathOf(model);
    let d = decorated.get(model);
    const list = breakpoints.forPath(path);
    const frames = frameDecorations(model);
    if (!d && !list.length && !frames.length) continue;
    if (!d) {
      d = { breakpointIds: [], byDecoration: new Map(), frameIds: [] };
      decorated.set(model, d);
      const entry = d;
      // Breakpoints follow the lines they were on.
      d.listener = model.onDidChangeContent(() => {
        if (!entry.byDecoration.size) return;
        const lines = new Map<string, number>();
        for (const [decoration, id] of entry.byDecoration) {
          const range = model.getDecorationRange(decoration);
          if (range) lines.set(id, range.startLineNumber);
        }
        queueMicrotask(() => breakpoints.moveLines(path, lines));
      });
    }
    const ids = model.deltaDecorations(d.breakpointIds, list.map((b) => breakpointDecoration(model, b)));
    d.breakpointIds = ids;
    d.byDecoration = new Map(ids.map((id, i) => [id, list[i]!.id]));
    d.frameIds = model.deltaDecorations(d.frameIds, frames);
  }
}

// ---- Editing breakpoints ----

const PLACEHOLDERS = {
  condition: t("Break when expression evaluates to true. 'Enter' to accept, 'esc' to cancel."),
  hitCondition: t("Break when hit count condition is met. 'Enter' to accept, 'esc' to cancel."),
  logMessage: t("Message to log when breakpoint is hit. Expressions within {} are interpolated. 'Enter' to accept, 'esc' to cancel."),
} as const;

type BreakpointField = keyof typeof PLACEHOLDERS;

/** Asks for a condition, hit count or log message; for a new breakpoint, adds it with what was given. */
export async function editBreakpoint(target: { breakpoint?: SourceBreakpoint; path: string; line: number; column?: number }, field?: BreakpointField): Promise<void> {
  const existing = target.breakpoint;
  if (!field) {
    const items = [
      { label: t("Expression"), field: "condition" as const, description: existing?.condition },
      { label: t("Hit Count"), field: "hitCondition" as const, description: existing?.hitCondition },
      { label: t("Log Message"), field: "logMessage" as const, description: existing?.logMessage },
    ];
    const active = items.find((i) => i.description) ?? items[0];
    const picked = await quickInput.pick(items, { placeholder: t("Edit Breakpoint"), activeItem: active, keepOrder: true });
    if (!picked) return;
    field = picked.field;
  }
  const value = await quickInput.input({ placeholder: PLACEHOLDERS[field], value: existing?.[field] ?? "" });
  if (value === undefined) return;
  if (existing) breakpoints.update(existing, { [field]: value });
  else breakpoints.add(target.path, target.line, { ...(target.column ? { column: target.column } : {}), ...(value ? { [field]: value } : {}) });
}

/** What can be done about breakpoints at a line. */
export const breakpointItems = (model: monaco.editor.ITextModel, line: number): ContextMenuItem[] => (canSetBreakpointsIn(model) ? glyphMenu(model, line) : []);

/** What the commands for breakpoints take instead of the line with the cursor. */
export interface LineOfFile {
  path: string;
  line: number;
}

function glyphMenu(model: monaco.editor.ITextModel, line: number): ContextMenuItem[] {
  const path = pathOf(model);
  const here = breakpoints.forPath(path).filter((b) => b.line === line);
  const args: [LineOfFile] = [{ path, line }];
  if (!here.length) {
    const items: ContextMenuItem[] = [
      { label: t("Add Breakpoint"), command: "editor.debug.action.toggleBreakpoint", args },
      { label: t("Add Conditional Breakpoint..."), command: "editor.debug.action.conditionalBreakpoint", args },
      { label: t("Add Logpoint..."), command: "editor.debug.action.addLogPoint", args },
    ];
    if (debugState.peek() === "stopped") items.push("-", { label: t("Run to Line"), command: "editor.debug.action.runToCursor", args });
    return items;
  }
  const b = here[0]!;
  const { logMessage, enabled } = b;
  return [
    { label: logMessage ? t("Remove Logpoint") : t("Remove Breakpoint"), command: "editor.debug.action.toggleBreakpoint", args },
    { label: logMessage ? t("Edit Logpoint...") : t("Edit Breakpoint..."), command: "editor.debug.action.editBreakpoint", args },
    { label: logMessage ? (enabled ? t("Disable Logpoint") : t("Enable Logpoint")) : enabled ? t("Disable Breakpoint") : t("Enable Breakpoint"), command: "debug.enableOrDisableBreakpoint", args },
  ];
}

// ---- Glyph margin mouse ----

function attach(editor: monaco.editor.ICodeEditor): void {
  const hint = editor.createDecorationsCollection();
  let hintLine = 0;
  const clearHint = () => {
    hintLine = 0;
    hint.clear();
  };
  const disposables = [
    editor.onMouseMove((e) => {
      const model = editor.getModel();
      const line = e.target.position?.lineNumber ?? 0;
      if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !canSetBreakpointsIn(model) || !line) return clearHint();
      if (line === hintLine) return;
      hintLine = line;
      if (breakpoints.forPath(pathOf(model!)).some((b) => b.line === line)) return hint.clear();
      hint.set([{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: "codicon codicon-debug-hint debug-glyph debug-hint", stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges } }]);
    }),
    editor.onMouseLeave(() => clearHint()),
    editor.onMouseDown((e) => {
      const model = editor.getModel();
      const line = e.target.position?.lineNumber;
      if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !line || !canSetBreakpointsIn(model)) return;
      // A test or a comment has its button there.
      if (e.target.element?.classList.contains("glyph-button")) return;
      const path = pathOf(model!);
      if (e.event.rightButton || (e.event.ctrlKey && e.event.leftButton && isMac())) {
        e.event.preventDefault();
        void showContextMenu(contextMenu("editor/lineNumber/context", glyphMenu(model!, line), { base: contextOfEditor(editor), args: [{ uri: model!.uri, lineNumber: line }] }));
        return;
      }
      if (!e.event.leftButton) return;
      const here = breakpoints.forPath(path).filter((b) => b.line === line);
      // Shift-click disables or enables, as in VS Code.
      if (here.length && e.event.shiftKey) breakpoints.setEnabled(here, !here[0]!.enabled);
      else if (here.length) breakpoints.remove(here);
      else breakpoints.add(path, line);
      clearHint();
    }),
  ];
  editor.onDidDispose(() => disposables.forEach((d) => d.dispose()));
}

// ---- Hover ----

async function lookUp(session: DebugSession, frameId: number, expression: string): Promise<{ value: string; reference: number } | undefined> {
  const names = expression.split(/\.|->|::/);
  let candidates: Variable[] = [];
  for (const scope of await session.scopes(frameId)) {
    if (scope.expensive) continue;
    candidates.push(...(await session.variables(scope.variablesReference)));
  }
  let found: Variable | undefined;
  for (const name of names) {
    found = candidates.find((v) => v.name === name);
    if (!found) return undefined;
    candidates = found.variablesReference ? await session.variables(found.variablesReference) : [];
  }
  return found && { value: found.value, reference: found.variablesReference };
}

const MAX_HOVER = 4000;

/** What to show the value of: as an extension for the language says, else by the look of it. */
async function expressionFor(model: monaco.editor.ITextModel, position: monaco.Position, token: monaco.CancellationToken): Promise<{ expression: string; range: monaco.IRange } | undefined> {
  const providers = evaluatableExpressions.ordered(model);
  for (const provider of providers) {
    const given = await provider.provideExpression(model, position, token).catch(() => undefined);
    if (given) return { range: given.range, expression: given.expression ?? model.getValueInRange(given.range) };
  }
  if (providers.length) return undefined;
  const { lineNumber, column } = position;
  const found = expressionAt(model.getLineContent(lineNumber), column);
  return found && { expression: found.expression, range: new monaco.Range(lineNumber, found.start, lineNumber, found.end) };
}

async function provideHover(model: monaco.editor.ITextModel, position: monaco.Position, token: monaco.CancellationToken): Promise<monaco.languages.Hover | null> {
  const session = focusedSession.peek();
  const frame = focusedFrame.peek();
  if (!session || !frame || debugState.peek() !== "stopped") return null;
  const found = await expressionFor(model, position, token);
  if (!found) return null;
  let value: string;
  let reference = 0;
  try {
    if (session.capabilities.supportsEvaluateForHovers) {
      const result = await session.evaluate(found.expression, frame.id, "hover");
      value = result.result;
      reference = result.variablesReference;
    } else {
      const result = await lookUp(session, frame.id, found.expression);
      if (!result) return null;
      value = result.value;
      reference = result.reference;
    }
  } catch {
    return null;
  }
  let text = value;
  if (reference) {
    const children = await session.variables(reference).catch(() => [] as Variable[]);
    const shown = children.slice(0, 50).map((c) => `${c.name}: ${c.value}`);
    if (children.length > shown.length) shown.push(t("… {0} more", children.length - shown.length));
    if (shown.length) text += `\n${shown.map((l) => `  ${l}`).join("\n")}`;
  }
  if (text.length > MAX_HOVER) text = `${text.slice(0, MAX_HOVER)}…`;
  const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return {
    range: found.range,
    contents: [{ value: `${fence}\n${text}\n${fence}` }],
  };
}

// ---- Start ----

export function startDebugEditor(): void {
  for (const editor of monaco.editor.getEditors()) attach(editor);
  monaco.editor.onDidCreateEditor((editor) => attach(editor));
  followCells(breakpoints);
  effect(() => {
    void textFiles.files.value;
    void cellTexts();
    void breakpoints.source.value;
    void breakpoints.status.value;
    void breakpoints.activated.value;
    void focusedFrame.value;
    const thread = focusedThread.value;
    void thread?.frames.value;
    void thread?.stopped.value;
    redecorate();
  });
  monaco.languages.registerHoverProvider("*", { provideHover });
}

/** The active editor's file and cursor, for the editor commands. */
export function activeLocation(): { path: string; model: monaco.editor.ITextModel; editor: monaco.editor.ICodeEditor; selections: monaco.Selection[] } | undefined {
  const editor = editors.activeCodeEditor();
  const model = editor?.getModel();
  if (!editor || !model || (model.uri.scheme !== "file" && model.uri.scheme !== CELL_SCHEME)) return undefined;
  return { path: pathOf(model), model, editor, selections: editor.getSelections() ?? [] };
}
