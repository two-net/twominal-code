// The workbench layout (SRS WB-1): which parts are visible and how big they
// are. Side bar and panel state belongs to the window (and is restored with
// it); the activity bar, status bar and side bar position are settings, as in
// VS Code.

import { computed, signal } from "@preact/signals";
import { configuration } from "../config/configuration";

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

/** The webview zoom factor for `window.zoomLevel`, as in VS Code (×1.2 per level). */
export const zoomLevel = setting<number>("window.zoomLevel");
export const zoomFactor = (level: number) => Math.pow(1.2, level);
