// The side bars' view containers (Explorer, Search, ...) and the panel's
// views (Problems, Output, Terminal, ...). Features register theirs; the
// layout shows whichever is active.

import { computed, effect, signal, untracked, type ReadonlySignal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { DisposableStore, toDisposable, type Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import { registerCommand } from "../commands";
import { layout } from "../layout/layout";
import { createContextKey } from "../context";

export type ViewLocation = "sideBar" | "secondarySideBar" | "panel";

export interface ViewContainer {
  id: string;
  title: string;
  /** After the title, when what is in it has a name of its own. */
  subtitle?: () => string | undefined;
  /** Codicon name, e.g. "files", or a picture of which the shape counts. */
  icon: string | { image: string };
  order: number;
  /** While false, it is nowhere. */
  available?: () => boolean;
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
  /** While false, it has no tab. */
  available?: () => boolean;
}

const registeredContainers = signal<readonly ViewContainer[]>([]);
export const viewContainers = computed(() => registeredContainers.value.filter((container) => container.available?.() ?? true));
/** Whether there is a container with this id, also one that has nothing to show yet. */
export const isViewContainer = (id: string): boolean => registeredContainers.peek().some((container) => container.id === id);
const registeredPanelViews = signal<PanelView[]>([]);

const byOrder = <T extends { order: number }>(a: T, b: T) => a.order - b.order;

const locationOf = (container: ViewContainer): ViewLocation => container.location?.value ?? "sideBar";
export const containersIn = (location: ViewLocation): ViewContainer[] => viewContainers.value.filter((container) => locationOf(container) === location);

/** The panel's own views, then the containers that are in the panel. */
export const panelViews = computed<PanelView[]>(() => [...registeredPanelViews.value.filter((view) => view.available?.() ?? true), ...containersIn("panel")]);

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
export function registerViewContainer(container: ViewContainer): Disposable {
  const store = new DisposableStore();
  registeredContainers.value = [...registeredContainers.peek().filter((c) => c.id !== container.id), container].sort(byOrder);
  store.add(toDisposable(() => (registeredContainers.value = registeredContainers.peek().filter((c) => c !== container))));
  // VS Code's keybindings for opening a container test this key.
  const enabled = createContextKey(`viewContainer.${container.id}.enabled`, true);
  store.add(toDisposable(() => enabled.reset()));
  const command = registerCommand({
    id: container.id,
    title: t("Show {0}", container.title),
    category: t("View"),
    run: () => openViewContainer(container.id, true),
  });
  store.add(command);
  const { location } = container;
  if (!location) return store;
  let before = location.peek();
  const stop = effect(() => {
    const now = location.value;
    if (now === before) return;
    const visible = untracked(() => visibleAt(container.id, before));
    if (before === "panel" && layout.activePanel.peek() === container.id) layout.activePanel.value = undefined;
    before = now;
    if (visible) untracked(() => openViewContainer(container.id, false));
  });
  store.add(toDisposable(stop));
  return store;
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
      category: toggleCommand.category ?? t("View"),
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

/** The parts of the window, in the order that the focus goes through them. */
const PARTS = ["editor", "panel", "auxiliarybar", "statusbar", "titlebar", "activitybar", "sidebar"] as const;
export type Part = (typeof PARTS)[number];

const FOCUSABLE = "input, textarea, button, [tabindex]:not([tabindex='-1'])";

/**
 * Puts the focus in `root`: where its view says, else in the content, else on
 * the first thing that takes it. What is disabled or hidden does not, such as
 * a button in the title that has nothing to do yet.
 */
export function focusIn(root: ParentNode): boolean {
  const take = (element: HTMLElement) => {
    if (element.matches(":disabled")) return false;
    element.focus();
    return document.activeElement === element;
  };
  return ["[data-autofocus]", `:is(.sidebar-content, .panel-content, .pane-body) :is(${FOCUSABLE})`, FOCUSABLE].some((which) => [...root.querySelectorAll<HTMLElement>(which)].some(take));
}

/** Moves focus into a part once it has rendered. */
export function focusPart(part: Part): void {
  requestAnimationFrame(() => {
    const root = document.querySelector<HTMLElement>(`[data-part="${part}"]`);
    if (!root) return;
    if (!focusIn(root)) root.focus();
  });
}

/** The next part, or the one before, that is on the screen. */
export function neighbourPart(step: 1 | -1): Part {
  const now = PARTS.indexOf(document.activeElement?.closest("[data-part]")?.getAttribute("data-part") as Part);
  if (now < 0) return "editor";
  for (let i = 1; i < PARTS.length; i++) {
    const part = PARTS[(now + i * step + i * PARTS.length) % PARTS.length]!;
    if (document.querySelector(`[data-part="${part}"]`)) return part;
  }
  return PARTS[now]!;
}
