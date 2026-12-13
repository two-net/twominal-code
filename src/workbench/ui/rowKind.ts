// What the rows of a view are about, so that commands can act on the row with
// the focus: from a key, the palette, or the row's own menu, which names the
// same command.

import type { IContextKey } from "monaco-editor/platform/contextkey/common/contextkey";
import { createContextKey } from "../context";
import { focusedRow } from "./rowKeys";

export interface RowKind<T> {
  /** For the `ref` of a row. */
  row(item: T): (element: Element | null) => void;
  /** What the row with the focus is about, or the row around a button with the focus. */
  focused(): T | undefined;
  /** For the `run` of a command: with the item that it is given, by the row's menu, or else with the focused one. */
  on<R>(run: (item: T) => R): (item?: T) => R | undefined;
}

const keys: { update(): void }[] = [];

/** `key`: the context key that says that such a row has the focus. */
export function rowKind<T>(key: string): RowKind<T> {
  const rows = new WeakMap<Element, T>();
  const focused = () => {
    for (let at: Element | null | undefined = focusedRow(); at; at = at.parentElement) if (rows.has(at)) return rows.get(at);
    return undefined;
  };
  let context: IContextKey<boolean> | undefined;
  keys.push({ update: () => (context ??= createContextKey(key, false)).set(focused() !== undefined) });
  return {
    row: (item) => (element) => void (element && rows.set(element, item)),
    focused,
    on:
      (run) =>
      (item = focused()) =>
        item === undefined ? undefined : run(item),
  };
}

export function startRowKinds(): void {
  const update = () => keys.forEach((key) => key.update());
  // A list that keeps the focus itself says which row is the active one only when it is drawn again.
  const later = () => requestAnimationFrame(update);
  for (const type of ["focusin", "keydown", "click"]) window.addEventListener(type, later, true);
  window.addEventListener("focusin", update, true);
  window.addEventListener("focusout", () => queueMicrotask(update), true);
}
