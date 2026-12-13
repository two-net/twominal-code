// Status bar entries. Text may contain codicons written `$(name)`, as in VS Code.

import { signal } from "@preact/signals";
import { toDisposable, type Disposable } from "../../base/event";
import type { monaco } from "../../editor-core/monaco";

export interface StatusbarItem {
  id: string;
  text: string;
  tooltip?: string | monaco.IMarkdownString;
  /** What it is called in lists, if not by its text. */
  name?: string;
  /** For screen readers, in place of the text. */
  label?: string;
  /** Of the text: as in CSS, or the id of a colour of the theme. */
  color?: string | { id: string };
  /** A command id, run on click. */
  command?: string;
  args?: unknown[];
  alignment: "left" | "right";
  /** Higher priority sits further left on either side. */
  priority: number;
  /** Shown with a highlight, e.g. while a debug session runs. */
  kind?: "standard" | "warning" | "error" | "prominent";
}

export const statusbarItems = signal<StatusbarItem[]>([]);

/** Adds or replaces an entry. Dispose to remove it. */
export function setStatusbarItem(item: StatusbarItem): Disposable {
  // peek(): callers update items from effects, which must not depend on the list.
  statusbarItems.value = [...statusbarItems.peek().filter((i) => i.id !== item.id), item];
  return toDisposable(() => removeStatusbarItem(item.id));
}

export function removeStatusbarItem(id: string): void {
  const items = statusbarItems.peek();
  if (items.some((i) => i.id === id)) {
    statusbarItems.value = items.filter((i) => i.id !== id);
  }
}
