// Commands for moving in lists (SRS WB-12), so that they can have any key.
// Every list handles the usual keys itself, so a command presses that key in
// the one that has the focus, in the way of Vim's letters (vim/listKeys.ts).

import { isMac } from "../../base/os";
import { registerCommand } from "../commands";
import { createContextKey, isEditable } from "../context";
import { sendKey } from "../keybindings/dispatcher";

/** Elements with rows, whether these or the element itself take the focus. */
const LISTS = "[data-vim-keys]:not(input), .tree, .monaco-list";

/** The list that the focus is in, not counting buttons and text fields in its rows. */
export function focusedList(element: Element | null = document.activeElement): Element | undefined {
  if (!element || isEditable(element) || element.matches("button, a, input, select")) return undefined;
  return element.closest(LISTS) ?? undefined;
}

type Key = readonly [key: string, modifiers?: "shift" | "alt" | "mod" | "mod+shift"];

const COMMANDS: readonly (readonly [id: string, title: string, key: Key])[] = [
  ["list.focusDown", "Focus Next Row", ["ArrowDown"]],
  ["list.focusUp", "Focus Previous Row", ["ArrowUp"]],
  ["list.focusPageDown", "Focus a Page Down", ["PageDown"]],
  ["list.focusPageUp", "Focus a Page Up", ["PageUp"]],
  ["list.focusFirst", "Focus First Row", ["Home"]],
  ["list.focusLast", "Focus Last Row", ["End"]],
  ["list.focusAnyDown", "Focus Next Row, Keeping the Selection", ["ArrowDown", "alt"]],
  ["list.focusAnyUp", "Focus Previous Row, Keeping the Selection", ["ArrowUp", "alt"]],
  ["list.expandSelectionDown", "Extend Selection Down", ["ArrowDown", "shift"]],
  ["list.expandSelectionUp", "Extend Selection Up", ["ArrowUp", "shift"]],
  ["list.toggleSelection", "Select or Deselect Row", ["Enter", "mod+shift"]],
  ["list.selectAll", "Select All Rows", ["a", "mod"]],
  ["list.select", "Open Row", ["Enter"]],
  ["list.toggleExpand", "Expand or Collapse Row", [" "]],
  ["list.expand", "Expand Row", ["ArrowRight"]],
  ["list.collapse", "Collapse Row", ["ArrowLeft"]],
  ["list.clear", "Clear Selection", ["Escape"]],
];

function modifiersOf([, modifiers]: Key): KeyboardEventInit {
  const mod = modifiers?.startsWith("mod");
  return { shiftKey: modifiers?.endsWith("shift"), altKey: modifiers === "alt", metaKey: mod && isMac(), ctrlKey: mod && !isMac() };
}

export function startListCommands(): void {
  const focus = createContextKey("listFocus", false);
  const update = () => focus.set(!!focusedList());
  window.addEventListener("focusin", update, true);
  window.addEventListener("focusout", () => queueMicrotask(update), true);
  for (const [id, title, key] of COMMANDS) {
    registerCommand({
      id,
      title,
      category: "List",
      precondition: "listFocus",
      run: () => {
        if (focusedList()) sendKey(document.activeElement!, key[0], modifiersOf(key));
      },
    });
  }
}
