// Editor history: the files opened most recently (Quick Open lists them
// first) and the locations Go Back and Go Forward move between.
//
// A location is recorded when another editor becomes active and when the
// cursor jumps (more than a few lines, or by a command such as Go to Line);
// moving the cursor a little updates the current location instead.

import { effect, signal, type ReadonlySignal } from "@preact/signals";
import { t } from "../../base/l10n";
import { registerCommand } from "../commands";
import { createContextKey } from "../context";
import type { monaco } from "../../editor-core/monaco";
import { onDidChangeActiveCursor, trackActiveEditor } from "./activeEditor";
import { editors, inputPath, isComparison, typeOf, type EditorGroup, type EditorInput } from "./editors";

/** Paths of files shown in editors here, most recent first. */
export const recentlyOpened = signal<readonly string[]>([]);
const RECENT_LIMIT = 200;

interface Location {
  group: EditorGroup;
  input: EditorInput;
  selection?: monaco.IRange;
}

const NAVIGATION_LIMIT = 50;
/** A cursor move of more lines than this is a jump. */
const JUMP_LINES = 10;

/**
 * Set while something else than the user moves the editor, as when it follows
 * an agent. None of that is kept; where it ends is, when this is unset.
 */
export const historyPaused = signal(false);

/** Commands under way that may go somewhere else: however near it is, Go Back returns from there. */
let leaving = 0;

const stack: Location[] = [];
let index = -1;
let navigating = false;
const canBack = signal(false);
const canForward = signal(false);
/** Whether there is somewhere to go, for the buttons of the title bar. */
export const canNavigateBack: ReadonlySignal<boolean> = canBack;
export const canNavigateForward: ReadonlySignal<boolean> = canForward;

function updateKeys(): void {
  canBack.value = index > 0;
  canForward.value = index < stack.length - 1;
}

function sameInput(a: Location | undefined, b: Location): boolean {
  return !!a && a.group === b.group && a.input.id === b.input.id;
}

function record(location: Location, replace: boolean): void {
  if (navigating) return;
  const current = stack[index];
  if (replace && sameInput(current, location)) {
    stack[index] = location;
    return;
  }
  stack.splice(index + 1);
  stack.push(location);
  if (stack.length > NAVIGATION_LIMIT) stack.shift();
  index = stack.length - 1;
  updateKeys();
}

const at = (position: monaco.IPosition): monaco.IRange => ({
  startLineNumber: position.lineNumber,
  startColumn: position.column,
  endLineNumber: position.lineNumber,
  endColumn: position.column,
});

/** Records a jump in the active editor, however short. Vim's motions say themselves which of them are jumps. */
export function recordJump(from: monaco.IPosition, to: monaco.IPosition): void {
  const group = editors.activeGroup.peek();
  const entry = group.active.peek();
  if (!entry || (from.lineNumber === to.lineNumber && from.column === to.column)) return;
  record({ group, input: entry.input, selection: at(from) }, true);
  record({ group, input: entry.input, selection: at(to) }, false);
}

/** Runs a command whose moves of the cursor are jumps, such as Go to Definition. */
export async function jumping<T>(run: () => Promise<T>): Promise<T> {
  leaving++;
  try {
    return await run();
  } finally {
    leaving--;
  }
}

/** Whether its group is there, and its editor too, or can be opened again. What an extension drew cannot, once it is closed. */
const canGo = ({ group, input }: Location): boolean => editors.groups.peek().includes(group) && (input.kind !== "custom" || !input.dispose || inputPath(input) !== undefined || !!group.find(input.id));

async function go(step: -1 | 1): Promise<void> {
  let target = index + step;
  while (target >= 0 && target < stack.length && !canGo(stack[target])) target += step;
  const location = stack[target];
  if (!location) return;
  index = target;
  updateKeys();
  navigating = true;
  try {
    const path = inputPath(location.input);
    const open = location.group.find(location.input.id);
    if (open) editors.openInput(open.input, { group: location.group, selection: location.selection, preview: open.preview });
    else if (path && !isComparison(location.input)) await editors.openFile(path, { group: location.group, selection: location.selection, type: typeOf(location.input) });
    else editors.openInput(location.input, { group: location.group, selection: location.selection });
  } finally {
    // The editor reports the cursor it was given a moment later.
    setTimeout(() => (navigating = false), 50);
  }
}

function startRecent(): void {
  effect(() => {
    const entry = editors.activeEntry.value;
    if (historyPaused.value) return;
    const path = entry && !isComparison(entry.input) ? inputPath(entry.input) : undefined;
    if (!path) return;
    const list = recentlyOpened.peek();
    if (list[0] === path) return;
    recentlyOpened.value = [path, ...list.filter((p) => p !== path)].slice(0, RECENT_LIMIT);
  });
}

function startNavigation(): void {
  trackActiveEditor();
  effect(() => {
    const group = editors.activeGroup.value;
    const entry = group.active.value;
    if (!entry || historyPaused.value) return;
    record({ group, input: entry.input }, false);
  });
  onDidChangeActiveCursor(({ editor, event }) => {
    if (historyPaused.peek()) return;
    const group = editors.activeGroup.peek();
    const entry = group.active.peek();
    if (!entry || editor !== editors.activeCodeEditor()) return;
    const { position } = event;
    const selection = at(position);
    const current = stack[index];
    const previous = current?.selection?.startLineNumber;
    // Reason 3 is an explicit move (Monaco's CursorChangeReason.Explicit), e.g. Go to Line.
    const jump = previous === undefined || leaving > 0 || Math.abs(position.lineNumber - previous) > JUMP_LINES || (event.reason === 3 && event.source !== "keyboard" && event.source !== "mouse");
    record({ group, input: entry.input, selection }, !(jump && previous !== undefined));
  });
}

export function startEditorHistory(): void {
  startRecent();
  startNavigation();
  const back = createContextKey("canNavigateBack", false);
  const forward = createContextKey("canNavigateForward", false);
  effect(() => {
    back.set(canBack.value);
    forward.set(canForward.value);
  });
  registerCommand({ id: "workbench.action.navigateBack", title: t("Go Back"), category: t("Go"), run: () => go(-1) });
  registerCommand({ id: "workbench.action.navigateForward", title: t("Go Forward"), category: t("Go"), run: () => go(1) });
  registerCommand({
    id: "workbench.action.clearEditorHistory",
    title: t("Clear Editor History"),
    category: t("View"),
    run: () => {
      recentlyOpened.value = [];
      stack.length = 0;
      index = -1;
      updateKeys();
    },
  });
}
