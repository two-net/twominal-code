// The main window (SRS WB-1): title bar, activity bar, side bars, editor area,
// panel and status bar. Each can be shown, hidden and resized.

import { useRef } from "preact/hooks";
import { Fragment, type ComponentChildren } from "preact";
import { signal, type Signal } from "@preact/signals";
import { ActivityBar } from "./ActivityBar";
import { Panel } from "./Panel";
import { Sash } from "./Sash";
import { AuxiliaryBar, SideBar } from "./SideBar";
import { StatusBar } from "./StatusBar";
import { TitleBar } from "./TitleBar";
import { HoverLayer } from "../ui/hover";
import { QuickInput } from "../quickinput/QuickInputWidget";
import { Notifications } from "../notifications/NotificationToasts";
import { containersIn, panelViews } from "../views/views";
import {
  ACTIVITY_BAR_WIDTH,
  activityBarVisible,
  EDITOR_MIN_HEIGHT,
  EDITOR_MIN_WIDTH,
  layout,
  PANEL_MIN,
  SIDEBAR_MIN,
  sideBarPosition,
  statusBarVisible,
  titleBarVisible,
} from "./layout";
import { beyond } from "../../base/motion";
import { os } from "../../base/os";
import { usePresence } from "../ui/motion";

/** What the editor area shows; the editor groups set this. */
export const editorAreaContent = signal<() => ComponentChildren>(() => null);

/** Floating parts over the editor area and panel, such as the debug toolbar. */
export const mainOverlays = signal<readonly (() => ComponentChildren)[]>([]);

export function Workbench() {
  const root = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const dragStart = useRef(0);

  const showSideBar = layout.sideBarVisible.value && containersIn("sideBar").length > 0;
  const showAuxiliary = layout.auxiliaryBarVisible.value && containersIn("secondarySideBar").length > 0;
  const showPanel = layout.panelVisible.value && panelViews.value.length > 0;
  const maximized = showPanel && layout.panelMaximized.value;
  const right = sideBarPosition.value === "right";

  const sideBars = usePresence(showSideBar ? ["sidebar"] : [], String, beyond(right ? "right" : "left"));
  const auxiliaryBars = usePresence(showAuxiliary ? ["auxiliarybar"] : [], String, beyond(right ? "left" : "right"));
  const panels = usePresence(showPanel ? ["panel"] : [], String, beyond("bottom"));

  const maxPanel = () => (main.current?.clientHeight ?? 800) - EDITOR_MIN_HEIGHT;
  /** As large as it is drawn: in a small window that is less than it would be. */
  const drawn = (part: "sidebar" | "auxiliarybar" | "panel", size: Signal<number>) => {
    const { offsetWidth = 0, offsetHeight = 0 } = root.current?.querySelector<HTMLElement>(`[data-part="${part}"]`)?.parentElement ?? {};
    return Math.min(size.peek(), (part === "panel" ? offsetHeight : offsetWidth) || Infinity);
  };

  /** The sash of a side bar; `other` is how wide the other one is. */
  const sash = (part: "sidebar" | "auxiliarybar", visible: Signal<boolean>, width: Signal<number>, initial: number, atRight: boolean, other: () => number) => (
    <Sash
      orientation="vertical"
      onDragStart={() => (dragStart.current = drawn(part, width))}
      onDrag={(delta) => {
        const size = dragStart.current + (atRight ? -delta : delta);
        if (size < SIDEBAR_MIN / 2) {
          visible.value = false;
          return;
        }
        visible.value = true;
        const most = (root.current?.clientWidth ?? 1200) - (activityBarVisible.value ? ACTIVITY_BAR_WIDTH : 0) - EDITOR_MIN_WIDTH - other();
        width.value = Math.max(SIDEBAR_MIN, Math.min(most, size));
      }}
      onReset={() => (width.value = initial)}
    />
  );
  const sideBarSash = showSideBar && sash("sidebar", layout.sideBarVisible, layout.sideBarWidth, 300, right, () => (showAuxiliary ? drawn("auxiliarybar", layout.auxiliaryBarWidth) : 0));
  const auxiliarySash = showAuxiliary && sash("auxiliarybar", layout.auxiliaryBarVisible, layout.auxiliaryBarWidth, 380, !right, () => (showSideBar ? drawn("sidebar", layout.sideBarWidth) : 0));

  const sideBar = sideBars.map(({ key, ref }) => (
    <div key={key} ref={ref} class="part-sidebar" style={{ width: `${layout.sideBarWidth.value}px` }}>
      <SideBar />
    </div>
  ));
  const auxiliaryBar = auxiliaryBars.map(({ key, ref }) => (
    <div key={key} ref={ref} class="part-sidebar part-auxiliarybar" style={{ width: `${layout.auxiliaryBarWidth.value}px` }}>
      <AuxiliaryBar />
    </div>
  ));

  return (
    // Toasts keep clear of a secondary side bar at their side: the message to an agent is written there.
    <div class={`workbench os-${os()}${right ? " sidebar-right" : ""}`} style={{ "--wb-toasts-right": `${showAuxiliary && !right ? layout.auxiliaryBarWidth.value : 0}px` }} ref={root}>
      {titleBarVisible.value && <TitleBar />}
      <div class="workbench-body">
        {activityBarVisible.value && !right && <ActivityBar />}
        {right ? auxiliaryBar : sideBar}
        {right ? auxiliarySash : sideBarSash}
        <div class="workbench-main" ref={main}>
          {mainOverlays.value.map((render, i) => (
            <Fragment key={i}>{render()}</Fragment>
          ))}
          {!maximized && (
            <main class="editor-area" data-part="editor">
              {editorAreaContent.value()}
            </main>
          )}
          {showPanel && !maximized && (
            <Sash
              orientation="horizontal"
              onDragStart={() => (dragStart.current = drawn("panel", layout.panelHeight))}
              onDrag={(delta) => {
                const size = dragStart.current - delta;
                if (size < PANEL_MIN / 2) {
                  layout.panelVisible.value = false;
                  return;
                }
                layout.panelVisible.value = true;
                layout.panelHeight.value = Math.max(PANEL_MIN, Math.min(maxPanel(), size));
              }}
              onReset={() => (layout.panelHeight.value = 280)}
            />
          )}
          {panels.map(({ key, ref }) => (
            <div key={key} ref={ref} class="part-panel" style={maximized ? { flex: "1 1 auto" } : { height: `${layout.panelHeight.value}px` }}>
              <Panel />
            </div>
          ))}
        </div>
        {right ? sideBarSash : auxiliarySash}
        {right ? sideBar : auxiliaryBar}
        {activityBarVisible.value && right && <ActivityBar />}
      </div>
      {statusBarVisible.value !== false && <StatusBar />}
      <QuickInput />
      <HoverLayer />
      <Notifications />
    </div>
  );
}
