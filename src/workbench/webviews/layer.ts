// Where the frames of extensions' pages are. A frame loads again when it
// moves in the page, so it stays in one layer over the window, and follows
// the place that it is shown at.

import { effect } from "@preact/signals";
import { DisposableStore, type Disposable } from "../../base/event";
import { layout } from "../layout/layout";
import { editors } from "../editor/editors";

/** How long frames follow their places after something has happened: longer than any movement of the window's. */
const FOLLOW_TIME = 500;

interface Placed {
  frame: HTMLElement;
  place: HTMLElement;
}

let root: HTMLElement | undefined;
const placed = new Set<Placed>();
let until = 0;
let frame = 0;

function putAll(): void {
  for (const { frame, place } of placed) {
    const { left, top, width, height } = place.getBoundingClientRect();
    const { style } = frame;
    style.left = `${left}px`;
    style.top = `${top}px`;
    style.width = `${width}px`;
    style.height = `${height}px`;
  }
}

/** Something may move: the frames follow until it is still again. */
function follow(): void {
  if (!placed.size) return;
  until = performance.now() + FOLLOW_TIME;
  frame ||= requestAnimationFrame(step);
}
function step(): void {
  putAll();
  frame = placed.size && performance.now() < until ? requestAnimationFrame(step) : 0;
}

const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => (putAll(), follow()));

let watching = false;
/**
 * A frame takes all that the mouse does over it. While something is dragged,
 * over the edge of a view or onto an editor, it must not: this holds for
 * every frame, wherever it is.
 */
export function holdWhileDragging(): void {
  if (watching) return;
  watching = true;
  const listen = { capture: true, passive: true };
  const held = document.body;
  const hold = () => held.classList.add("frames-held");
  const free = () => {
    held.classList.remove("frames-held");
    follow();
  };
  for (const type of ["pointerdown", "dragstart", "dragenter"]) window.addEventListener(type, hold, listen);
  for (const type of ["pointerup", "pointercancel", "dragend", "drop", "blur"]) window.addEventListener(type, free, listen);
  window.addEventListener("pointermove", ({ buttons }) => (buttons ? follow() : held.classList.contains("frames-held") && free()), listen);
}

/** The layer that frames are in. It is made when the first one comes. */
export function frameLayer(): HTMLElement {
  if (root?.isConnected) return root;
  root = document.createElement("div");
  root.className = "webview-layer";
  (document.querySelector(".workbench") ?? document.body).append(root);
  for (const type of ["resize", "scroll", "keydown", "transitionrun", "animationstart", "drop"]) window.addEventListener(type, follow, { capture: true, passive: true });
  holdWhileDragging();
  effect(() => {
    void [layout.sideBarVisible.value, layout.panelVisible.value, layout.auxiliaryBarVisible.value, layout.activeViewContainer.value, editors.root.value];
    follow();
  });
  return root;
}

/** Keeps a frame over a place, until it is let go. */
export function keepOver(frame: HTMLElement, place: HTMLElement): Disposable {
  const one = { frame, place };
  const store = new DisposableStore();
  placed.add(one);
  observer?.observe(place);
  store.add({
    dispose: () => {
      placed.delete(one);
      observer?.unobserve(place);
    },
  });
  putAll();
  follow();
  return store;
}
