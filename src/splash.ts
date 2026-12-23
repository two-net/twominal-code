// The splash screen (SRS SPL-1 to SPL-9): the name, the logo, the version and
// the stage of the start, over the window that is starting. If the start fails
// or takes long, the same screen says where it is and offers a way out. That
// part comes in any window, also in one that shows no splash screen.
//
// It is loaded ahead of the workbench, to be there while that loads: nothing
// here may import Monaco, Preact or anything of the workbench.

import { animate, FADE_MS, levelFor, motionLevel } from "./base/motion";
import { type Language, t } from "./base/l10n";
import { openLogs, restartSafeMode } from "./platform/ipc";
import logo from "./assets/logo.svg?raw";

/** What Rust knows before the page runs (src-tauri/src/splash.rs). */
export interface StartInfo extends Language {
  /** This window shows the splash screen of this launch. */
  splash: boolean;
  productName: string;
  version: string;
  /** As `Date.now()`. */
  launchedAt: number;
  /** The settings as they are written. */
  motionLevel: unknown;
  reduceMotion: unknown;
}

declare global {
  interface Window {
    __TWOMINAL_START__?: StartInfo;
  }
}

/** A start that takes longer needs an explanation (SPL-7). */
export const SLOW_AFTER_MS = 15_000;
/** How long the start waits for the first frame: a hidden or covered window draws none. */
const FRAME_TIMEOUT_MS = 100;
/** How long the screen waits for a frame to fade from; the workbench's first one takes a while. */
const LEAVE_TIMEOUT_MS = 500;

/** Each part of the logo is a layer of its own, so that it can light up while the workbench's script runs. */
const LOGO_PARTS = ["tile", "ember", "amber", "cursor"];

const TEMPLATE = `
  <div class="splash-logo" aria-hidden="true">${LOGO_PARTS.map((part) => `<div class="splash-layer ${part}">${logo}</div>`).join("")}</div>
  <h1 class="splash-name"></h1>
  <p class="splash-version"></p>
  <p class="splash-stage" role="status"></p>
  <div class="splash-trouble" role="alertdialog" aria-modal="true" aria-labelledby="splash-title" aria-describedby="splash-text" hidden>
    <h2 id="splash-title"></h2>
    <p id="splash-text"></p>
    <pre class="splash-error" hidden></pre>
    <div class="splash-actions">
      <button type="button" class="splash-logs"></button>
      <button type="button" class="splash-safe-mode"></button>
    </div>
  </div>`;

let info: StartInfo = { splash: false, productName: "Twominal Code", version: "", launchedAt: 0, motionLevel: undefined, reduceMotion: undefined, language: "en", languages: [], texts: null };
let screen: HTMLElement | undefined;
let currentStage = "";
/** When each stage began, as `Date.now()`. */
const stages: { name: string; at: number }[] = [];
let over = false;
let slowTimer: ReturnType<typeof setTimeout> | undefined;
let drawnAfter: number | undefined;
/** Where the focus was before the buttons took it. */
let focusBefore: Element | null = null;

const part = <T extends HTMLElement = HTMLElement>(selector: string) => screen!.querySelector<T>(selector)!;

/** A reload starts the window over, but not the application. */
const isReload = () => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";

function show(): void {
  if (screen) return;
  screen = document.createElement("div");
  screen.id = "splash";
  // It lies over the title bar, and the window can still be moved.
  screen.dataset.tauriDragRegion = "";
  screen.innerHTML = TEMPLATE;
  part(".splash-name").textContent = info.productName;
  part(".splash-version").textContent = info.version && t("Version {0}", info.version);
  part(".splash-stage").textContent = currentStage && `${currentStage}…`;
  part(".splash-logs").textContent = t("Open Logs");
  part(".splash-safe-mode").textContent = t("Restart in Safe Mode");
  part(".splash-logs").onclick = () => void attempt(openLogs());
  part(".splash-safe-mode").onclick = () => void attempt(restartSafeMode());
  document.body.append(screen);
}

