// The title bar (SRS WB-1): Go Back and Go Forward, the command center, and
// the buttons for the layout, as in VS Code. On macOS it is the window's own,
// around the system's three buttons. Windows and Linux have the system's
// title bar and the menu bar above it.

import { t } from "../../base/l10n";
import { AGENTS_VIEW_ID } from "../agents/agentsService";
import { executeCommand } from "../commands";
import { canNavigateBack, canNavigateForward } from "../editor/history";
import { keybindingLabel } from "../keybindings/defaults";
import { product } from "../product";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { tildify } from "../ui/paths";
import { viewContainerVisible } from "../views/views";
import { fullScreen, windowActive } from "../window/windowState";
import { workspaceName } from "../workspace";
import {
  activityBarVisible,
  chatControlVisible,
  commandCenterVisible,
  layout,
  layoutControlVisible,
  navigationVisible,
  ownTitleBar,
  sideBarPosition,
  statusBarVisible,
  TITLE_BAR_HEIGHT,
  zoomFactor,
  zoomLevel,
} from "./layout";

/** What there is to do with agents, beside the button that shows them. */
export const chatMenu = (): ContextMenuItem[] => [
  { label: t("New Thread"), command: "twominal.agents.newThread" },
  { label: t("New Thread in a Worktree..."), command: "twominal.agents.newThreadInWorktree" },
  { label: t("Switch Thread..."), command: "twominal.agents.switchThread" },
  "-",
  { label: t("Open the Harness"), command: "twominal.harness.open" },
  { label: t("Manage Agents"), command: "twominal.agents.manage" },
];

/** The parts of the window, with a tick at those that show. */
export const layoutMenu = (): ContextMenuItem[] => [
  { label: t("Activity Bar"), command: "workbench.action.toggleActivityBarVisibility", checked: activityBarVisible.peek() },
  { label: t("Primary Side Bar"), command: "workbench.action.toggleSidebarVisibility", checked: layout.sideBarVisible.peek() },
  { label: t("Secondary Side Bar"), command: "workbench.action.toggleAuxiliaryBar", checked: layout.auxiliaryBarVisible.peek() },
  { label: t("Panel"), command: "workbench.action.togglePanel", checked: layout.panelVisible.peek() },
  { label: t("Status Bar"), command: "workbench.action.toggleStatusbarVisibility", checked: statusBarVisible.peek() !== false },
  "-",
  { label: sideBarPosition.peek() === "right" ? t("Move Primary Side Bar Left") : t("Move Primary Side Bar Right"), command: "workbench.action.toggleSidebarPosition" },
  "-",
  { label: t("Full Screen"), command: "workbench.action.toggleFullScreen", checked: fullScreen.peek() },
];

/** What the title bar has: the menu of the bar itself. */
export const titleBarMenu = (): ContextMenuItem[] => {
  const center = commandCenterVisible.peek() !== false;
  return [
    { label: t("Command Center"), command: "toggle.window.commandCenter", checked: center },
    // These two are parts of it.
    { label: t("Navigation Controls"), command: "toggle.workbench.navigationControl.enabled", checked: navigationVisible.peek() !== false, enabled: center },
    { label: t("Agent Controls"), command: "toggle.chat.commandCenter.enabled", checked: chatControlVisible.peek() !== false, enabled: center },
    { label: t("Layout Controls"), command: "toggle.workbench.layoutControl.enabled", checked: layoutControlVisible.peek() !== false },
  ];
};

interface ButtonProps {
  icon: string;
  title: string;
  command: string;
  disabled?: boolean;
  /** For what is there or not, such as a side bar. */
  pressed?: boolean;
  class?: string;
}

function CommandButton({ icon, title, command, disabled, pressed, class: extra }: ButtonProps) {
  const key = keybindingLabel(command);
  return (
    <button type="button" class={`titlebar-button${extra ? ` ${extra}` : ""}`} title={key ? `${title} (${key})` : title} aria-label={title} aria-pressed={pressed} disabled={disabled} onClick={() => void executeCommand(command)}>
      <Codicon name={icon} />
    </button>
  );
}

