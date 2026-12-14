// Alt with a letter opens a menu on Windows, and Alt alone goes to the menu
// bar. WebView2 does not give the window the keys that its page leaves, as the
// web views of the other systems do. So the page asks for the menu itself.

import { isWindows } from "../../base/os";
import { menuOpen } from "../../platform/ipc";
import { mainLog } from "../output/output";

const open = (letter: string | null) => void menuOpen(letter).catch((error) => mainLog.warn(`Cannot open the menu: ${error?.message ?? error}`));

/** The letter on a key, also on a keyboard with other letters. */
const letterOf = ({ key, code }: KeyboardEvent) => (/^[a-z0-9]$/i.test(key) ? key : /^Key([A-Z])$/.exec(code)?.[1])?.toLowerCase();

export function startMenuKeys(): void {
  if (!isWindows()) return;
  /** Alt is held, and nothing else was used since. */
  let alone = false;
  const other = () => (alone = false);
  window.addEventListener("keydown", ({ key, ctrlKey, shiftKey, metaKey, repeat }) => (alone = key === "Alt" && !ctrlKey && !shiftKey && !metaKey && (alone || !repeat)), true);
  for (const type of ["pointerdown", "wheel", "blur"]) window.addEventListener(type, other, { capture: true, passive: true });
  window.addEventListener(
    "keyup",
    (e) => {
      if (e.key === "Alt" && alone) open(null);
      other();
    },
    true,
  );
  // Last of all: a terminal, an editor or a command may have wanted it. Alt Gr is Alt with Ctrl.
  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || !e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
    const letter = letterOf(e);
    if (!letter) return;
    e.preventDefault();
    open(letter);
  });
}
