// The views of extensions inside view containers (SRS EXT-5, EXT-6): a
// container shows several under one another, also beside what the app itself
// has in the Explorer, Source Control and Run and Debug.

import { batch, computed, signal, type ReadonlySignal, type Signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { DisposableStore, Emitter, toDisposable, type Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import { registerCommand } from "../commands";
import { createContextKey } from "../context";
import { holds, menusVersion, watchContextKeys } from "../menus";
import { focusIn, focusPart, openViewContainer, viewContainers, viewContainerVisible } from "./views";

/** What a view shows. It comes from the extension's program. */
export interface PaneContent {
  render: () => ComponentChildren;
  /** Buttons of its own, after those of the menu "view/title". */
  actions?: () => ComponentChildren;
  /** Instead of the name in the manifest. */
  title?: ReadonlySignal<string | undefined>;
  /** Beside the title. */
  description?: ReadonlySignal<string | undefined>;
  /** A line above the content. */
  message?: ReadonlySignal<string | undefined>;
  badge?: ReadonlySignal<{ value: number; tooltip: string } | undefined>;
  /** It has nothing to show, so the view shows its welcome text. */
  isEmpty?: ReadonlySignal<boolean>;
  /** It is being filled. */
  busy?: ReadonlySignal<boolean>;
  focus?: () => void;
}

export interface Pane {
  id: string;
  container: string;
  name: string;
  when?: string;
  /** How it starts. */
  visibility?: "visible" | "collapsed" | "hidden";
  /** Its part of the height, next to the others. */
  size?: number;
}

/** What the user did with a view. */
export interface PaneState {
  collapsed?: boolean;
  hidden?: boolean;
  size?: number;
}

const panes = signal<readonly Pane[]>([]);
/** Kept with the workspace. */
export const paneStates = signal<Readonly<Record<string, PaneState>>>({});

export function setPaneState(id: string, change: PaneState): void {
  const states = paneStates.peek();
  paneStates.value = { ...states, [id]: { ...states[id], ...change } };
}

const opened = new Emitter<string>();
/** A view came on the screen: its extension starts with that. */
export const onDidShowPane = opened.event;
const drawn = signal<ReadonlySet<string>>(new Set());
/** The view that was asked for last, until it is drawn. */
const coming = signal<string | undefined>(undefined);
/**
 * The views that are on the screen, or are with the next frame: an extension
 * that asks for its view goes to something in it only if it can be seen, and
 * may be faster than the frame.
 */
export const shownPanes = computed<ReadonlySet<string>>(() => {
  const pane = coming.value === undefined ? undefined : paneOf(coming.value);
  const soon = pane && !isCollapsed(pane) && viewContainerVisible(pane.container) && panesIn(pane.container).includes(pane);
  return soon ? new Set(drawn.value).add(pane.id) : drawn.value;
});
/** For a view that is drawn. Gives what to do when it is not any more. */
export function paneShown(id: string): () => void {
  batch(() => {
    drawn.value = new Set(drawn.peek()).add(id);
    if (coming.peek() === id) coming.value = undefined;
  });
  opened.fire(id);
  return () => (drawn.value = new Set([...drawn.peek()].filter((other) => other !== id)));
}

const contents = signal<ReadonlyMap<string, PaneContent>>(new Map());
export const contentOf = (id: string): PaneContent | undefined => contents.value.get(id);
/** Fills a view, also one that is not there yet. */
export function setPaneContent(id: string, content: PaneContent): Disposable {
  contents.value = new Map(contents.peek()).set(id, content);
  return toDisposable(() => {
    if (contents.peek().get(id) === content) contents.value = new Map([...contents.peek()].filter(([other]) => other !== id));
  });
}

/** How many things are going on, by the view that shows it. */
const work = signal<ReadonlyMap<string, number>>(new Map());
export const isBusy = (id: string): boolean => !!work.value.get(id) || !!contentOf(id)?.busy?.value;
/** Shows in a view, or in a container, that something is going on. */
export function paneBusy(id: string): Disposable {
  const add = (change: number) => (work.value = new Map(work.peek()).set(id, (work.peek().get(id) ?? 0) + change));
  add(1);
  let done = false;
  return toDisposable(() => {
    if (!done) add(-1);
    done = true;
  });
}

export const paneOf = (id: string): Pane | undefined => panes.value.find((pane) => pane.id === id);
/** Those a container can show now. The user may have hidden some. */
export const possiblePanes = (container: string): Pane[] => {
  void menusVersion.value;
  return panes.value.filter((pane) => pane.container === container && holds(pane.when));
};
export const isHidden = (pane: Pane): boolean => paneStates.value[pane.id]?.hidden ?? pane.visibility === "hidden";
export const isCollapsed = (pane: Pane): boolean => paneStates.value[pane.id]?.collapsed ?? pane.visibility === "collapsed";
export const panesIn = (container: string): Pane[] => possiblePanes(container).filter((pane) => !isHidden(pane));

export const paneTitle = (pane: Pane): string => contentOf(pane.id)?.title?.value ?? pane.name;

/** The sum of what the views of a container count. */
export function paneBadge(container: string): { value: number; tooltip: string } | undefined {
  const badges = panesIn(container).flatMap((pane) => contentOf(pane.id)?.badge?.value ?? []);
  return badges.length ? { value: badges.reduce((sum, badge) => sum + badge.value, 0), tooltip: badges.map((badge) => badge.tooltip).filter(Boolean).join("\n") } : undefined;
}

/** Shows a view and puts the focus in it. */
export function revealPane(id: string, focus = true): void {
  const pane = paneOf(id);
  if (!pane) return;
  batch(() => {
    setPaneState(id, { hidden: false, collapsed: false });
    openViewContainer(pane.container, false);
    if (!drawn.peek().has(id)) coming.value = id;
  });
  if (!focus) return;
  requestAnimationFrame(() => {
    const inside = () => document.querySelector(`[data-pane="${CSS.escape(id)}"]`)?.contains(document.activeElement);
    contents.peek().get(id)?.focus?.();
    // What a view says may still be about how it was drawn before.
    if (!inside()) focusPane(id);
  });
}

function focusPane(id: string): void {
  const element = document.querySelector<HTMLElement>(`[data-pane="${CSS.escape(id)}"]`);
  if (!element || !focusIn(element)) focusPart("sidebar");
}

/** One of the app's own among the views of a container. */
export interface AppPane {
  id: string;
  container: string;
  name: string;
  expanded: Signal<boolean>;
}

const appPanes: AppPane[] = [];
/** The views of a container that can be gone to, the app's own first. */
export const namedPanes = (container: string): { id: string; name: string; open: () => void }[] => [
  ...appPanes.filter((pane) => pane.container === container).map((pane) => ({ id: pane.id, name: pane.name, open: () => openAppPane(pane) })),
  ...panesIn(container).map((pane) => ({ id: pane.id, name: paneTitle(pane), open: () => revealPane(pane.id) })),
];

function openAppPane({ id, container, expanded }: AppPane): void {
  batch(() => {
    expanded.value = true;
    openViewContainer(container, false);
  });
  requestAnimationFrame(() => focusPane(id));
}

/** Gives an own view of the app its command. The container draws it. */
export function registerAppPane(pane: AppPane): void {
  appPanes.push(pane);
  const category = viewContainers.peek().find((container) => container.id === pane.container)?.title;
  registerCommand({ id: `${pane.id}.focus`, title: t("Focus on {0} View", pane.name), category, run: () => openAppPane(pane) });
}

export function registerPane(pane: Pane): Disposable {
  const store = new DisposableStore();
  panes.value = [...panes.peek().filter((other) => other.id !== pane.id), pane];
  store.add(toDisposable(() => (panes.value = panes.peek().filter((other) => other !== pane))));
  watchContextKeys(pane.when);
  const category = viewContainers.peek().find((container) => container.id === pane.container)?.title;
  const visible = createContextKey(`view.${pane.id}.visible`, false);
  const shown = computed(() => panesIn(pane.container).includes(pane));
  store.add(toDisposable(shown.subscribe((now) => visible.set(now))));
  store.add(registerCommand({ id: `${pane.id}.focus`, title: t("Focus on {0} View", pane.name), category, precondition: pane.when, run: (options?: { preserveFocus?: boolean }) => revealPane(pane.id, options?.preserveFocus !== true) }));
  store.add(registerCommand({ id: `${pane.id}.open`, title: t("Open {0} View", pane.name), f1: false, run: (options?: { preserveFocus?: boolean }) => revealPane(pane.id, options?.preserveFocus !== true) }));
  store.add(registerCommand({ id: `${pane.id}.removeView`, title: t("Hide {0}", pane.name), f1: false, run: () => setPaneState(pane.id, { hidden: true }) }));
  store.add(registerCommand({ id: `${pane.id}.toggleVisibility`, title: t("Show or Hide {0} View", pane.name), category, precondition: pane.when, run: () => setPaneState(pane.id, { hidden: !isHidden(pane) }) }));
  return store;
}

// ---- Welcome texts ----

export interface Welcome {
  /** The view it is for. */
  view: string;
  contents: string;
  when?: string;
  /** Its buttons work only while this holds. */
  enablement?: string;
  group?: string;
}

const welcomes = signal<readonly Welcome[]>([]);

export function registerWelcome(welcome: Welcome): Disposable {
  welcomes.value = [...welcomes.peek(), welcome];
  watchContextKeys(welcome.when);
  watchContextKeys(welcome.enablement);
  return toDisposable(() => (welcomes.value = welcomes.peek().filter((one) => one !== welcome)));
}

export function welcomesFor(view: string): Welcome[] {
  void menusVersion.value;
  return welcomes.value.filter((one) => one.view === view && holds(one.when)).sort((a, b) => ((a.group ?? "") < (b.group ?? "") ? -1 : 1));
}

export type WelcomePart = string | { label: string; target: string };
export type WelcomeLine = { button: { label: string; target: string } } | { text: WelcomePart[] };

/** Reads a welcome text: a link alone on its line is a button. */
export function parseWelcome(contents: string): WelcomeLine[] {
  const LINK = /\[((?:\\.|[^\]\\])+)\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g;
  return contents.split(/\r?\n/).flatMap((line): WelcomeLine[] => {
    const text = line.trim();
    if (!text) return [];
    const parts: WelcomePart[] = [];
    let last = 0;
    for (const found of text.matchAll(LINK)) {
      if (found.index > last) parts.push(text.slice(last, found.index));
      parts.push({ label: found[1]!, target: found[2]! });
      last = found.index + found[0].length;
    }
    if (last < text.length) parts.push(text.slice(last));
    const only = parts.length === 1 ? parts[0] : undefined;
    return [typeof only === "object" ? { button: only } : { text: parts }];
  });
}

/** What a `command:` link runs: `command:id?["argument"]`. */
export function commandOfLink(target: string): { id: string; args: unknown[] } | undefined {
  const found = /^command:([^?]+)(?:\?(.*))?$/s.exec(target);
  if (!found) return undefined;
  let args: unknown[] = [];
  if (found[2]) {
    try {
      const read: unknown = JSON.parse(decodeURIComponent(found[2]));
      args = Array.isArray(read) ? read : [read];
    } catch {
      // It runs without.
    }
  }
  return { id: decodeURIComponent(found[1]!), args };
}
