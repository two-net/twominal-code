// A draggable divider between two parts. Commands move the one that is next
// to what has the focus.

import { useLayoutEffect, useRef } from "preact/hooks";

interface SashProps {
  orientation: "vertical" | "horizontal";
  /** Called with the pointer's movement since the drag started. */
  onDrag(delta: number): void;
  onDragStart(): void;
  onReset?(): void;
}

const drawn = new WeakMap<Element, () => SashProps>();

/** How far a command moves it. A part as small as it gets is not taken for one that is dragged shut. */
const STEP = 48;

/**
 * Makes what `element` is in larger or smaller, in one direction: the first
 * thing around it that has a divider. False if there is none.
 */
export function resizeAround(element: Element, orientation: SashProps["orientation"], grow: boolean): boolean {
  const isSash = (at: Element | null | undefined) => !!at && drawn.get(at)?.().orientation === orientation;
  for (let at: Element | null = element; at; at = at.parentElement) {
    const { nextElementSibling: next, previousElementSibling: previous } = at;
    // A divider may also be the first thing in what is beneath it.
    const sash = [next, next?.firstElementChild, previous, at.firstElementChild].find(isSash);
    if (!sash) continue;
    // What is on the screen counts: the order can be another there.
    const [its, own] = [sash.getBoundingClientRect(), at.getBoundingClientRect()];
    const away = orientation === "vertical" ? its.left - own.left : its.top - own.top;
    const after = away ? away > 0 : sash === next || sash.parentElement === next;
    const { onDragStart, onDrag } = drawn.get(sash)!();
    onDragStart();
    onDrag(after === grow ? STEP : -STEP);
    return true;
  }
  return false;
}

export function Sash(props: SashProps) {
  const { orientation, onDrag, onDragStart, onReset } = props;
  const start = useRef(0);
  const element = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  useLayoutEffect(() => void drawn.set(element.current!, () => latest.current), []);
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    start.current = orientation === "vertical" ? e.clientX : e.clientY;
    onDragStart();
    document.body.classList.add(orientation === "vertical" ? "sash-dragging-vertical" : "sash-dragging-horizontal");
    const move = (ev: PointerEvent) => onDrag((orientation === "vertical" ? ev.clientX : ev.clientY) - start.current);
    const up = (ev: PointerEvent) => {
      el.releasePointerCapture(ev.pointerId);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      document.body.classList.remove("sash-dragging-vertical", "sash-dragging-horizontal");
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <div
      ref={element}
      class={`sash sash-${orientation}`}
      role="separator"
      aria-orientation={orientation}
      // For the mouse. Commands make a part larger or smaller.
      aria-hidden="true"
      onPointerDown={onPointerDown}
      onDblClick={onReset}
    />
  );
}
