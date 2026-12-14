// WebKit animates the caret of the text box that has the focus. Monaco and
// the terminal draw carets of their own, and take keys in a box that is out of
// sight, where WebKit's goes on unseen: that alone costs some 3% of a
// processor, for as long as the window is open (SRS PERF-4, ANI-8). No style
// turns it off. But only a caret is animated, and not a selection. So while
// nobody uses the window, such a box has one invisible character, which is
// selected. What it had is put back before anything else hears of the input
// that ends the rest, also if that comes from an input method, the emoji
// picker or dictation.

import { effect } from "@preact/signals";
import { isResting } from "../../base/motion";
import { screenReaderMayRead } from "../accessibility/screenReader";

/** The boxes that Monaco and xterm take keys in. */
const BOXES = "textarea.inputarea, textarea.xterm-helper-textarea";
const FILLER = "\u200b";
/** How long after the editor wrote something in the box by itself it rests again. */
const AGAIN_MS = 1000;

interface Kept {
  box: HTMLTextAreaElement;
  value: string;
  start: number;
  end: number;
  direction: HTMLTextAreaElement["selectionDirection"];
}

export function startHiddenCaret(): () => void {
  let kept: Kept | undefined;
  /** Text of an input method that is not finished would be lost. */
  let composing = false;
  const compose = (event: Event) => void (composing = event.type === "compositionstart");
  for (const type of ["compositionstart", "compositionend"]) window.addEventListener(type, compose, true);
  let again: ReturnType<typeof setTimeout> | undefined;
  const rests = () => !!kept && kept.box.value === FILLER && kept.box === document.activeElement;

  const rest = async () => {
    // A screen reader would read it, and hear of the selection.
    if (await screenReaderMayRead()) return;
    const box = document.activeElement;
    if (!isResting.peek() || rests() || composing || !(box instanceof HTMLTextAreaElement) || !box.matches(BOXES)) return;
    const { value, selectionStart: start, selectionEnd: end, selectionDirection: direction } = box;
    if (start !== end) return;
    kept = { box, value, start, end, direction };
    box.value = FILLER;
    box.setSelectionRange(0, 1);
  };
  const wake = () => {
    if (!kept) return;
    const { box, value, start, end, direction } = kept;
    kept = undefined;
    // Else somebody has written something in it meanwhile, and that counts.
    if (box.value !== FILLER) return;
    box.value = value;
    box.setSelectionRange(start, end, direction);
  };
  // The editor also writes in it without any input, as when the text changes.
  const written = () => {
    clearTimeout(again);
    if (isResting.peek() && !rests()) again = setTimeout(() => void rest(), AGAIN_MS);
  };
  document.addEventListener("selectionchange", written);
  const stop = effect(() => (isResting.value ? void rest() : wake()));
  return () => {
    stop();
    clearTimeout(again);
    document.removeEventListener("selectionchange", written);
    wake();
    for (const type of ["compositionstart", "compositionend"]) window.removeEventListener(type, compose, true);
  };
}
