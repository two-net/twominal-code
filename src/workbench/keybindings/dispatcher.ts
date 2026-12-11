// The one keyboard entry point outside editors. Editors dispatch their own
// keys through the same keybinding service (Monaco listens on each editor),
// so this listener leaves events inside an editor alone.

import { StandardKeyboardEvent } from "monaco-editor/base/browser/keyboardEvent";
import { keybindingService } from "../services";

/** Elements that pass keys to something else first (a terminal, say) mark themselves with this. */
export const OWN_KEYS_ATTRIBUTE = "data-own-keys";

export function startKeyboardDispatcher(): void {
  window.addEventListener(
    "keydown",
    (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest(".monaco-editor, .monaco-diff-editor")) return;
      if (target?.closest(`[${OWN_KEYS_ATTRIBUTE}]`)) return;
      if (keybindingService().dispatchEvent(new StandardKeyboardEvent(e), target)) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
}
