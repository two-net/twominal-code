// A draggable divider between two parts.

import { useRef } from "preact/hooks";

interface SashProps {
  orientation: "vertical" | "horizontal";
  /** Called with the pointer's movement since the drag started. */
  onDrag(delta: number): void;
  onDragStart(): void;
  onReset?(): void;
}

export function Sash({ orientation, onDrag, onDragStart, onReset }: SashProps) {
  const start = useRef(0);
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
      class={`sash sash-${orientation}`}
      role="separator"
      aria-orientation={orientation}
      onPointerDown={onPointerDown}
      onDblClick={onReset}
    />
  );
}
