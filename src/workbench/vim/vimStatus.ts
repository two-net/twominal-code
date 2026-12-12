// The mode, the keys of a command that has begun and the macro being recorded,
// in the status bar (SRS VIM-7). They come last on its left side, so that a
// change in their width moves nothing else.

import { effect } from "@preact/signals";
import { Vim } from "../../editor-core/vim/engine";
import { activeEditorTick } from "../editor/activeEditor";
import { editors } from "../editor/editors";
import { removeStatusbarItem, setStatusbarItem } from "../statusbar/statusbar";
import * as controller from "./controller";

const MODE = "status.vim.mode";
const KEYS = "status.vim.keys";

function show(): void {
  void controller.statusTick.value;
  void activeEditorTick.value;
  // A peek view has an editor of its own.
  const shown = controller.focusedController() ?? controller.controllerOf(editors.activeCodeEditor());
  const mode = shown?.mode;
  if (!shown || !mode) {
    removeStatusbarItem(MODE);
    removeStatusbarItem(KEYS);
    return;
  }
  const { isRecording, latestRegister } = Vim.getVimGlobalState_().macroModeState;
  const name = mode === "operator" ? "OPERATOR PENDING" : mode.toUpperCase();
  setStatusbarItem({
    id: MODE,
    text: isRecording ? `${name} · recording @${latestRegister}` : name,
    tooltip: "Vim Mode",
    alignment: "left",
    priority: -100,
  });
  const keys = shown.pendingKeys;
  if (keys) setStatusbarItem({ id: KEYS, text: keys, tooltip: "Keys of the Vim command so far", alignment: "left", priority: -101 });
  else removeStatusbarItem(KEYS);
}

let stop: (() => void) | undefined;

export function enableVim(): void {
  controller.enableVim();
  stop ??= effect(show);
}

export function disableVim(): void {
  stop?.();
  stop = undefined;
  removeStatusbarItem(MODE);
  removeStatusbarItem(KEYS);
  controller.disableVim();
}
