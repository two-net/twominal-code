// Vim mode in the workbench (SRS VIM-1 to VIM-12): the command that turns it
// on and off, and what follows the mode outside the editors.

import { effect } from "@preact/signals";
import { t } from "../../base/l10n";
import { isMac } from "../../base/os";
import { setKeyRepeat } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { createContextKey } from "../context";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { suspendedMessage } from "./conflicts";
import { startListKeys } from "./listKeys";
import { suspendedBy, VIM_ENABLED, vimActive, vimWanted } from "./vimMode";

async function toggleVim(): Promise<void> {
  const on = !vimWanted.peek();
  // On is the default (A3), so only off needs an entry in the settings file.
  await configuration.update(VIM_ENABLED, on ? undefined : false);
  const extension = suspendedBy.peek();
  if (on && extension) notifications.info(suspendedMessage(extension));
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
    if (active) notifications.error(t("Vim mode could not start: {0}", err?.message ?? err));
  });
}
let loaded = false;

/** Done when the editors have Vim mode, if it is on. The first file must not open before. */
export const vimReady = (): Promise<void> => switching;

export function startVim(): void {
  registerCommand({ id: "twominal.vim.toggle", title: t("Toggle Vim Mode"), category: "Vim", run: toggleVim });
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
