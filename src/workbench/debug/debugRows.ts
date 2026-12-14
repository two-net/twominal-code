// What can be done with the rows of the Run and Debug view (SRS ACC-1): a
// command acts on the row it is given, by the row's menu, or on the one that
// has the focus.

import { signal } from "@preact/signals";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { t } from "../../base/l10n";
import { errorMessage } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { notifications } from "../notifications/notifications";
import { quickInput } from "../quickinput/quickinput";
import { rowKind } from "../ui/rowKind";
import type { FunctionBreakpoint, SourceBreakpoint } from "./breakpoints";
import { editBreakpoint } from "./debugEditor";
import {
  addWatch,
  breakpoints,
  copyValue,
  focus,
  focusedFrame,
  focusedSession,
  focusedThread,
  inspectionVersion,
  openFrame,
  removeWatch,
  sessions,
  watchExpressions,
  type WatchExpression,
} from "./debugService";
import type { DebugSession, ThreadModel } from "./debugSession";
import type { StackFrame, Variable } from "./protocol";

/** A variable, in Variables or inside a watched expression. `parentReference`: what it is in, to set its value there. */
export interface VariableRow {
  session: DebugSession;
  key: string;
  variable: Variable;
  parentReference?: number;
}
export interface WatchRow {
  watch: WatchExpression;
  value?: string;
}
export interface CallStackRow {
  session: DebugSession;
  thread?: ThreadModel;
  frame?: StackFrame;
}
export type BreakpointRow = SourceBreakpoint | FunctionBreakpoint;

export const variableRows = rowKind<VariableRow>("variablesFocused");
export const watchRows = rowKind<WatchRow>("watchExpressionsFocused");
export const callStackRows = rowKind<CallStackRow>("callStackFocused");
export const breakpointRows = rowKind<BreakpointRow>("breakpointsFocused");

/** The watch being edited: its id, or "new". */
export const editingWatch = signal<number | "new" | undefined>(undefined);

/** Expanded nodes by path, kept across steps as VS Code keeps them. */
export const expandedPaths = signal<ReadonlySet<string>>(new Set());
export function toggleExpanded(path: string): void {
  const next = new Set(expandedPaths.value);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  expandedPaths.value = next;
}
const collapse = (prefix: string) => (expandedPaths.value = new Set([...expandedPaths.peek()].filter((path) => !path.startsWith(`${prefix}/`))));

/** A thread or session from its menu is the one that is meant from then on. Others may give arguments of their own. */
export function focusGiven(row: unknown): CallStackRow | undefined {
  const session = row && typeof row === "object" && "session" in row ? sessions.peek().find((one) => one === (row as CallStackRow).session) : undefined;
  if (!session) return undefined;
  const { thread } = row as CallStackRow;
  if (thread) focus(session, thread);
  return { session, thread };
}

export const canSet = ({ session, parentReference }: VariableRow): boolean => !!session.capabilities.supportsSetVariable && !!parentReference;

async function setValue(row: VariableRow): Promise<void> {
  const { session, variable, parentReference } = row;
  // Return does this, too, and opens what it cannot change.
  if (!canSet(row)) return variable.variablesReference ? toggleExpanded(row.key) : undefined;
  const value = await quickInput.input({ prompt: t("Set the value of '{0}'", variable.name), value: variable.value });
  if (value === undefined) return;
  try {
    await session.setVariable(parentReference!, variable.name, value);
  } catch (error) {
    notifications.error(errorMessage(error), { source: t("Debug") });
  }
  inspectionVersion.value++;
}

export async function renameFunction(b: FunctionBreakpoint): Promise<void> {
  const name = await quickInput.input({ placeholder: t("Function to break on"), value: b.name });
  if (name === undefined) return;
  if (name.trim()) breakpoints.updateFunction(b, { name: name.trim() });
  else breakpoints.remove([b]);
}

async function editCondition(b: BreakpointRow): Promise<void> {
  if ("path" in b) return editBreakpoint({ breakpoint: b, path: b.path, line: b.line });
  const value = await quickInput.input({ placeholder: t("Break when expression evaluates to true. 'Enter' to accept, 'esc' to cancel."), value: b.condition ?? "" });
  if (value !== undefined) breakpoints.updateFunction(b, { condition: value });
}

const stackText = (thread: ThreadModel) => thread.frames.peek().map((f) => `${f.name}${f.source?.path ? ` (${f.source.path}:${f.line})` : ""}`).join("\n");

