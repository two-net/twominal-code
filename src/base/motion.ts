// How much the interface moves (SRS ANI-4 to ANI-8), and the one way to
// animate it.
//
// An animation only decorates a change that has already happened: the state,
// the layout and the focus are final before it starts, and nothing waits for
// it to end. The rules are in docs/architecture.md, under "Motion".

import { computed, signal, type ReadonlySignal } from "@preact/signals";

/** "reduced": fades, but nothing moves. */
export type MotionLevel = "full" | "reduced" | "off";

/** The level in force; the workbench sets it from the settings and the system. */
export const motionLevel = signal<MotionLevel>("full");

/**
 * The level for what `twominal.motion.level` says, then VS Code's
 * `workbench.reduceMotion`, then the system; anything unknown is "system".
 */
export function levelFor(choice: unknown, vscode: unknown, systemReduces: boolean): MotionLevel {
  if (choice === "full" || choice === "reduced" || choice === "off") return choice;
  if (vscode === "on" || vscode === "off") return vscode === "on" ? "reduced" : "full";
  return systemReduces ? "reduced" : "full";
}

/** Milliseconds; at most 200 (ANI-6). */
export const MOVE_MS = 160;
export const FADE_MS = 120;

const MOVE_EASING = "cubic-bezier(0.2, 0, 0, 1)";
const FADE_EASING = "ease-out";

let allowed = false;

/** Until this is called nothing animates, so a window starts as it was left. */
export function allowAnimation(): void {
  allowed = true;
}

/** Whether a change made now is animated at all. */
export function canAnimate(): boolean {
  return allowed && motionLevel.peek() !== "off" && typeof Element.prototype.animate === "function";
}

export interface AnimateOptions {
  /** What Reduced shows in place of the movement; nothing if left out. */
  fade?: "in" | "out";
  /** Default `MOVE_MS`. */
  duration?: number;
  /** Hold the frame it ends on, whichever way it runs; the caller removes the element or cancels. */
  hold?: boolean;
  pseudoElement?: string;
}

/** Plays `frames` on an element, or what the motion level leaves of them. */
export function animate(element: Element, frames: Keyframe[], options: AnimateOptions = {}): Animation | undefined {
  if (!canAnimate()) return undefined;
  const { fade, duration = MOVE_MS, hold, pseudoElement } = options;
  const reduced = motionLevel.peek() === "reduced";
  if (reduced && !fade) return undefined;
  const animation = element.animate(reduced ? [{ opacity: fade === "in" ? 0 : 1 }, { opacity: fade === "in" ? 1 : 0 }] : frames, {
    duration: reduced ? FADE_MS : duration,
    easing: reduced ? FADE_EASING : MOVE_EASING,
    fill: hold ? "both" : "none",
    pseudoElement,
  });
  // Its clock already runs while the change is drawn, and a new editor takes
  // most of these milliseconds: what is seen first should be the first frame.
  requestAnimationFrame(() => {
    if (animation.playState === "running" && animation.playbackRate > 0) animation.currentTime = 0;
  });
  return animation;
}

/** Turns an animation around where it is. `reverse()` would start from the far end if it has not moved yet. */
export function turnAround(animation: Animation): void {
  animation.updatePlaybackRate(-animation.playbackRate);
}

/**
 * Lays a plain cover over part of the window, or all of it, and takes it away:
 * towards one side, or by fading. It shows that something went, or changed,
 * without keeping what was there. The pointer goes through it.
 */
export function uncover(color: string, options: { area?: DOMRect; towards?: Side; opacity?: number } = {}): void {
  if (!canAnimate()) return;
  const { area, towards, opacity = 1 } = options;
  const cover = document.createElement("div");
  cover.className = area ? "motion-cover" : "motion-cover window";
  cover.style.background = color;
  if (area) Object.assign(cover.style, { left: `${area.left}px`, top: `${area.top}px`, width: `${area.width}px`, height: `${area.height}px` });
  if (towards) cover.style.transformOrigin = towards;
  document.body.append(cover);
  const gone: Keyframe = towards ? { scale: towards === "left" || towards === "right" ? "0 1" : "1 0" } : { opacity: 0 };
  const shown: Keyframe = towards ? { scale: "1 1" } : { opacity };
  const animation = animate(cover, [shown, gone], { fade: "out", duration: towards ? MOVE_MS : FADE_MS, hold: true });
  if (!animation) return cover.remove();
  animation.onfinish = animation.oncancel = () => cover.remove();
}

export type Side = "left" | "right" | "top" | "bottom";

/** Off the given side of its own place. */
export function beyond(side: Side): Keyframe {
  return { translate: { left: "-100% 0", right: "100% 0", top: "0 -100%", bottom: "0 100%" }[side] };
}

// ---- The caret ----

/** A caret blinks this long after the last input (ANI-8). */
export const REST_AFTER_MS = 10_000;

const resting = signal(false);
/** Nobody has used the window for that long. */
export const isResting: ReadonlySignal<boolean> = resting;

/** Whether carets that are set to blink do: not with motion off, and not while nobody uses the window. */
export const caretBlinks = computed(() => motionLevel.value !== "off" && !resting.value);

/** Follows the window's input. Each event costs a timestamp; only rest and waking change the signal. */
export function watchInput(target: EventTarget = window): void {
  let last = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (ms: number) => {
    timer = setTimeout(() => {
      const left = last + REST_AFTER_MS - Date.now();
      if (left > 0) return wait(left);
      timer = undefined;
      resting.value = true;
    }, ms);
  };
  const onInput = () => {
    last = Date.now();
    if (timer !== undefined) return;
    wait(REST_AFTER_MS);
    resting.value = false;
  };
  // Text can also come without a key: from an input method, the emoji picker, dictation or a menu.
  for (const type of ["keydown", "compositionstart", "beforeinput", "textInput", "copy", "cut", "paste", "pointerdown", "pointermove", "wheel", "focus"]) target.addEventListener(type, onInput, { capture: true, passive: true });
  wait(REST_AFTER_MS);
}
