// The workbench layout (SRS WB-1): which parts are visible and how big they
// are. Side bar and panel state belongs to the window (and is restored with
// it); the activity bar, status bar and side bar position are settings, as in
// VS Code.

import { computed, signal } from "@preact/signals";
import { isMac } from "../../base/os";
import { configuration } from "../config/configuration";

/** `WINDOW_BUTTONS` in `workspace_windows.rs` puts the buttons of macOS in its middle. */
export const TITLE_BAR_HEIGHT = 35;
export const ACTIVITY_BAR_WIDTH = 48;
export const SIDEBAR_MIN = 170;
export const PANEL_MIN = 100;
export const EDITOR_MIN_WIDTH = 220;
export const EDITOR_MIN_HEIGHT = 120;

export const layout = {
  sideBarVisible: signal(true),
  /** The secondary side bar, opposite the primary one. VS Code's settings and commands call it the auxiliary bar. */
  auxiliaryBarVisible: signal(false),
  panelVisible: signal(false),
  panelMaximized: signal(false),
  sideBarWidth: signal(300),
  auxiliaryBarWidth: signal(380),
  panelHeight: signal(280),
  activeViewContainer: signal("workbench.view.explorer"),
  activeAuxiliary: signal<string | undefined>(undefined),
  activePanel: signal<string | undefined>(undefined),
};

/** Gives the editor area back where a maximized panel took its place, as VS Code does when a file opens. */
export function restoreMaximizedPanel(): void {
  if (layout.panelVisible.peek() && layout.panelMaximized.peek()) layout.panelMaximized.value = false;
}

const setting = <T>(key: string) =>
  computed(() => {
    configuration.version.value; // re-read on every settings change
    return configuration.get<T>(key);
  });

const activityBarLocation = setting<string>("workbench.activityBar.location");
export const activityBarVisible = computed(() => activityBarLocation.value !== "hidden");
export const statusBarVisible = setting<boolean>("workbench.statusBar.visible");
export const sideBarPosition = computed(() =>
  setting<string>("workbench.sideBar.location").value === "right" ? "right" : "left",
);

export const commandCenterVisible = setting<boolean>("window.commandCenter");
export const navigationVisible = setting<boolean>("workbench.navigationControl.enabled");
export const chatControlVisible = setting<boolean>("chat.commandCenter.enabled");
export const layoutControlVisible = setting<boolean>("workbench.layoutControl.enabled");
/** Whether it is the window's own title bar. Elsewhere the system draws one above it. */
export const ownTitleBar = (): boolean => isMac();
/** Where the system has one, this one goes when it has nothing to show. */
export const titleBarVisible = computed(() => commandCenterVisible.value !== false || layoutControlVisible.value !== false || ownTitleBar());

/** As far as `window.zoomLevel` goes, in both directions. `workspace_windows.rs` has the same. */
export const MOST_ZOOM = 8;
const zoomSetting = setting<unknown>("window.zoomLevel");
export const zoomLevel = computed(() => {
  const level = zoomSetting.value;
  return typeof level === "number" ? Math.max(-MOST_ZOOM, Math.min(MOST_ZOOM, level)) : 0;
});
/** The zoom of the web view for it, as in VS Code (×1.2 per level). */
export const zoomFactor = (level: number) => Math.pow(1.2, level);
