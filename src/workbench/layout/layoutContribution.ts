// Commands, settings and context keys for the layout.

import { effect } from "@preact/signals";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { createContextKey } from "../context";
import { containersIn, focusPart, openPanel, openViewContainer, panelViews } from "../views/views";
import { activityBarVisible, layout, sideBarPosition, statusBarVisible, zoomFactor, zoomLevel } from "./layout";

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
    description: "Zoom of the window. 0 is the original size; each step up or down zooms by 20%.",
    category: "Window",
  },
]);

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

  // Zoom follows the setting, so it is the same in every window.
  effect(() => {
    getCurrentWebview()
      .setZoom(zoomFactor(zoomLevel.value ?? 0))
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
    configuration.update("window.zoomLevel", level === 0 ? undefined : Math.max(-8, Math.min(8, level)));
  registerCommand({
    id: "workbench.action.zoomIn",
    title: "Zoom In",
    category: view,
    run: () => zoomTo((zoomLevel.value ?? 0) + 1),
  });
  registerCommand({
    id: "workbench.action.zoomOut",
    title: "Zoom Out",
    category: view,
    run: () => zoomTo((zoomLevel.value ?? 0) - 1),
  });
  registerCommand({
    id: "workbench.action.zoomReset",
    title: "Reset Zoom",
    category: view,
    run: () => zoomTo(0),
  });
}
