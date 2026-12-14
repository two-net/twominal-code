// Commands for moving in lists (SRS ACC-1), so that they can have any key.
// Every list handles the usual keys itself, so a command presses that key in
// the one that has the focus, in the way of Vim's letters (vim/listKeys.ts).

import { t } from "../../base/l10n";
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
  ["list.focusDown", t("Focus Next Row"), ["ArrowDown"]],
  ["list.focusUp", t("Focus Previous Row"), ["ArrowUp"]],
  ["list.focusPageDown", t("Focus a Page Down"), ["PageDown"]],
  ["list.focusPageUp", t("Focus a Page Up"), ["PageUp"]],
  ["list.focusFirst", t("Focus First Row"), ["Home"]],
  ["list.focusLast", t("Focus Last Row"), ["End"]],
  ["list.focusAnyDown", t("Focus Next Row, Keeping the Selection"), ["ArrowDown", "alt"]],
  ["list.focusAnyUp", t("Focus Previous Row, Keeping the Selection"), ["ArrowUp", "alt"]],
  ["list.expandSelectionDown", t("Extend Selection Down"), ["ArrowDown", "shift"]],
  ["list.expandSelectionUp", t("Extend Selection Up"), ["ArrowUp", "shift"]],
  ["list.toggleSelection", t("Select or Deselect Row"), ["Enter", "mod+shift"]],
  ["list.selectAll", t("Select All Rows"), ["a", "mod"]],
  ["list.select", t("Open Row"), ["Enter"]],
  ["list.toggleExpand", t("Expand or Collapse Row"), [" "]],
  ["list.expand", t("Expand Row"), ["ArrowRight"]],
  ["list.collapse", t("Collapse Row"), ["ArrowLeft"]],
  ["list.clear", t("Clear Selection"), ["Escape"]],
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
      category: t("List"),
      precondition: "listFocus",
      run: () => {
        if (focusedList()) sendKey(document.activeElement!, key[0], modifiersOf(key));
      },
    });
  }
}
