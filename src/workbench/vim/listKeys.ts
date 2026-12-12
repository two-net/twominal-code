// Vim's keys for moving, in lists (SRS VIM-10). While Vim mode is on, a key
// such as `j` in an element marked with `LIST_KEYS_ATTRIBUTE` becomes the key
// the list already handles, here ArrowDown. So a list supports Vim's keys by
// handling the usual ones and carrying the attribute; nothing else in it
// knows about Vim, except that `/` reaches it as it is, for its search box.
//
// In a palette the letters are text, so only Ctrl with a letter moves.

import { isEditable } from "../context";
import { interceptKeys } from "../keybindings/dispatcher";
import { handlesKey, vimActive } from "./vimMode";

/** Marks a list: `data-vim-keys`, or `data-vim-keys="text"` where letters are typed into it. */
export const LIST_KEYS_ATTRIBUTE = "data-vim-keys";

const KEY_CODES = { ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageDown: 34, PageUp: 33, Enter: 13 } as const;
type ListKey = keyof typeof KEY_CODES;

const PLAIN: Record<string, ListKey> = { j: "ArrowDown", k: "ArrowUp", h: "ArrowLeft", l: "ArrowRight", G: "End", o: "Enter" };
/** Lists move by whole pages only, so half a page is a page, too. */
const CTRL: Record<string, ListKey> = { d: "PageDown", f: "PageDown", u: "PageUp", b: "PageUp" };
const TEXT_CTRL: Record<string, ListKey> = { j: "ArrowDown", n: "ArrowDown", k: "ArrowUp", p: "ArrowUp" };

/** How long a first `g` waits for the second. */
const G_TIMEOUT = 1000;
let pendingG: { list: Element; at: number } | undefined;

/** What a key means in a list: a key to press instead, or "pending" for the first `g` of `gg`. */
export function translateListKey(e: KeyboardEvent, list: Element): ListKey | "pending" | undefined {
  const first = pendingG;
  if (!["Shift", "Control", "Alt", "Meta"].includes(e.key)) pendingG = undefined;
  if (e.metaKey || e.altKey || e.isComposing) return undefined;
  const text = list.getAttribute(LIST_KEYS_ATTRIBUTE) === "text";
  if (e.ctrlKey) {
    if (e.shiftKey || handlesKey(`<C-${e.key}>`) === false) return undefined;
    return (text ? TEXT_CTRL : CTRL)[e.key];
  }
  if (text) return undefined;
  if (e.key === "g") {
    if (first?.list === list && e.timeStamp - first.at < G_TIMEOUT) return "Home";
    pendingG = { list, at: e.timeStamp };
    return "pending";
  }
  return PLAIN[e.key];
}

export function startListKeys(): void {
  interceptKeys((e, target) => {
    if (!vimActive.peek()) return false;
    // Monaco's own lists, such as the references in a peek view, know the usual keys, too.
    const list = target?.closest(`[${LIST_KEYS_ATTRIBUTE}], .monaco-list`);
    if (!target || !list) return false;
    // A name being edited in the list is text.
    if (isEditable(target) && list.getAttribute(LIST_KEYS_ATTRIBUTE) !== "text") return false;
    const key = translateListKey(e, list);
    if (!key) return false;
    if (key !== "pending") target.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, keyCode: KEY_CODES[key], repeat: e.repeat, bubbles: true, cancelable: true }));
    return true;
  });
}
