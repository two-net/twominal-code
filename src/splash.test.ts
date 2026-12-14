// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import page from "../index.html?raw";
import tokens from "./styles.css?raw";
import splashCss from "./splash.css?raw";
import type { StartInfo } from "./splash";
import { twominalDark } from "./workbench/themes/twominalDark";
import { twominalLight } from "./workbench/themes/twominalLight";

const ipc = { openLogs: vi.fn(async () => {}), restartSafeMode: vi.fn(async () => {}) };
vi.mock("./platform/ipc", () => ipc);

let navigation = "navigate";
performance.getEntriesByType = (() => [{ type: navigation }]) as never;
let systemReduces = false;
window.matchMedia = () => ({ matches: systemReduces }) as MediaQueryList;
const played = vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => ({ playState: "running", playbackRate: 1 }) as unknown as Animation);
Element.prototype.animate = played as never;

const info = (change: Partial<StartInfo> = {}): StartInfo => ({ splash: true, productName: "Twominal Code", version: "1.2.3", launchedAt: Date.now(), motionLevel: "full", reduceMotion: null, language: "en", languages: [], texts: null, ...change });

/** A page that has just loaded. */
async function load(start: StartInfo | undefined) {
  vi.resetModules();
  const { allowAnimation } = await import("./base/motion");
  allowAnimation();
  const { splash } = await import("./splash");
  window.__TWOMINAL_START__ = start;
  splash.begin();
  return splash;
}

