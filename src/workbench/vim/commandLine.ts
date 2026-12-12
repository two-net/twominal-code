// Vim's command line: the line for `:`, `/` and `?`, and what Vim says. It
// lies over the bottom of the editor group, so that the text does not move,
// and it is there with the status bar hidden, too (SRS VIM-6, VIM-7).

import { StandardKeyboardEvent } from "monaco-editor/base/browser/keyboardEvent";
import type { VimAdapter } from "../../editor-core/vim/adapter";
import { Vim } from "../../editor-core/vim/engine";
import { keybindingService } from "../services";
import { OWN_KEYS_ATTRIBUTE } from "../keybindings/dispatcher";

/** Says something in the command line's place. */
export function say(cm: VimAdapter, text: string): void {
  const message = document.createElement("div");
  message.className = "cm-vim-message";
  message.textContent = text;
  cm.openNotification(message);
}

/** The status bar says what is recorded, and one line yanked needs no words: Vim tells from three on. */
function isWorthSaying(message: string): boolean {
  if (message.startsWith("recording @")) return false;
  const yanked = /^(\d+) lines yanked/.exec(message);
  return !yanked || Number(yanked[1]) > 2;
}

/** A hint about regular expressions helps where nothing was found, and only there. */
function withoutHint(message: Element | null): void {
  if (message?.textContent?.startsWith("Found ")) message.textContent = message.textContent.replace(/ \(set nopcre.*$/, "");
}

/** Shows the adapter's prompts and messages while the result has not been called. */
export function showCommandLine(cm: VimAdapter): () => void {
  let shown: HTMLElement | undefined;
  const update = () => {
    const { dialog } = cm.state;
    if (dialog === shown) return;
    shown?.remove();
    shown = undefined;
    if (!dialog) return;
    const input = dialog.querySelector("input");
    if (!input && !isWorthSaying(dialog.textContent ?? "")) return;
    shown = dialog;
    if (input) {
      // The engine's keys come before the workbench's here.
      dialog.setAttribute(OWN_KEYS_ATTRIBUTE, "");
      if (!input.hasAttribute("aria-label")) input.setAttribute("aria-label", input.previousSibling?.textContent === ":" ? "Vim command" : "Vim search");
      dialog.addEventListener("keydown", (e) => onKey(cm, input, e));
    } else {
      dialog.setAttribute("role", "status");
      withoutHint(dialog.querySelector(".cm-vim-message"));
    }
    const container = cm.editor.getContainerDomNode();
    (container.closest(".editor-group-body") ?? container).append(dialog);
  };
  cm.on("dialog", update);
  return () => {
    cm.off("dialog", update);
    shown?.remove();
  };
}

/** Where `<C-r>` waits for the name of a register. */
const waiting = new WeakSet<HTMLInputElement>();

/** What the engine has left of the keys. */
function onKey(cm: VimAdapter, input: HTMLInputElement, e: KeyboardEvent): void {
  if (e.defaultPrevented || e.isComposing) return;
  const done = () => {
    e.preventDefault();
    e.stopPropagation();
  };
  const insert = (text: string, from = input.selectionStart ?? input.value.length) => {
    input.setRangeText(text, from, input.selectionEnd ?? input.value.length, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  if (waiting.has(input) && e.key !== "Control" && e.key !== "Shift") {
    waiting.delete(input);
    done();
    if (e.ctrlKey && e.key === "w") return insert(wordAtCursor(cm));
    if (!e.ctrlKey && e.key.length === 1) insert(Vim.getRegisterController().getRegister(e.key).toString().replace(/\n$/, ""));
    return;
  }
  if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
    const start = input.selectionStart ?? 0;
    switch (e.key) {
      case "w":
        done();
        return insert("", /(?:\w+|[^\w\s]+)?\s*$/.exec(input.value.slice(0, start))!.index);
      case "h":
        done();
        return insert("", input.selectionStart === input.selectionEnd ? Math.max(0, start - 1) : start);
      case "r":
        done();
        waiting.add(input);
        return;
      case "p":
      case "n":
        done();
        input.dispatchEvent(new KeyboardEvent("keydown", { key: e.key === "p" ? "ArrowUp" : "ArrowDown", bubbles: true, cancelable: true }));
        return;
    }
  }
  // The workbench's own, such as the palette's.
  if ((e.metaKey || e.ctrlKey || /^F\d/.test(e.key)) && keybindingService().dispatchEvent(new StandardKeyboardEvent(e), input)) done();
}

function wordAtCursor(cm: VimAdapter): string {
  const { line, ch } = cm.getCursor();
  return cm.model.getWordAtPosition({ lineNumber: line + 1, column: ch + 1 })?.word ?? "";
}
