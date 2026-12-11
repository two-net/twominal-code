// Status bar entries. Text may contain codicons written `$(name)`, as in VS Code.

import { signal } from "@preact/signals";
import { toDisposable, type Disposable } from "../../base/event";

export interface StatusbarItem {
  id: string;
  text: string;
  tooltip?: string;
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
  statusbarItems.value = [...statusbarItems.value.filter((i) => i.id !== item.id), item];
  return toDisposable(() => removeStatusbarItem(item.id));
}

export function removeStatusbarItem(id: string): void {
  if (statusbarItems.value.some((i) => i.id === id)) {
    statusbarItems.value = statusbarItems.value.filter((i) => i.id !== id);
  }
}
