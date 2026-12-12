// Animation for parts that come, go or change places (SRS ANI-1). Each hook
// works on what Preact has already drawn: the final layout is in place before
// the first frame of any of these.

import type { RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { animate, beyond, canAnimate, turnAround, uncover, type Side } from "../../base/motion";

type Key = string | number;

// ---- Coming and going ----

export interface Present<T> {
  key: Key;
  item: T;
  /** On its way out: gone as far as the workbench is concerned. */
  leaving: boolean;
  /** For the element that moves. */
  ref: (element: HTMLElement | null) => void;
}

interface Entry<T> extends Present<T> {
  element: HTMLElement | null;
  /** Came with this render. */
  entering: boolean;
  /** Pinned where it was, on its way out. */
  pinned: boolean;
  /** Its way in or out, until that is over. */
  animation?: Animation;
}

/** How something looks just before it comes and just after it goes. */
const SHOWN: Keyframe = { translate: "0 0", opacity: 1 };

/** `items` with those that just left still among them, where they were. */
function merge<T>(before: readonly Entry<T>[], items: readonly T[], keyOf: (item: T) => Key, first: boolean): Entry<T>[] {
  const known = new Map(before.map((entry) => [entry.key, entry]));
  const next = items.map((item) => {
    const key = keyOf(item);
    const entry = known.get(key);
    if (entry) {
      entry.item = item;
      entry.leaving = false;
      return entry;
    }
    const added: Entry<T> = { key, item, leaving: false, element: null, entering: !first, pinned: false, ref: (element) => void (added.element = element) };
    return added;
  });
  if (!canAnimate()) return next;
  let at = 0;
  for (const entry of before) {
    const index = next.indexOf(entry);
    if (index >= 0) {
      at = index + 1;
    } else {
      entry.leaving = true;
      next.splice(at++, 0, entry);
    }
  }
  return next;
}

/** Takes a leaving element out of the layout and out of reach, but leaves it where it is on screen. */
function pin(element: HTMLElement): void {
  // As when an element with the focus is removed.
  if (element.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  element.inert = true;
  const before = element.getBoundingClientRect();
  const { offsetLeft, offsetTop, offsetWidth, offsetHeight, style } = element;
  const place = (x: number, y: number) => {
    style.setProperty("--leaving-left", `${x}px`);
    style.setProperty("--leaving-top", `${y}px`);
  };
  place(offsetLeft, offsetTop);
  style.setProperty("--leaving-width", `${offsetWidth}px`);
  style.setProperty("--leaving-height", `${offsetHeight}px`);
  element.toggleAttribute("data-leaving", true);
  // What it is placed in may have moved or shrunk without it.
  const after = element.getBoundingClientRect();
  if (after.left !== before.left || after.top !== before.top) place(offsetLeft + before.left - after.left, offsetTop + before.top - after.top);
}

function unpin(element: HTMLElement): void {
  element.inert = false;
  element.removeAttribute("data-leaving");
}

/**
 * The items to draw: `items`, and for a moment those that have just gone.
 * `hidden` is how one looks before it comes and after it goes. One that comes
 * back on its way out turns around. What is there at the first render, or
 * while nothing may animate, is simply there.
 */
export function usePresence<T>(items: readonly T[], keyOf: (item: T) => Key, hidden: Keyframe): readonly Present<T>[] {
  const entries = useRef<Entry<T>[] | undefined>(undefined);
  const [, redraw] = useState(0);
  const current = (entries.current = merge(entries.current ?? [], items, keyOf, !entries.current));

  useLayoutEffect(() => {
    const drop = (entry: Entry<T>) => {
      entries.current = entries.current!.filter((e) => e !== entry);
      redraw((n) => n + 1);
    };
    const play = (entry: Entry<T>, fade: "in" | "out") => {
      const { element, animation } = entry;
      // Interrupted: it turns around where it is.
      if (animation) return turnAround(animation);
      const outside = { ...SHOWN, ...hidden };
      const started = element && animate(element, fade === "in" ? [outside, SHOWN] : [SHOWN, outside], { fade, hold: true });
      if (!started) {
        if (entry.leaving) drop(entry);
        return;
      }
      entry.animation = started;
      started.onfinish = () => {
        entry.animation = undefined;
        if (entry.leaving) drop(entry);
        // The last frame would go on being held, and with it a transform.
        else started.cancel();
      };
    };
    for (const entry of current) {
      if (entry.leaving !== entry.pinned) {
        entry.pinned = entry.leaving;
        if (entry.element) (entry.leaving ? pin : unpin)(entry.element);
        play(entry, entry.leaving ? "out" : "in");
      } else if (entry.entering) {
        play(entry, "in");
      }
      entry.entering = false;
    }
  });

  return current;
}

// ---- Changing places ----

interface Place {
  left: number;
  bottom: number;
}

const gliding = new WeakMap<Element, Animation>();

/** The children's places on screen, from the container's left and bottom edges: it may move or grow itself. */
function places(container: Element): Map<Element, Place> {
  const origin = container.getBoundingClientRect();
  const result = new Map<Element, Place>();
  for (const child of container.children) {
    if (child.hasAttribute("data-leaving")) continue;
    const rect = child.getBoundingClientRect();
    result.set(child, { left: rect.left - origin.left, bottom: origin.bottom - rect.bottom });
  }
  return result;
}

/** When `order` changes, the container's children slide from where they were to where they are. */
export function useGlide(container: RefObject<HTMLElement | null>, order: string): void {
  const last = useRef(order);
  const before = useRef<Map<Element, Place> | undefined>(undefined);
  if (last.current !== order) {
    last.current = order;
    // Still the old layout: Preact has not drawn this render.
    before.current = container.current && canAnimate() ? places(container.current) : undefined;
  }
  useLayoutEffect(() => {
    const from = before.current;
    before.current = undefined;
    if (!from || !container.current) return;
    for (const child of container.current.children) gliding.get(child)?.cancel();
    for (const [child, now] of places(container.current)) {
      const was = from.get(child);
      if (!was) continue;
      const [x, y] = [was.left - now.left, now.bottom - was.bottom];
      if (Math.abs(x) < 1 && Math.abs(y) < 1) continue;
      const animation = animate(child, [{ translate: `${x}px ${y}px` }, { translate: "0 0" }]);
      if (animation) gliding.set(child, animation);
    }
  });
}

/**
 * The line that marks the active tab slides there from the one before. It is
 * the tab's `::before`, as wide as the tab.
 */
export function useActiveLine(container: RefObject<HTMLElement | null>, active: Key | undefined): void {
  const last = useRef(active);
  const before = useRef<DOMRect | undefined>(undefined);
  const find = () => container.current?.querySelector(":scope > .active")?.getBoundingClientRect();
  if (last.current !== active) {
    last.current = active;
    before.current = canAnimate() ? find() : undefined;
  }
  useLayoutEffect(() => {
    const from = before.current;
    before.current = undefined;
    const tab = container.current?.querySelector(":scope > .active");
    const to = tab?.getBoundingClientRect();
    if (!from || !tab || !to || to.width === 0 || (from.left === to.left && from.width === to.width)) return;
    animate(tab, [{ translate: `${from.left - to.left}px 0`, scale: `${from.width / to.width} 1` }, { translate: "0 0", scale: "1 1" }], { pseudoElement: "::before" });
  });
}

// ---- Splitting ----

/** The side of `outer` that `inner` is at. */
export function sideOf(inner: DOMRect, outer: DOMRect): Side {
  const gaps: [Side, number][] = [
    ["right", inner.left - outer.left],
    ["left", outer.right - inner.right],
    ["bottom", inner.top - outer.top],
    ["top", outer.bottom - inner.bottom],
  ];
  return gaps.reduce((best, gap) => (gap[1] > best[1] ? gap : best))[0];
}

const covers = (rect: DOMRect, { left, top, width, height }: DOMRect) => {
  const [x, y] = [left + width / 2, top + height / 2];
  return rect.left <= x && x <= rect.right && rect.top <= y && y <= rect.bottom;
};

/**
 * Panes of a split, found by `attribute`, when `shape` changes: a new one
 * slides in from its outer side, and a cover draws back from where a closed
 * one was. Panes that stay do not move: a transform around an open editor
 * would displace its suggestions and hovers.
 */
export function useSplitMotion(container: RefObject<HTMLElement | null>, shape: string, attribute: string, background: string): void {
  const last = useRef(shape);
  const before = useRef<Map<string, DOMRect> | undefined>(undefined);
  const panes = () => new Map([...(container.current?.querySelectorAll<HTMLElement>(`[${attribute}]`) ?? [])].map((pane) => [pane.getAttribute(attribute)!, pane]));
  if (last.current !== shape) {
    last.current = shape;
    before.current = canAnimate() ? new Map([...panes()].map(([id, pane]) => [id, pane.getBoundingClientRect()])) : undefined;
  }
  useLayoutEffect(() => {
    const from = before.current;
    before.current = undefined;
    if (!from?.size) return;
    const now = panes();
    const to = new Map([...now].map(([id, pane]) => [id, pane.getBoundingClientRect()]));
    for (const [id, pane] of now) {
      if (from.has(id)) continue;
      const split = [...from.values()].find((rect) => covers(rect, to.get(id)!));
      if (split) animate(pane, [beyond(sideOf(to.get(id)!, split)), { translate: "0 0" }], { fade: "in" });
    }
    for (const [id, rect] of from) {
      if (now.has(id)) continue;
      const taker = [...to.values()].find((r) => covers(r, rect));
      if (taker) uncover(background, { area: rect, towards: sideOf(rect, taker) });
    }
  });
}

