// Which part of the window, and which view in it, has the keyboard focus, for
// `when` clauses (SRS EXT-5). A page of an extension is over the window and
// not in it, so it says for itself where it is: see webviews/webview.ts.

import { createContextKey } from "../context";

const PARTS = { sideBarFocus: "sidebar", auxiliaryBarFocus: "auxiliarybar", panelFocus: "panel" } as const;

export function startFocusKeys(): void {
  const view = createContextKey<string>("focusedView", "");
  const parts = Object.entries(PARTS).map(([key, part]) => ({ key: createContextKey(key, false), part }));
  const update = (at: Element | null) => {
    view.set(at?.closest("[data-pane]")?.getAttribute("data-pane") ?? "");
    const inside = at?.closest("[data-part]")?.getAttribute("data-part");
    for (const { key, part } of parts) key.set(inside === part);
  };
  window.addEventListener("focusin", (e) => update(e.target instanceof Element ? e.target : null), true);
  // Nothing has it, unless something gets it in a moment.
  window.addEventListener("focusout", () => setTimeout(() => document.activeElement === document.body && update(null)), true);
}
