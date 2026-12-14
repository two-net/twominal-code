// The focus is never lost (SRS ACC-1). What has it can go: a button that did
// its work, a box that closes, a card that was answered. The browser then
// gives the focus to nothing, and keys lead nowhere. So it goes to what is
// left nearby. Views need not do anything for this, but those that know a
// better place say so, as `startRowFocus` does for rows.

import { executeCommand } from "../commands";
import { focusIn } from "../views/views";

/** How long those who know a better place have, in ms. */
const PATIENCE = 50;

export function startKeepFocus(): void {
  let had: HTMLElement | undefined;
  /** What it was in, from the inside out. It is in nothing once it is gone. */
  let around: HTMLElement[] = [];
  const isLost = (element: HTMLElement) => {
    const now = document.activeElement;
    // While one types, this is all.
    if (now === element) return element.matches(":disabled");
    if (now && now !== document.body) return false;
    return !element.isConnected || element.matches(":disabled") || element.checkVisibility?.() === false;
  };
  const check = () => {
    if (!had || !isLost(had)) return;
    had = undefined;
    for (const place of around) {
      // The editor knows what in it has the focus. What holds several parts is no place nearby.
      if (place.matches(".editor-group-body") || place.querySelector("[data-part]")) break;
      if (place.isConnected && place.checkVisibility?.() !== false && (takes(place) || focusIn(place))) return;
    }
    void executeCommand("workbench.action.focusActiveEditorGroup");
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = () => {
    timer ??= setTimeout(() => {
      timer = undefined;
      check();
    }, PATIENCE);
  };
  window.addEventListener(
    "focusin",
    ({ target }) => {
      if (!(target instanceof HTMLElement)) return;
      had = target;
      around = [];
      for (let at = target.parentElement; at && at !== document.body; at = at.parentElement) around.push(at);
    },
    true,
  );
  // Nearly always it is the user who makes something go. What goes later by itself counts with the next key.
  window.addEventListener("keydown", () => (check(), later()), true);
  window.addEventListener("click", later, true);
}

/** Gives the focus to an element that the user could also give it to. */
function takes(element: HTMLElement): boolean {
  if (element.tabIndex < 0 || element.matches(":disabled")) return false;
  element.focus();
  return document.activeElement === element;
}
