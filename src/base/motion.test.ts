// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allowAnimation, animate, beyond, canAnimate, caretBlinks, FADE_MS, levelFor, motionLevel, MOVE_MS, REST_AFTER_MS, uncover, watchInput } from "./motion";

const played = vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => ({}) as Animation);
const slide = [beyond("left"), { translate: "0 0" }];

beforeEach(() => {
  Element.prototype.animate = played as never;
  played.mockClear();
  motionLevel.value = "full";
});

describe("levelFor", () => {
  it("goes by VS Code's setting before the system, and not before its own", () => {
    expect(levelFor("system", "on", false)).toBe("reduced");
    expect(levelFor("system", "off", true)).toBe("full");
    expect(levelFor("system", "auto", true)).toBe("reduced");
    expect(levelFor("off", "off", false)).toBe("off");
    expect(levelFor("bouncy", undefined, true)).toBe("reduced");
    expect(levelFor(null, null, false)).toBe("full");
  });
});

describe("animate", () => {
  const element = document.createElement("div");

  it("does nothing until the window is as it was left", () => {
    expect(canAnimate()).toBe(false);
    expect(animate(element, slide, { fade: "in" })).toBeUndefined();
    allowAnimation();
    expect(canAnimate()).toBe(true);
  });

  it("moves under Full", () => {
    animate(element, slide, { fade: "in" });
    expect(played.mock.lastCall![0]).toEqual([{ translate: "-100% 0" }, { translate: "0 0" }]);
  });

  it("fades instead under Reduced, and leaves out what has no fade", () => {
    motionLevel.value = "reduced";
    animate(element, slide, { fade: "in" });
    animate(element, slide, { fade: "out" });
    expect(played.mock.calls.map(([frames]) => frames)).toEqual([
      [{ opacity: 0 }, { opacity: 1 }],
      [{ opacity: 1 }, { opacity: 0 }],
    ]);
    expect(animate(element, slide)).toBeUndefined();
    expect(played).toHaveBeenCalledTimes(2);
  });

  it("does nothing under Off", () => {
    motionLevel.value = "off";
    expect(animate(element, slide, { fade: "in" })).toBeUndefined();
    uncover("#000");
    expect(played).not.toHaveBeenCalled();
    expect(document.querySelector(".motion-cover")).toBeNull();
  });

  it("starts with the first frame that is drawn, however long that took", async () => {
    const state = { playState: "running", playbackRate: 1, currentTime: 60 };
    played.mockReturnValueOnce(state as never);
    animate(element, slide);
    const turned = { ...state, playbackRate: -1 };
    played.mockReturnValueOnce(turned as never);
    animate(element, slide);
    const over = { ...state, playState: "finished", currentTime: 160 };
    played.mockReturnValueOnce(over as never);
    animate(element, slide);
    await new Promise(requestAnimationFrame);
    expect([state, turned, over].map((a) => a.currentTime)).toEqual([0, 60, 160]);
  });

  it("takes at most 200 ms (ANI-6)", () => {
    expect(Math.max(MOVE_MS, FADE_MS)).toBeLessThanOrEqual(200);
  });
});

describe("a cover", () => {
  it("goes when it has faded", () => {
    uncover("#000");
    const cover = document.querySelector(".motion-cover.window");
    expect(cover).not.toBeNull();
    const animation = played.mock.results[0].value as Animation;
    animation.onfinish!({} as AnimationPlaybackEvent);
    expect(document.querySelector(".motion-cover")).toBeNull();
  });
});

describe("the caret", () => {
  const target = new EventTarget();
  beforeEach(() => {
    vi.useFakeTimers();
    watchInput(target);
    target.dispatchEvent(new Event("keydown"));
  });
  afterEach(() => vi.useRealTimers());

  it("rests when nobody uses the window, and wakes with it (ANI-8)", () => {
    expect(caretBlinks.value).toBe(true);
    vi.advanceTimersByTime(REST_AFTER_MS - 1);
    target.dispatchEvent(new Event("pointermove"));
    vi.advanceTimersByTime(REST_AFTER_MS - 1);
    expect(caretBlinks.value).toBe(true);
    vi.advanceTimersByTime(1);
    expect(caretBlinks.value).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    target.dispatchEvent(new Event("keydown"));
    expect(caretBlinks.value).toBe(true);
  });

  it("does not blink with motion off", () => {
    motionLevel.value = "off";
    expect(caretBlinks.value).toBe(false);
    motionLevel.value = "reduced";
    expect(caretBlinks.value).toBe(true);
  });
});
