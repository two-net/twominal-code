// Vim mode in the workbench (SRS VIM-1 to VIM-12): the command that turns it
// on and off, and what follows the mode outside the editors.

import { effect } from "@preact/signals";
import { isMac } from "../../base/os";
import { monaco } from "../../editor-core/monaco";
import { setKeyRepeat } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { createContextKey } from "../context";
import { editors } from "../editor/editors";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { adjacentChange } from "../scm/quickDiff";
import { suspendedMessage } from "./conflicts";
import { NEXT_CHANGE, PREVIOUS_CHANGE } from "./defaultKeymap";
import { startListKeys } from "./listKeys";
import { suspendedBy, VIM_ENABLED, vimActive, vimWanted } from "./vimMode";

async function toggleVim(): Promise<void> {
  const on = !vimWanted.peek();
  // Off is the default, so it needs no entry in the settings file.
  await configuration.update(VIM_ENABLED, on || undefined);
  const extension = suspendedBy.peek();
  if (on && extension) notifications.info(suspendedMessage(extension));
}

/** To the next change against Git in the active file, or between the sides of a diff editor. */
function goToChange(forward: boolean): void {
  const editor = editors.activeCodeEditor();
  const diff = monaco.editor.getDiffEditors().find((d) => d.getModifiedEditor() === editor);
  if (diff) {
    diff.goToDiff(forward ? "next" : "previous");
    return;
  }
  const model = editor?.getModel();
  const position = editor?.getPosition();
  if (!editor || !model || !position) return;
  const line = adjacentChange(model, position.lineNumber, forward);
  if (line === undefined) return;
  editor.setPosition({ lineNumber: line, column: Math.max(1, model.getLineFirstNonWhitespaceColumn(line)) });
  editor.revealLineInCenterIfOutsideViewport(line);
}

/** Turns the engine on and off, one after the other, and loads it the first time. */
let switching: Promise<void> = Promise.resolve();

function follow(active: boolean): void {
  switching = switching.then(async () => {
    // Without Vim mode nothing of it is loaded.
    if (!active && !loaded) return;
    loaded = true;
    const { enableVim, disableVim } = await import("./vimStatus");
    if (active === vimActive.peek()) (active ? enableVim : disableVim)();
  }).catch((err) => {
    mainLog.error(`Cannot turn Vim mode ${active ? "on" : "off"}: ${err?.stack ?? err}`);
    if (active) notifications.error(`Vim mode could not start: ${err?.message ?? err}`);
  });
}
let loaded = false;

/** Done when the editors have Vim mode, if it is on. The first file must not open before. */
export const vimReady = (): Promise<void> => switching;

export function startVim(): void {
  registerCommand({ id: "twominal.vim.toggle", title: "Toggle Vim Mode", category: "Vim", run: toggleVim });
  registerCommand({ id: NEXT_CHANGE, title: "Go to Next Change", category: "Vim", run: () => goToChange(true) });
  registerCommand({ id: PREVIOUS_CHANGE, title: "Go to Previous Change", category: "Vim", run: () => goToChange(false) });
  startListKeys();
  const activeKey = createContextKey("vim.active", false);
  effect(() => {
    const active = vimActive.value;
    activeKey.set(active);
    follow(active);
  });
  if (isMac()) {
    effect(() => {
      setKeyRepeat(vimActive.value).catch((err) => mainLog.error(`Cannot set whether keys repeat: ${err?.message ?? err}`));
    });
  }
}