/** Goes to another frame of the thread: `to` gets its place among them all. */
function goToFrame(to: (index: number, last: number) => number): void {
  const [session, thread, frame] = [focusedSession.peek(), focusedThread.peek(), focusedFrame.peek()];
  const frames = thread?.frames.peek().filter((one) => one.presentationHint !== "label") ?? [];
  const index = frames.findIndex((one) => one.id === frame?.id);
  const next = frames[Math.max(0, Math.min(frames.length - 1, to(index, frames.length - 1)))];
  if (!session || !thread || !next || next.id === frame?.id) return;
  focus(session, thread, next);
  void openFrame(session, next, false);
}

async function pickSession(): Promise<void> {
  const items = sessions.peek().map((session) => ({ label: session.name, description: session.state.peek() === "stopped" ? t("Paused") : t("Running"), session }));
  const picked = await quickInput.pick(items, { placeholder: t("Select a debug session"), activeItem: items.find(({ session }) => session === focusedSession.peek()), keepOrder: true });
  if (picked) focus(picked.session, undefined, undefined, true);
}

export function registerDebugRowCommands(): void {
  const add = (id: string, title: string, precondition: string | undefined, run: (row?: any) => unknown) => registerCommand({ id, title, category: t("Debug"), precondition, run });

  add("debug.setVariable", t("Set Value"), "variablesFocused", variableRows.on(setValue));
  add("workbench.debug.viewlet.action.copyValue", t("Copy Value"), "variablesFocused || watchExpressionsFocused", async (given?: VariableRow | WatchRow) => {
    const row = given ?? variableRows.focused() ?? watchRows.focused();
    if (row) await writeText("variable" in row ? await copyValue(row.session, row.variable) : (row.value ?? ""));
  });
  add("debug.copyEvaluatePath", t("Copy as Expression"), "variablesFocused", variableRows.on(({ variable }) => variable.evaluateName && writeText(variable.evaluateName)));
  add("debug.addToWatchExpressions", t("Add Variable to Watch"), "variablesFocused", variableRows.on(({ variable }) => variable.evaluateName && addWatch(variable.evaluateName)));
  add("variables.collapse", t("Collapse All Variables"), "inDebugMode", () => collapse("variables"));

  add("debug.renameWatchExpression", t("Edit Expression"), "watchExpressionsFocused", watchRows.on(({ watch }) => (editingWatch.value = watch.id)));
  add("debug.copyWatchExpression", t("Copy Expression"), "watchExpressionsFocused", watchRows.on(({ watch }) => writeText(watch.expression)));
  add("debug.removeWatchExpression", t("Remove Expression"), "watchExpressionsFocused", watchRows.on(({ watch }) => watchExpressions.peek().includes(watch) && removeWatch(watch)));
  add("watch.collapse", t("Collapse All Watch Expressions"), undefined, () => collapse("watch"));

  add("debug.copyStackTrace", t("Copy Call Stack"), "debugState == 'stopped'", (given?: CallStackRow) => {
    const thread = (given ?? callStackRows.focused())?.thread ?? focusedThread.peek();
    if (thread) return writeText(stackText(thread));
  });
  add("workbench.action.debug.selectDebugSession", t("Select Debug Session"), "inDebugMode", pickSession);
  add("workbench.action.debug.callStackUp", t("Navigate Up Call Stack"), "debugState == 'stopped'", () => goToFrame((index) => index + 1));
  add("workbench.action.debug.callStackDown", t("Navigate Down Call Stack"), "debugState == 'stopped'", () => goToFrame((index) => index - 1));
  add("workbench.action.debug.callStackTop", t("Navigate to Top of Call Stack"), "debugState == 'stopped'", () => goToFrame(() => 0));
  add("workbench.action.debug.callStackBottom", t("Navigate to Bottom of Call Stack"), "debugState == 'stopped'", () => goToFrame((_index, last) => last));

  add("debug.toggleBreakpoint", t("Enable or Disable Selected Breakpoint"), "breakpointsFocused", breakpointRows.on((b) => breakpoints.setEnabled([b], !b.enabled)));
  add("debug.editBreakpoint", t("Edit Condition..."), "breakpointsFocused", breakpointRows.on(editCondition));
  add("debug.editFunctionBreakpoint", t("Edit Function Breakpoint..."), "breakpointsFocused", breakpointRows.on((b) => ("path" in b ? undefined : renameFunction(b))));
  add("debug.removeBreakpoint", t("Remove Breakpoint"), "breakpointsFocused", breakpointRows.on((b) => breakpoints.remove([b])));
}