const screen = () => document.getElementById("splash");
const text = (selector: string) => screen()!.querySelector(selector)!.textContent;
const trouble = () => screen()?.querySelector<HTMLElement>(".splash-trouble");
const button = (label: string) => [...screen()!.querySelectorAll("button")].find((b) => b.textContent === label)!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "requestAnimationFrame"] });
  document.body.innerHTML = `<div id="workbench"></div>`;
  navigation = "navigate";
  systemReduces = false;
  vi.clearAllMocks();
});
afterEach(() => {
  // Before the timers: a spy on a frame that outlives them would call a stopped clock.
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the splash screen", () => {
  it("shows the name, the logo and the version (SPL-2)", async () => {
    await load(info());
    expect(text(".splash-name")).toBe("Twominal Code");
    expect(text(".splash-version")).toBe("Version 1.2.3");
    for (const part of ["tile", "ember", "amber", "cursor"]) expect(screen()!.querySelector(`.splash-layer.${part} .logo-${part}`), part).not.toBeNull();
  });

  it("names the stage of the start (SPL-4)", async () => {
    const splash = await load(info());
    splash.stage("Restoring the session");
    expect(text(".splash-stage")).toBe("Restoring the session…");
    expect(trouble()!.hidden).toBe(true);
  });

  it("shows only in the window of the launch that Rust chose (SPL-8, SPL-9)", async () => {
    await load(info({ splash: false }));
    expect(screen()).toBeNull();
    await load(undefined);
    expect(screen()).toBeNull();
    navigation = "reload";
    await load(info());
    expect(screen()).toBeNull();
  });

  it("is drawn before the workbench loads, if the window draws at all (SPL-1)", async () => {
    const splash = await load(info());
    const drawn = vi.fn();
    void splash.drawn().then(drawn);
    await vi.advanceTimersByTimeAsync(0);
    expect(drawn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(20);
    expect(drawn).toHaveBeenCalled();
    expect(splash.timing()).toMatch(/drawn after \d+ ms$/);

    const hidden = await load(info());
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    const goesOn = vi.fn();
    void hidden.drawn().then(goesOn);
    await vi.advanceTimersByTimeAsync(100);
    expect(goesOn).toHaveBeenCalled();
    expect(hidden.timing()).toBe("");
  });

  it("tells the log how long each stage took (PERF-1)", async () => {
    const splash = await load(info());
    void splash.drawn();
    await vi.advanceTimersByTimeAsync(20);
    splash.stage("Reading your settings");
    await vi.advanceTimersByTimeAsync(40);
    splash.stage("Restoring the session");
    await vi.advanceTimersByTimeAsync(5);
    expect(splash.timing()).toMatch(/ \(Reading your settings: 40 ms, Restoring the session: 5 ms\)$/);
  });

  it("keeps no window without one waiting (SPL-5)", async () => {
    const splash = await load(info({ splash: false }));
    const frame = vi.spyOn(window, "requestAnimationFrame");
    await splash.drawn();
    expect(frame).not.toHaveBeenCalled();
  });

  it("is out of the way as soon as the workbench is ready, and fades (SPL-5)", async () => {
    const splash = await load(info());
    splash.ready();
    expect(screen()!.inert).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(played).toHaveBeenCalledOnce();
    const [frames, options] = played.mock.lastCall!;
    expect(frames).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(options.duration).toBeLessThanOrEqual(200);
    (played.mock.results[0].value as Animation).onfinish!({} as AnimationPlaybackEvent);
    expect(screen()).toBeNull();
  });

  it("is not left behind in a window that draws nothing", async () => {
    const splash = await load(info());
    vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    splash.ready();
    await vi.advanceTimersByTimeAsync(500);
    expect(screen()).toBeNull();
    expect(played).not.toHaveBeenCalled();
  });

  it("has no transition under Reduced and Off (SPL-6)", async () => {
    for (const start of [{ motionLevel: "reduced" }, { motionLevel: "off" }, { motionLevel: null, reduceMotion: "on" }]) {
      const splash = await load(info(start));
      expect(document.documentElement.dataset.motion).not.toBe("full");
      splash.ready();
      await vi.advanceTimersByTimeAsync(20);
      expect(screen()).toBeNull();
    }
    expect(played).not.toHaveBeenCalled();
  });

  it("follows the system's motion preference by default", async () => {
    await load(info({ motionLevel: null }));
    expect(document.documentElement.dataset.motion).toBe("full");
    systemReduces = true;
    await load(info({ motionLevel: null }));
    expect(document.documentElement.dataset.motion).toBe("reduced");
  });
});

describe("a start in trouble (SPL-7)", () => {
  it("explains itself 15 seconds after the launch", async () => {
    const splash = await load(info({ launchedAt: Date.now() - 400 }));
    splash.stage("Opening the workspace");
    await vi.advanceTimersByTimeAsync(14_500);
    expect(trouble()!.hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(trouble()!.hidden).toBe(false);
    expect(text("#splash-title")).toBe("Twominal Code is taking a long time to start");
    expect(text("#splash-text")).toBe("It is still at this: Opening the workspace. You can keep waiting.");
    expect(document.activeElement).toBe(button("Open Logs"));
    splash.stage("Restoring the session");
    expect(text("#splash-text")).toContain("Restoring the session");
  });

  it("goes away if the start finishes after all, and gives the focus back", async () => {
    const input = document.body.appendChild(document.createElement("input"));
    const splash = await load(info({ motionLevel: "off" }));
    input.focus();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(document.activeElement).not.toBe(input);
    splash.ready();
    expect(document.activeElement).toBe(input);
    await vi.advanceTimersByTimeAsync(20);
    expect(screen()).toBeNull();
  });

  it("never comes once the window has started", async () => {
    const splash = await load(info({ splash: false }));
    splash.ready();
    splash.failed(new Error("too late"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(screen()).toBeNull();
  });

  it("names the stage that failed and the error, in any window", async () => {
    const splash = await load(info({ splash: false }));
    splash.stage("Restoring the session");
    splash.failed(new Error("no <such> file"));
    expect(text("#splash-title")).toBe("Twominal Code could not start");
    expect(text("#splash-text")).toBe("It failed at this: Restoring the session.");
    expect(text(".splash-error")).toBe("no <such> file");
    expect(document.getElementById("workbench")!.inert).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(text("#splash-title")).toBe("Twominal Code could not start");
  });

  it("offers the logs and safe mode, and says if that fails too", async () => {
    const splash = await load(info());
    splash.stage("Reading your settings");
    splash.failed("broken");
    button("Open Logs").click();
    expect(ipc.openLogs).toHaveBeenCalledOnce();
    ipc.restartSafeMode.mockRejectedValueOnce("not now");
    button("Restart in Safe Mode").click();
    expect(ipc.restartSafeMode).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    expect(text(".splash-error")).toBe("not now");
  });
});

describe("the style sheet", () => {
  const css = splashCss.replace(/\/\*[\s\S]*?\*\//g, "");

  it("animates under Full only (SPL-6)", () => {
    const animated = [...css.matchAll(/([^{}]+)\{[^{}]*\banimation(?:-\w+)?:/g)].map(([, selector]) => selector.trim());
    expect(animated.length).toBeGreaterThan(0);
    for (const selector of animated) expect(selector).toMatch(/^:root\[data-motion="full"\] /);
    expect(css).not.toMatch(/\btransition/);
  });

  it("animates nothing but opacity, which needs no script to run", () => {
    const keyframes = css.slice(css.indexOf("@keyframes")).match(/^@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/)![0];
    expect([...keyframes.matchAll(/([\w-]+)\s*:/g)].map(([, property]) => property)).toEqual(["opacity", "opacity"]);
  });

  it("has the background of the page and of both themes (SPL-3)", () => {
    const [light, dark] = [twominalLight, twominalDark].map((theme) => theme.colors["editor.background"].toLowerCase());
    expect([...page.matchAll(/background: (#\w+)/g)].map(([, color]) => color)).toEqual([light, dark]);
    const role = tokens.match(/--tc-bg: var\((--[\w-]+)\)/)![1];
    expect(tokens).toContain(`${role}: ${light};`);
    expect(tokens).toContain(`--tc-bg: ${dark};`);
  });
});
