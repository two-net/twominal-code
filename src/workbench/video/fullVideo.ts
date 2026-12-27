// A video over the whole screen (SRS WB-18). The window goes into full screen
// and the video's tab lies over all of it. A page can also ask the web view for
// that, but on Windows this would fill the window only.

import { effect, signal, untracked } from "@preact/signals";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { errorMessage } from "../../platform/ipc";
import { mainLog } from "../output/output";
import { fullScreen } from "../window/windowState";
import type { VideoInput } from "./videoInput";

/** The one that fills the screen. */
export const fullVideo = signal<VideoInput | undefined>(undefined);

/** The window was in full screen before, and stays there. */
let wasFull = false;

const setWindow = (full: boolean) =>
  getCurrentWindow()
    .setFullscreen(full)
    .catch((error: unknown) => mainLog.warn(`Cannot change to full screen or back: ${errorMessage(error)}`));

export async function enterFull(input: VideoInput): Promise<void> {
  if (!fullVideo.peek()) wasFull = fullScreen.peek();
  fullVideo.value = input;
  input.focus();
  if (!wasFull) await setWindow(true);
}

export async function leaveFull(): Promise<void> {
  const input = fullVideo.peek();
  if (!input) return;
  fullVideo.value = undefined;
  input.focus();
  if (!wasFull) await setWindow(false);
}

/** It ends with the full screen of the window, however the user leaves that, and when another tab is shown. */
export function followFull(shown: () => VideoInput | undefined): void {
  let before = false;
  effect(() => {
    const now = fullScreen.value;
    if (before && !now) fullVideo.value = undefined;
    before = now;
  });
  effect(() => {
    const active = shown();
    const full = fullVideo.value;
    if (full && active !== full) untracked(() => void leaveFull());
  });
}
