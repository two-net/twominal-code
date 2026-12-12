// The side bar's view containers (Explorer, Search, ...) and the panel's
// views (Problems, Output, Terminal, ...). Features register theirs; the
// layout shows whichever is active.

import { signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { registerCommand } from "../commands";
import { layout } from "../layout/layout";
import { createContextKey } from "../context";

export interface ViewContainer {
  id: string;
  title: string;
  /** Codicon name, e.g. "files". */
  icon: string;
  order: number;
  render: () => ComponentChildren;
  /** Actions in the side bar title, right-aligned. */
  actions?: () => ComponentChildren;
  /** A count on the activity bar icon; 0 shows none. Read inside render, so signals work. */
  badge?: () => number;
  /** What the count says in words; pending changes if left out. */
  badgeLabel?: (count: number) => string;
}

export interface PanelView {
  id: string;
  title: string;
  order: number;
  render: () => ComponentChildren;
  actions?: () => ComponentChildren;
  /** A count on the tab (Problems shows its problems). */
  badge?: () => number;
}

export const viewContainers = signal<ViewContainer[]>([]);
export const panelViews = signal<PanelView[]>([]);

const byOrder = <T extends { order: number }>(a: T, b: T) => a.order - b.order;

/**
 * Registers a side bar container and its "open" command (`container.id`,
 * e.g. `workbench.view.explorer`).
 */
export function registerViewContainer(container: ViewContainer): void {
  viewContainers.value = [...viewContainers.value.filter((c) => c.id !== container.id), container].sort(byOrder);
  // VS Code's keybindings for opening a container test this key.
  createContextKey(`viewContainer.${container.id}.enabled`, true);
  registerCommand({
    id: container.id,
    title: `Show ${container.title}`,
    category: "View",
    run: () => openViewContainer(container.id, true),
  });
}

/** Registers a panel view. `toggleCommand` opens it, or closes the panel when it is showing. */
export function registerPanelView(view: PanelView, toggleCommand?: { id: string; title: string; category?: string }): void {
  panelViews.value = [...panelViews.value.filter((v) => v.id !== view.id), view].sort(byOrder);
  // VS Code's keybindings for toggling a panel view test this key.
  createContextKey(`${view.id}.active`, true);
  if (toggleCommand) {
    registerCommand({
      id: toggleCommand.id,
      title: toggleCommand.title,
      category: toggleCommand.category ?? "View",
      run: () => togglePanelView(view.id),
    });
  }
}

export function openViewContainer(id: string, focus: boolean): void {
  layout.activeViewContainer.value = id;
  layout.sideBarVisible.value = true;
  if (focus) focusPart("sidebar");
}

export function openPanel(id?: string, focus = true): void {
  const view = id ?? layout.activePanel.value ?? panelViews.value[0]?.id;
  if (!view) return;
  layout.activePanel.value = view;
  layout.panelVisible.value = true;
  if (focus) focusPart("panel");
}

export function togglePanelView(id: string): void {
  if (layout.panelVisible.value && layout.activePanel.value === id) {
    layout.panelVisible.value = false;
  } else {
    openPanel(id, true);
  }
}

/** Moves focus into a part once it has rendered. */
export function focusPart(part: "sidebar" | "panel" | "editor"): void {
  requestAnimationFrame(() => {
    const root = document.querySelector<HTMLElement>(`[data-part="${part}"]`);
    if (!root) return;
    const preferred = root.querySelector<HTMLElement>("[data-autofocus]");
    const focusable =
      preferred ??
      root.querySelector<HTMLElement>(
        "input, textarea, button, [tabindex]:not([tabindex='-1']), .monaco-editor textarea",
      );
    (focusable ?? root).focus();
  });
}