async function attempt(action: Promise<void>): Promise<void> {
  try {
    await action;
  } catch (err) {
    showError(message(err));
  }
}

const message = (err: unknown) => (err instanceof Error ? err.message : String((err as { message?: unknown } | undefined)?.message ?? err));

function showError(text: string): void {
  part(".splash-error").textContent = text;
  part(".splash-error").hidden = false;
}

const stillDoing = () => t("It is still at this: {0}. You can keep waiting.", currentStage);

function showTrouble(title: string, text: string): void {
  show();
  part("#splash-title").textContent = title;
  part("#splash-text").textContent = text;
  const trouble = part(".splash-trouble");
  if (!trouble.hidden) return;
  trouble.hidden = false;
  part(".splash-stage").hidden = true;
  focusBefore = document.activeElement;
  part(".splash-logs").focus();
}

/** Takes the screen away, over what is already there to use. Nobody sees it fade in a window that draws nothing. */
function leave(seen: boolean): void {
  const leaving = screen;
  if (!leaving) return;
  screen = undefined;
  // Static under Reduced too (SPL-6), so it has no fade to fall back on.
  const animation = seen && animate(leaving, [{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, hold: true });
  if (!animation) return leaving.remove();
  animation.onfinish = animation.oncancel = () => leaving.remove();
}

export const splash = {
  /** The first thing a page does. */
  begin(start: StartInfo | undefined = window.__TWOMINAL_START__): void {
    if (start) info = start;
    // As the workbench does once it has read the settings (startMotion).
    motionLevel.value = levelFor(info.motionLevel, info.reduceMotion, window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    document.documentElement.dataset.motion = motionLevel.value;

    const launching = info.splash && !isReload();
    if (launching) show();
    const since = launching ? Date.now() - info.launchedAt : 0;
    slowTimer = setTimeout(() => showTrouble(t("{0} is taking a long time to start", info.productName), stillDoing()), Math.max(0, SLOW_AFTER_MS - since));
  },

  /** Resolves once the screen is drawn: loading the workbench blocks the page. At once if there is none. */
  async drawn(): Promise<void> {
    if (!screen) return;
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() =>
        setTimeout(() => {
          drawnAfter = Date.now() - info.launchedAt;
          resolve();
        }),
      );
      setTimeout(resolve, FRAME_TIMEOUT_MS);
    });
  },

  /** Names what the start does now, as "Restoring the session" (SPL-4). */
  stage(name: string): void {
    currentStage = name;
    stages.push({ name, at: Date.now() });
    if (!screen || over) return;
    part(".splash-stage").textContent = `${name}…`;
    if (!part(".splash-trouble").hidden) part("#splash-text").textContent = stillDoing();
  },

  /** The workbench takes input. The screen is out of its way at once, and gone after the next frame. */
  ready(): void {
    if (over) return;
    over = true;
    clearTimeout(slowTimer);
    if (!screen) return;
    const hadFocus = screen.contains(document.activeElement);
    screen.inert = true;
    if (hadFocus && focusBefore instanceof HTMLElement) focusBefore.focus();
    requestAnimationFrame(() => leave(true));
    setTimeout(() => leave(false), LEAVE_TIMEOUT_MS);
  },

  /** For the log: how long the start took so far, in the window that shows the splash screen. */
  timing(): string {
    if (drawnAfter === undefined) return "";
    const now = Date.now();
    const each = stages.map(({ name, at }, index) => `${name}: ${(stages[index + 1]?.at ?? now) - at} ms`);
    return ` ${now - info.launchedAt} ms after launch, the splash screen drawn after ${drawnAfter} ms${each.length ? ` (${each.join(", ")})` : ""}`;
  },

  /** The start failed at this stage. */
  failed(err: unknown): void {
    if (over) return;
    over = true;
    clearTimeout(slowTimer);
    showTrouble(t("{0} could not start", info.productName), t("It failed at this: {0}.", currentStage));
    showError(message(err));
    screen!.classList.add("failed");
    const workbench = document.getElementById("workbench");
    if (workbench) workbench.inert = true;
  },
};
