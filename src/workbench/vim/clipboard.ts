// The system clipboard as Vim's `+` and `*` registers (SRS VIM-5). The engine
// expects to read registers at once, but the clipboard answers later. So it
// is read before a key that will need it, and only then: macOS may tell the
// user each time something reads it.

import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { vimState } from "@replit/codemirror-vim-core";
import type { VimAdapter } from "../../editor-core/vim/adapter";
import { Vim } from "../../editor-core/vim/engine";
import { configuration } from "../config/configuration";
import { mainLog } from "../output/output";
import { VIM_CLIPBOARD } from "./vimMode";

const isClipboard = (register: string | undefined | null): boolean => register === "+" || register === "*";
const standsIn = (): boolean => configuration.get<boolean>(VIM_CLIPBOARD) === true;
const report = (what: string) => (err: unknown) => mainLog.error(`Cannot ${what} the clipboard: ${err instanceof Error ? err.message : String(err)}`);

class ClipboardRegister {
  linewise = false;
  blockwise = false;
  insertModeChanges: never[] = [];
  searchQueries: never[] = [];
  private text = "";
  /** Writes under way. A read waits for them, or `"+yy"+p` would get what was there before. */
  private written: Promise<void> = Promise.resolve();

  /** The engine goes through these to play a macro. */
  get keyBuffer(): string[] {
    return [this.text];
  }

  setText(text = "", linewise = false, blockwise = false): void {
    Object.assign(this, { text, linewise, blockwise });
    this.written = this.written.then(() => writeText(text)).catch(report("write to"));
  }

  pushText(text: string, linewise = false): void {
    this.setText(this.text + (linewise && !this.linewise ? "\n" : "") + text, linewise || this.linewise);
  }

  async read(): Promise<void> {
    await this.written;
    // It fails when there is something other than text, or nothing.
    const text = (await readText().catch(() => "")).replace(/\r\n/g, "\n");
    // Text from elsewhere is lines if it ends as one.
    if (text !== this.text) Object.assign(this, { text, linewise: text.endsWith("\n"), blockwise: false });
  }

  clear(): void {
    this.setText();
  }
  toString(): string {
    return this.text;
  }
}

const clipboard = new ClipboardRegister();
/** It has been read for the key that is being handled. */
let fresh = false;

/** Whether a key will put from the clipboard. */
function needsClipboard(cm: VimAdapter, key: string): boolean {
  const vim = cm.state.vim;
  if (!vim) return false;
  const before = vim.inputState.keyBuffer.join("");
  if (vim.insertMode) return before === "<C-r>" && isClipboard(key);
  if (/^\d*[[\]]?$/.test(before) && /^p$/i.test(key)) return isClipboard(vim.inputState.registerName) || (standsIn() && !vim.inputState.registerName);
  if (before === "" && key === ".") {
    const register = vim.lastEditInputState?.registerName;
    return isClipboard(register) || (standsIn() && !register && (vim.lastEditActionCommand as { action?: string } | undefined)?.action === "paste");
  }
  if (/^\d*@$/.test(before) && !isClipboard(key)) {
    const name = key === "@" ? Vim.getVimGlobalState_().macroModeState.latestRegister : key;
    const macro = Vim.getRegisterController().getRegister(name).toString();
    return /"[+*]|<C-r>[+*]/.test(macro) || (standsIn() && /p/i.test(macro));
  }
  return isClipboard(key) && /^\d*@$/.test(before);
}

/** Runs `press`, which gives `key` to the engine, with the clipboard read if it needs that. */
export function withClipboard(cm: VimAdapter, key: string, press: () => boolean, hold: (wait: Promise<void>) => void): boolean {
  if (!needsClipboard(cm, key)) return press();
  hold(
    clipboard.read().then(() => {
      fresh = true;
      try {
        press();
      } finally {
        fresh = false;
      }
    }),
  );
  return true;
}

interface Actions {
  continuePaste(cm: VimAdapter, args: unknown, vim: vimState, text: string, register: unknown): void;
}

/** Puts the registers in the engine's place. `hold` keeps later keys back until a promise is done. */
export function installClipboard(hold: (wait: Promise<void>) => void): void {
  const controller = Vim.getRegisterController();
  controller.registers["+"] = controller.registers["*"] = clipboard as never;
  if (!controller.isValidRegister("*")) {
    delete controller.registers["*"];
    Vim.defineRegister("*", clipboard as never);
  }

  const pushText = controller.pushText.bind(controller);
  controller.pushText = (name, operator, text, linewise, blockwise) => {
    // For `+` the engine would also write to the clipboard itself, in a way that a web view refuses.
    pushText(name === "+" ? "*" : name, operator, text, linewise, blockwise);
    if (!name && standsIn()) clipboard.setText(linewise && !text.endsWith("\n") ? `${text}\n` : text, linewise, blockwise);
  };

  Vim.defineAction("paste", function (this: Actions, cm: VimAdapter, args: { registerName?: string }, vim: vimState) {
    const name = args.registerName || (standsIn() ? "+" : undefined);
    const register = controller.getRegister(name);
    const put = () => this.continuePaste(cm, args, vim, register.toString(), register);
    // Not foreseen: from `:put +`, or in a mapping.
    if (isClipboard(name) && !fresh) hold(clipboard.read().then(() => cm.vimOperation(put)));
    else put();
  } as never);
}
