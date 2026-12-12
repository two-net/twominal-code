// The side bars' view containers (Explorer, Search, ...) and the panel's
// views (Problems, Output, Terminal, ...). Features register theirs; the
// layout shows whichever is active.

import { computed, effect, signal, untracked, type ReadonlySignal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { registerCommand } from "../commands";
import { layout } from "../layout/layout";
import { createContextKey } from "../context";

export type ViewLocation = "sideBar" | "secondarySideBar" | "panel";

export interface ViewContainer {
  id: string;
  title: string;
  /** Codicon name, e.g. "files". */
  icon: string;
  order: number;
  /** Where it is; the primary side bar if left out. When it changes, a visible container moves. */
  location?: ReadonlySignal<ViewLocation>;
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
const registeredPanelViews = signal<PanelView[]>([]);

const byOrder = <T extends { order: number }>(a: T, b: T) => a.order - b.order;

const locationOf = (container: ViewContainer): ViewLocation => container.location?.value ?? "sideBar";
export const containersIn = (location: ViewLocation): ViewContainer[] => viewContainers.value.filter((container) => locationOf(container) === location);

/** The panel's own views, then the containers that are in the panel. */
export const panelViews = computed<PanelView[]>(() => [...registeredPanelViews.value, ...containersIn("panel")]);

const visibleAt = (id: string, location: ViewLocation): boolean =>
  location === "sideBar"
    ? layout.sideBarVisible.value && layout.activeViewContainer.value === id
    : location === "secondarySideBar"
      ? layout.auxiliaryBarVisible.value && layout.activeAuxiliary.value === id
      : layout.panelVisible.value && layout.activePanel.value === id;

/** Whether the user can see a container, wherever it is. */
export function viewContainerVisible(id: string): boolean {
  const container = viewContainers.value.find((c) => c.id === id);
  return container !== undefined && visibleAt(id, locationOf(container));
}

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
  const { location } = container;
  if (!location) return;
  let before = location.peek();
  effect(() => {
    const now = location.value;
    if (now === before) return;
    const visible = untracked(() => visibleAt(container.id, before));
    if (before === "panel" && layout.activePanel.peek() === container.id) layout.activePanel.value = undefined;
    before = now;
    if (visible) untracked(() => openViewContainer(container.id, false));
  });
}

/** Registers a panel view. `toggleCommand` opens it, or closes the panel when it is showing. */
export function registerPanelView(view: PanelView, toggleCommand?: { id: string; title: string; category?: string }): void {
  registeredPanelViews.value = [...registeredPanelViews.value.filter((v) => v.id !== view.id), view].sort(byOrder);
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
  const container = viewContainers.peek().find((c) => c.id === id);
  const location = container?.location?.peek() ?? "sideBar";
  if (location === "panel") return openPanel(id, focus);
  if (location === "secondarySideBar") {
    layout.activeAuxiliary.value = id;
    layout.auxiliaryBarVisible.value = true;
    if (focus) focusPart("auxiliarybar");
    return;
  }
  layout.activeViewContainer.value = id;
  layout.sideBarVisible.value = true;
  if (focus) focusPart("sidebar");
}

/** Closes the part a container is in, if the container is what it shows. */
export function hideViewContainer(id: string): void {
  if (!viewContainerVisible(id)) return;
  const location = viewContainers.peek().find((c) => c.id === id)?.location?.peek() ?? "sideBar";
  (location === "panel" ? layout.panelVisible : location === "secondarySideBar" ? layout.auxiliaryBarVisible : layout.sideBarVisible).value = false;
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
export function focusPart(part: "sidebar" | "auxiliarybar" | "panel" | "editor"): void {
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
