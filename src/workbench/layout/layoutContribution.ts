// Commands, settings and context keys for the layout.

import { effect, untracked } from "@preact/signals";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { executeCommand, registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { createContextKey } from "../context";
import { containersIn, focusPart, neighbourPart, openPanel, openViewContainer, panelViews, type Part } from "../views/views";
import { activityBarVisible, layout, MOST_ZOOM, sideBarPosition, statusBarVisible, zoomFactor, zoomLevel } from "./layout";
import { resizeAround } from "./Sash";

registerSettings([
  {
    key: "workbench.sideBar.location",
    type: "string",
    enum: ["left", "right"],
    default: "left",
    description: "Where the primary side bar sits: left or right of the editor. The secondary side bar is on the other side.",
    category: "Workbench › Appearance",
  },
  {
    key: "workbench.activityBar.location",
    type: "string",
    enum: ["default", "hidden"],
    enumDescriptions: ["Show the activity bar beside the side bar.", "Hide the activity bar."],
    default: "default",
    description: "Where the activity bar is shown.",
    category: "Workbench › Appearance",
  },
  {
    key: "workbench.statusBar.visible",
    type: "boolean",
    default: true,
    description: "Show the status bar at the bottom of the window.",
    category: "Workbench › Appearance",
  },
  {
    key: "window.zoomLevel",
    type: "number",
    default: 0,
    minimum: -MOST_ZOOM,
    maximum: MOST_ZOOM,
    description: "Zoom of the window. 0 is the original size; each step up or down zooms by 20%.",
    category: "Window",
  },
]);

const goTo = (part: Part) => (part === "editor" ? executeCommand("workbench.action.focusActiveEditorGroup") : focusPart(part));

export function startLayout(): void {
  const sideBarVisibleKey = createContextKey("sideBarVisible", layout.sideBarVisible.value);
  const panelVisibleKey = createContextKey("panelVisible", layout.panelVisible.value);
  const panelMaximizedKey = createContextKey("panelMaximized", false);
  const activeViewletKey = createContextKey<string>("activeViewlet", "");
  const activePanelKey = createContextKey<string>("activePanel", "");
  const auxiliaryBarVisibleKey = createContextKey("auxiliaryBarVisible", false);
  const activeAuxiliaryKey = createContextKey<string>("activeAuxiliary", "");
  effect(() => {
    const visible = layout.auxiliaryBarVisible.value && containersIn("secondarySideBar").length > 0;
    auxiliaryBarVisibleKey.set(visible);
    activeAuxiliaryKey.set(visible ? (layout.activeAuxiliary.value ?? "") : "");
  });
  effect(() => {
    sideBarVisibleKey.set(layout.sideBarVisible.value);
    activeViewletKey.set(layout.sideBarVisible.value ? layout.activeViewContainer.value : "");
  });
  effect(() => {
    panelVisibleKey.set(layout.panelVisible.value);
    panelMaximizedKey.set(layout.panelVisible.value && layout.panelMaximized.value);
    activePanelKey.set(layout.panelVisible.value ? (layout.activePanel.value ?? "") : "");
  });

  // Whatever hides a part, a key, a button or an extension: the focus does not go with it (SRS ACC-1).
  const hidden: readonly [part: Part, isHidden: () => boolean, to: Part][] = [
    ["sidebar", () => !layout.sideBarVisible.value, "editor"],
    ["auxiliarybar", () => !layout.auxiliaryBarVisible.value, "editor"],
    ["panel", () => !layout.panelVisible.value, "editor"],
    ["editor", () => layout.panelVisible.value && layout.panelMaximized.value, "panel"],
  ];
  for (const [part, isHidden, to] of hidden) {
    effect(() => {
      // It is still drawn, so it still has the focus.
      if (isHidden() && document.activeElement?.closest(`[data-part="${part}"]`)) untracked(() => goTo(to));
    });
  }

  // Zoom follows the setting, so it is the same in every window.
  effect(() => {
    getCurrentWebview()
      .setZoom(zoomFactor(zoomLevel.value))
      .catch(() => {});
  });

  const view = "View";
  registerCommand({
    id: "workbench.action.toggleSidebarVisibility",
    title: "Toggle Primary Side Bar Visibility",
    category: view,
    run: () => {
      layout.sideBarVisible.value = !layout.sideBarVisible.value;
      if (layout.sideBarVisible.value) focusPart("sidebar");
    },
  });
  registerCommand({
    id: "workbench.action.closeSidebar",
    title: "Close Primary Side Bar",
    category: view,
    run: () => (layout.sideBarVisible.value = false),
  });
  registerCommand({
    id: "workbench.action.focusSideBar",
    title: "Focus into Primary Side Bar",
    category: view,
    run: () => {
      layout.sideBarVisible.value = true;
      focusPart("sidebar");
    },
  });
  const openAuxiliaryBar = () => {
    const id = containersIn("secondarySideBar").find((c) => c.id === layout.activeAuxiliary.peek())?.id ?? containersIn("secondarySideBar")[0]?.id;
    if (id) openViewContainer(id, true);
  };
  registerCommand({
    id: "workbench.action.toggleAuxiliaryBar",
    title: "Toggle Secondary Side Bar Visibility",
    category: view,
    run: () => {
      if (layout.auxiliaryBarVisible.value) layout.auxiliaryBarVisible.value = false;
      else openAuxiliaryBar();
    },
  });
  registerCommand({
    id: "workbench.action.closeAuxiliaryBar",
    title: "Hide Secondary Side Bar",
    category: view,
    run: () => (layout.auxiliaryBarVisible.value = false),
  });
  registerCommand({
    id: "workbench.action.focusAuxiliaryBar",
    title: "Focus into Secondary Side Bar",
    category: view,
    run: openAuxiliaryBar,
  });
  registerCommand({
    id: "workbench.action.toggleSidebarPosition",
    title: "Toggle Primary Side Bar Position",
    category: view,
    run: () => configuration.update("workbench.sideBar.location", sideBarPosition.value === "left" ? "right" : "left"),
  });
  registerCommand({
    id: "workbench.action.toggleActivityBarVisibility",
    title: "Toggle Activity Bar Visibility",
    category: view,
    run: () =>
      configuration.update("workbench.activityBar.location", activityBarVisible.value ? "hidden" : "default"),
  });
  registerCommand({
    id: "workbench.action.toggleStatusbarVisibility",
    title: "Toggle Status Bar Visibility",
    category: view,
    run: () => configuration.update("workbench.statusBar.visible", !statusBarVisible.value),
  });
  registerCommand({
    id: "workbench.action.togglePanel",
    title: "Toggle Panel Visibility",
    category: view,
    run: () => {
      if (layout.panelVisible.value) {
        layout.panelVisible.value = false;
      } else {
        openPanel(undefined, true);
      }
    },
  });
  registerCommand({
    id: "workbench.action.closePanel",
    title: "Hide Panel",
    category: view,
    run: () => (layout.panelVisible.value = false),
  });
  registerCommand({
    id: "workbench.action.focusPanel",
    title: "Focus into Panel",
    category: view,
    run: () => openPanel(undefined, true),
  });
  registerCommand({
    id: "workbench.action.toggleMaximizedPanel",
    title: "Toggle Maximized Panel",
    category: view,
    precondition: undefined,
    run: () => {
      if (!layout.panelVisible.value && panelViews.value.length > 0) openPanel(undefined, false);
      layout.panelMaximized.value = !layout.panelMaximized.value;
    },
  });
  registerCommand({ id: "workbench.action.focusNextPart", title: "Focus Next Part", category: view, run: () => goTo(neighbourPart(1)) });
  registerCommand({ id: "workbench.action.focusPreviousPart", title: "Focus Previous Part", category: view, run: () => goTo(neighbourPart(-1)) });
  registerCommand({
    id: "workbench.action.focusActivityBar",
    title: "Focus Activity Bar",
    category: view,
    run: async () => {
      if (!activityBarVisible.peek()) await configuration.update("workbench.activityBar.location", "default");
      focusPart("activitybar");
    },
  });
  registerCommand({
    id: "workbench.action.focusStatusBar",
    title: "Focus Status Bar",
    category: view,
    run: async () => {
      if (statusBarVisible.peek() === false) await configuration.update("workbench.statusBar.visible", true);
      focusPart("statusbar");
    },
  });
  // What has the focus is meant: a side bar, the panel, a group of editors, a view among others.
  const resize = (grow: boolean, ...orientations: ("vertical" | "horizontal")[]) => {
    const focused = document.activeElement?.closest("[data-part]") ? document.activeElement : document.querySelector(".editor-group.active");
    for (const orientation of orientations) if (focused) resizeAround(focused, orientation, grow);
  };
  const resizePart = (grow: boolean) => {
    const part = document.activeElement?.closest(".part-panel, .part-sidebar");
    if (part) resizeAround(part, part.classList.contains("part-panel") ? "horizontal" : "vertical", grow);
    else resize(grow, "vertical", "horizontal");
  };
  registerCommand({ id: "workbench.action.increaseViewSize", title: "Increase Current View Size", category: view, run: () => resizePart(true) });
  registerCommand({ id: "workbench.action.decreaseViewSize", title: "Decrease Current View Size", category: view, run: () => resizePart(false) });
  registerCommand({ id: "workbench.action.increaseViewWidth", title: "Increase Editor Width", category: view, run: () => resize(true, "vertical") });
  registerCommand({ id: "workbench.action.decreaseViewWidth", title: "Decrease Editor Width", category: view, run: () => resize(false, "vertical") });
  registerCommand({ id: "workbench.action.increaseViewHeight", title: "Increase Editor Height", category: view, run: () => resize(true, "horizontal") });
  registerCommand({ id: "workbench.action.decreaseViewHeight", title: "Decrease Editor Height", category: view, run: () => resize(false, "horizontal") });
  registerCommand({
    id: "workbench.action.toggleFullScreen",
    title: "Toggle Full Screen",
    category: view,
    run: async () => {
      const window = getCurrentWindow();
      await window.setFullscreen(!(await window.isFullscreen()));
    },
  });
  const zoomTo = (level: number) =>
    configuration.update("window.zoomLevel", level === 0 ? undefined : Math.max(-MOST_ZOOM, Math.min(MOST_ZOOM, level)));
  registerCommand({
    id: "workbench.action.zoomIn",
    title: "Zoom In",
    category: view,
    run: () => zoomTo(zoomLevel.value + 1),
  });
  registerCommand({
    id: "workbench.action.zoomOut",
    title: "Zoom Out",
    category: view,
    run: () => zoomTo(zoomLevel.value - 1),
  });
  registerCommand({
    id: "workbench.action.zoomReset",
    title: "Reset Zoom",
    category: view,
    run: () => zoomTo(0),
  });
}