function CommandCenter() {
  const name = workspaceName();
  const search = name ? t("Search {0}", name) : t("Search");
  const key = keybindingLabel("workbench.action.quickOpen");
  const place = product.target && !product.target.untitled ? tildify(product.target.path) : undefined;
  return (
    <>
      {navigationVisible.value !== false && (
        <>
          <CommandButton icon="arrow-left" title={t("Go Back")} command="workbench.action.navigateBack" disabled={!canNavigateBack.value} />
          <CommandButton icon="arrow-right" title={t("Go Forward")} command="workbench.action.navigateForward" disabled={!canNavigateForward.value} />
        </>
      )}
      <div class="command-center">
        <button type="button" class="command-center-search" title={[key ? `${search} (${key})` : search, place].filter(Boolean).join("\n")} aria-label={search} onClick={() => void executeCommand("workbench.action.quickOpen")}>
          <span data-names>{name ?? t("Search")}</span>
        </button>
        {chatControlVisible.value !== false && (
          <>
            <CommandButton class="command-center-chat" icon="chat-sparkle" title={t("Toggle the Agents View")} command="workbench.action.chat.toggle" pressed={viewContainerVisible(AGENTS_VIEW_ID)} />
            <button type="button" class="titlebar-button narrow" title={t("More Agent Actions...")} aria-label={t("More Agent Actions...")} aria-haspopup="menu" onClick={() => void showContextMenu(chatMenu())}>
              <Codicon name="chevron-down" />
            </button>
          </>
        )}
      </div>
      {chatControlVisible.value !== false && <CommandButton icon="agent" title={t("Open the Harness: Several Agents Side by Side")} command="twominal.harness.open" />}
    </>
  );
}

function LayoutControls() {
  const right = sideBarPosition.value === "right";
  const icon = (side: "left" | "right", visible: boolean) => `layout-sidebar-${side}${visible ? "" : "-off"}`;
  const primary = layout.sideBarVisible.value;
  const secondary = layout.auxiliaryBarVisible.value;
  const panel = layout.panelVisible.value;
  // Each where its part is.
  const bars = [
    <CommandButton key="primary" icon={icon(right ? "right" : "left", primary)} title={t("Toggle Primary Side Bar")} command="workbench.action.toggleSidebarVisibility" pressed={primary} />,
    <CommandButton key="panel" icon={panel ? "layout-panel" : "layout-panel-off"} title={t("Toggle Panel")} command="workbench.action.togglePanel" pressed={panel} />,
    <CommandButton key="secondary" icon={icon(right ? "left" : "right", secondary)} title={t("Toggle Secondary Side Bar")} command="workbench.action.toggleAuxiliaryBar" pressed={secondary} />,
  ];
  return (
    <>
      <button type="button" class="titlebar-button" title={t("Customize Layout...")} aria-label={t("Customize Layout...")} aria-haspopup="menu" onClick={() => void showContextMenu(layoutMenu())}>
        <Codicon name="layout" />
      </button>
      {right ? bars.reverse() : bars}
    </>
  );
}

export function TitleBar() {
  const own = ownTitleBar();
  // The system's buttons have one size at every zoom, and so has the bar around them.
  const zoom = own ? 1 / zoomFactor(zoomLevel.value) : 1;
  return (
    <header
      class={`titlebar${windowActive.value ? "" : " inactive"}${own && !fullScreen.value ? " with-window-buttons" : ""}`}
      data-part="titlebar"
      data-tauri-drag-region="deep"
      style={{ height: `${TITLE_BAR_HEIGHT}px`, ...(zoom !== 1 && { zoom: String(zoom) }) }}
      // What has the focus keeps it: the commands are about that.
      onMouseDown={(e) => e.preventDefault()}
      onContextMenu={(e) => {
        e.preventDefault();
        void showContextMenu(titleBarMenu());
      }}
    >
      <div class="titlebar-left" />
      <div class="titlebar-center">{commandCenterVisible.value !== false ? <CommandCenter /> : own && <span class="titlebar-title" data-names>{workspaceName() ?? product.name}</span>}</div>
      <div class="titlebar-right">{layoutControlVisible.value !== false && <LayoutControls />}</div>
    </header>
  );
}
