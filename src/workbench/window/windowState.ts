// What the system says about this window, for the title bar.

import { signal } from "@preact/signals";
import { getCurrentWindow } from "@tauri-apps/api/window";

/** The window has the focus, also while a page of an extension in it does. */
export const windowActive = signal(true);
export const fullScreen = signal(false);

/** How long after its last change of size the window is asked again: macOS tells of the end of full screen only then. */
const SETTLED_MS = 300;

export function startWindowState(): void {
  const window = getCurrentWindow();
  let asking = false;
  const ask = async () => {
    // Dragging an edge changes the size many times a second.
    if (asking) return;
    asking = true;
    try {
      fullScreen.value = (await window.isFullscreen()) === true;
    } catch {
      // The window is closing.
    } finally {
      asking = false;
    }
  };
  let settled: ReturnType<typeof setTimeout> | undefined;
  void ask();
  void window
    .onResized(() => {
      void ask();
      clearTimeout(settled);
      settled = setTimeout(() => void ask(), SETTLED_MS);
    })
    .catch(() => undefined);
  void window.onFocusChanged(({ payload }) => (windowActive.value = payload)).catch(() => undefined);
}
