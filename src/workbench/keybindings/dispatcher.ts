// The one keyboard entry point outside editors. Editors dispatch their own
// keys through the same keybinding service (Monaco listens on each editor),
// so this listener leaves events inside an editor alone.

import { StandardKeyboardEvent } from "monaco-editor/base/browser/keyboardEvent";
import { keybindingService } from "../services";

/** Elements that pass keys to something else first (a terminal, say) mark themselves with this. */
export const OWN_KEYS_ATTRIBUTE = "data-own-keys";

/** Sees a key before the keybindings do, except in an editor's text; true if it took the key. */
export type KeyInterceptor = (e: KeyboardEvent, target: Element | null) => boolean;

const interceptors: KeyInterceptor[] = [];

/** For keys that mean something else in a mode, such as Vim's in lists. */
export function interceptKeys(interceptor: KeyInterceptor): void {
  interceptors.push(interceptor);
}

export function startKeyboardDispatcher(): void {
  window.addEventListener(
    "keydown",
    (e) => {
      const target = e.target instanceof Element ? e.target : null;
      const inEditor = !!target?.closest(".monaco-editor, .monaco-diff-editor");
      // A list in a peek view is inside an editor, too.
      if (inEditor && !target?.closest(".monaco-list")) return;
      // The second key of a chord belongs to the chord, whatever it is.
      if (!keybindingService().inChordMode && interceptors.some((intercept) => intercept(e, target))) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (inEditor || target?.closest(`[${OWN_KEYS_ATTRIBUTE}]`)) return;
      if (keybindingService().dispatchEvent(new StandardKeyboardEvent(e), target)) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
}
