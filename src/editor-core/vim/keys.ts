// Keys for the engine, in an editor that has the keyboard.

import { isMac } from "../../base/os";
import { adapterCommands, type ChangeObject, type VimAdapter } from "./adapter";
import { addKeyCommand, Vim } from "./engine";

/** The engine's name for a key, such as `j`, `<Esc>` or `<C-w>`; undefined for modifiers and dead keys. */
export function keyOf(cm: VimAdapter, e: KeyboardEvent): string | undefined {
  const { key, code } = e;
  // On Windows, AltGr is Ctrl and Alt: here it only made the character.
  const typed = !isMac() && e.ctrlKey && e.getModifierState("AltGraph") ? ({ key, code } as KeyboardEvent) : e;
  return Vim.vimKeyFromEvent(typed, cm.state.vim ?? undefined) || undefined;
}

/** Puts away the marked matches of the last search, as `:noh` does. */
export function clearSearchHighlight(cm: VimAdapter): void {
  const search = cm.state.vim?.searchState_;
  if (!search?.getOverlay()) return;
  cm.removeOverlay();
  search.setOverlay(null);
}

type VimState = NonNullable<VimAdapter["state"]["vim"]>;

/** What `.` repeats, in whichever file. The engine keeps it for each editor, but the text typed for all. */
let lastEdit: { by: VimAdapter; state: Pick<VimState, "lastEditInputState" | "lastEditActionCommand"> } | undefined;

/**
 * The engine has one list of jumps, and marks for each editor. Both belong to
 * the file here. The last change belongs to all files.
 */
function share(cm: VimAdapter): void {
  const { places } = cm;
  (Vim.getVimGlobalState_() as { jumpList: unknown }).jumpList = places.jumps;
  const { vim } = cm.state;
  if (!vim) return;
  vim.marks = places.named;
  // Its own may be newer: a command can come from the command line, too.
  if (lastEdit && lastEdit.by !== cm) Object.assign(vim, lastEdit.state);
}

function remember(cm: VimAdapter): void {
  const { vim } = cm.state;
  if (vim?.lastEditInputState) lastEdit = { by: cm, state: { lastEditInputState: vim.lastEditInputState, lastEditActionCommand: vim.lastEditActionCommand } };
}

/** Gives the engine a key. False if it has no use for it: then it is the editor's, or text. */
export function pressKey(cm: VimAdapter, key: string): boolean {
  const vim = cm.state.vim;
  if (!vim) return false;
  share(cm);
  // The engine forgets to, after a `:s` that found nothing. No question is open while the editor gets keys.
  vim.exMode = false;
  // Ctrl+C copies what is selected, and then leaves Visual mode.
  if (key === "<C-c>" && !isMac() && cm.somethingSelected()) {
    setTimeout(() => {
      if (cm.state.vim?.insertMode) cm.setCursor(cm.getCursor());
      else cm.vimOperation(() => Vim.handleKey(cm as never, "<Esc>", "user"));
    });
    return false;
  }
  if (key === "<Esc>" && !vim.insertMode && !vim.visualMode) clearSearchHighlight(cm);
  // Cleared by the engine's events when the command is complete.
  if (!vim.insertMode) vim.status = (vim.status ?? "") + key;
  let handled = !!Vim.multiSelectHandleKey(cm as never, key, "user");
  remember(cm);
  // Replace mode types over the text.
  if (!handled && cm.state.vim?.insertMode && cm.state.overwrite) {
    const text = key === "<Space>" ? " " : key;
    if (text.length === 1) {
      cm.overWriteSelection(text);
      handled = true;
    } else if (key === "<BS>") {
      adapterCommands.cursorCharLeft!(cm);
      handled = true;
    }
  }
  // Also when the command line has opened, which shows what comes next.
  if (cm.state.vim && (!handled || cm.state.dialog?.querySelector("input"))) cm.state.vim.status = "";
  if (handled) cm.signal("vim-keypress", key);
  return handled;
}

const FED = "<Fed>";
const fed = { keys: FED, type: "keyToKey" as const, toKeys: "", noremap: false };
addKeyCommand(fed);

/** Presses keys that a mapping stands for. `:` and `/` among them take the rest without opening the command line. */
export function feedKeys(cm: VimAdapter, keys: readonly string[]): void {
  share(cm);
  // `<` before `b>` is the character, and not the start of a key's name.
  fed.toKeys = keys.map((key, i) => (key === "<" && /^(?:[CSMA]-)*\w+>/i.test(keys.slice(i + 1).join("")) ? "<lt>" : key)).join("");
  const { macroModeState } = Vim.getVimGlobalState_();
  // A macro keeps what the mapping stood for when it was recorded.
  if (macroModeState.isRecording && !macroModeState.isPlaying) Vim.getRegisterController().getRegister(macroModeState.latestRegister).pushText(fed.toKeys);
  Vim.multiSelectHandleKey(cm as never, FED, "mapping");
  remember(cm);
}

/** Forgets a command that has only begun, with its count and register. */
export function forgetCommand(cm: VimAdapter): void {
  const { vim } = cm.state;
  if (!vim) return;
  const { constructor } = vim.inputState;
  vim.inputState = new (constructor as new () => VimState["inputState"])();
  vim.expectLiteralNext = false;
  cm.signal("vim-command-done");
}

/**
 * A completion replaces the letters typed before it. What is recorded for `.`
 * and macros only grows, so those letters are taken back out of it.
 */
function unrecordReplaced(cm: VimAdapter, change: ChangeObject | undefined): void {
  const { macroModeState } = Vim.getVimGlobalState_();
  if (macroModeState.isPlaying || !cm.state.vim?.insertMode || cm.isInMultiSelectMode()) return;
  const { changes } = macroModeState.lastInsertModeChanges;
  for (let c = change; c; c = c.next) {
    let left = c.text.join("\n") ? (c.replaced ?? 0) : 0;
    while (left > 0) {
      const last = changes[changes.length - 1];
      if (typeof last !== "string") break;
      changes.pop();
      if (last.length > left) changes.push(last.slice(0, last.length - left));
      left -= last.length;
    }
  }
}

/** Starts Vim mode on an editor. */
export function enterVim(cm: VimAdapter): void {
  // Before the engine's own listener, which adds the change.
  cm.on("change", (_, change) => unrecordReplaced(cm, change as ChangeObject));
  cm.on("vim-command-done", () => {
    if (cm.state.vim) cm.state.vim.status = "";
  });
  cm.on("vim-mode-change", (e) => {
    const { mode, subMode } = e as { mode: string; subMode?: string };
    const { vim } = cm.state;
    if (!vim) return;
    vim.mode = subMode ? `${mode} ${subMode === "linewise" ? "line" : "block"}` : mode;
    vim.status = "";
  });
  Vim.enterVimMode(cm as never);
  // It would go to Insert mode when the browser pastes. The workbench decides about that.
  const { onPasteFn } = cm.state.vim as unknown as { onPasteFn?: () => void };
  if (onPasteFn) cm.getInputField().removeEventListener("paste", onPasteFn);
}

/** Goes back to Normal mode, with nothing half done. */
export function toNormalMode(cm: VimAdapter): void {
  const { vim } = cm.state;
  if (!vim) return;
  cm.vimOperation(() => {
    if (vim.insertMode) Vim.exitInsertMode(cm as never);
    if (vim.visualMode) Vim.exitVisualMode(cm as never);
  });
  forgetCommand(cm);
}

export function leaveVim(cm: VimAdapter): void {
  toNormalMode(cm);
  clearSearchHighlight(cm);
  Vim.leaveVimMode(cm as never);
  cm.detach();
}
