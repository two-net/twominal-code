// What the pages of extensions (webviews) know about how the app looks
// (SRS EXT-9): every colour as a CSS variable with VS Code's name, such as
// `--vscode-editor-background`, and the fonts.

import { computed } from "@preact/signals";
import { Registry } from "monaco-editor/platform/registry/common/platform";
import { Extensions, type IColorRegistry } from "monaco-editor/platform/theme/common/colorUtils";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { IStandaloneThemeService } from "monaco-editor/editor/standalone/common/standaloneTheme";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { ansiTheme } from "../terminal/terminalModel";
import { slotOf, type ColorTheme } from "./colorTheme";
import { activeTheme } from "./themeService";
import { allColors } from "./workbenchColors";

/**
 * Colours of parts of VS Code's window that neither the editor nor every
 * theme has: which other one, or what, is close. Themes leave these out, as
 * VS Code has a colour for each.
 */
const OTHERWISE: Readonly<Record<string, string | { dark: string; light: string }>> = {
  "activityBar.background": "sideBar.background",
  "activityBar.foreground": "foreground",
  "activityBar.inactiveForeground": "descriptionForeground",
  "activityBar.activeBorder": "focusBorder",
  "activityBarBadge.background": "badge.background",
  "activityBarBadge.foreground": "badge.foreground",
  "activityErrorBadge.background": "errorForeground",
  "activityErrorBadge.foreground": { dark: "#000000", light: "#ffffff" },
  "activityWarningBadge.background": "editorWarning.foreground",
  "activityWarningBadge.foreground": { dark: "#000000", light: "#ffffff" },
  "banner.background": "list.activeSelectionBackground",
  "banner.foreground": "list.activeSelectionForeground",
  "breadcrumb.background": "editor.background",
  "breadcrumb.foreground": "descriptionForeground",
  "chat.requestBackground": "editorWidget.background",
  "chat.requestBorder": "widget.border",
  "chat.slashCommandBackground": "badge.background",
  "chat.slashCommandForeground": "badge.foreground",
  "commandCenter.background": "editorWidget.background",
  "commandCenter.border": "widget.border",
  "commandCenter.foreground": "foreground",
  "debugConsole.errorForeground": "errorForeground",
  "debugConsole.infoForeground": "editorInfo.foreground",
  "debugConsole.sourceForeground": "foreground",
  "debugConsole.warningForeground": "editorWarning.foreground",
  "debugToolBar.background": "editorWidget.background",
  "editorGroup.border": "panel.border",
  "editorGroup.dropBackground": "list.dropBackground",
  "editorGroupHeader.tabsBackground": "sideBar.background",
  "editorGroupHeader.noTabsBackground": "editor.background",
  "editorPane.background": "editor.background",
  "extensionButton.background": "button.background",
  "extensionButton.foreground": "button.foreground",
  "extensionButton.hoverBackground": "button.hoverBackground",
  "extensionButton.prominentBackground": "button.background",
  "extensionButton.prominentForeground": "button.foreground",
  "extensionButton.prominentHoverBackground": "button.hoverBackground",
  "extensionIcon.starForeground": { dark: "#ff8e00", light: "#b06000" },
  "extensionIcon.verifiedForeground": "textLink.foreground",
  "inlineChat.background": "editorWidget.background",
  "inlineChat.border": "widget.border",
  "inlineChat.foreground": "editorWidget.foreground",
  "notebook.cellBorderColor": "panel.border",
  "notebook.cellEditorBackground": "textCodeBlock.background",
  "notebook.focusedCellBorder": "focusBorder",
  "notebook.focusedEditorBorder": "focusBorder",
  "notebook.outputContainerBackgroundColor": "editor.background",
  "notebook.selectedCellBackground": "list.inactiveSelectionBackground",
  "notebookStatusErrorIcon.foreground": "errorForeground",
  "notebookStatusRunningIcon.foreground": "foreground",
  "notebookStatusSuccessIcon.foreground": "charts.green",
  "notificationCenterHeader.background": "notifications.background",
  "notificationCenterHeader.foreground": "foreground",
  "notificationLink.foreground": "textLink.foreground",
  "notifications.background": "editorWidget.background",
  "notifications.border": "widget.border",
  "notifications.foreground": "foreground",
  "notificationsErrorIcon.foreground": "errorForeground",
  "notificationsInfoIcon.foreground": "editorInfo.foreground",
  "notificationsWarningIcon.foreground": "editorWarning.foreground",
  "panel.background": "editor.background",
  "panel.border": { dark: "#80808059", light: "#80808059" },
  "panelInput.border": "input.border",
  "panelSection.border": "panel.border",
  "panelSectionHeader.background": { dark: "#80808033", light: "#80808033" },
  "panelTitle.activeBorder": "focusBorder",
  "panelTitle.activeForeground": "foreground",
  "panelTitle.inactiveForeground": "descriptionForeground",
  "ports.iconRunningProcessForeground": "charts.green",
  "profileBadge.background": "badge.background",
  "profileBadge.foreground": "badge.foreground",
  "settings.checkboxBackground": "checkbox.background",
  "settings.checkboxBorder": "checkbox.border",
  "settings.checkboxForeground": "checkbox.foreground",
  "settings.dropdownBackground": "dropdown.background",
  "settings.dropdownBorder": "dropdown.border",
  "settings.dropdownForeground": "dropdown.foreground",
  "settings.dropdownListBorder": "widget.border",
  "settings.focusedRowBackground": "list.hoverBackground",
  "settings.focusedRowBorder": "focusBorder",
  "settings.headerForeground": "foreground",
  "settings.headerBorder": "panel.border",
  "settings.modifiedItemIndicator": "focusBorder",
  "settings.numberInputBackground": "input.background",
  "settings.numberInputBorder": "input.border",
  "settings.numberInputForeground": "input.foreground",
  "settings.rowHoverBackground": "list.hoverBackground",
  "settings.sashBorder": "panel.border",
  "settings.textInputBackground": "input.background",
  "settings.textInputBorder": "input.border",
  "settings.textInputForeground": "input.foreground",
  "sideBar.background": "editor.background",
  "sideBar.border": "panel.border",
  "sideBar.dropBackground": "list.dropBackground",
  "sideBar.foreground": "foreground",
  "sideBarSectionHeader.background": "sideBar.background",
  "sideBarSectionHeader.border": "panel.border",
  "sideBarSectionHeader.foreground": "sideBar.foreground",
  "sideBarTitle.background": "sideBar.background",
  "sideBarTitle.foreground": "sideBar.foreground",
  "statusBar.background": "sideBar.background",
  "statusBar.border": "panel.border",
  "statusBar.foreground": "foreground",
  "statusBar.noFolderBackground": "statusBar.background",
  "statusBar.noFolderForeground": "statusBar.foreground",
  "statusBarItem.errorForeground": { dark: "#ffffff", light: "#ffffff" },
  "statusBarItem.hoverForeground": "statusBar.foreground",
  "statusBarItem.remoteBackground": "badge.background",
  "statusBarItem.remoteForeground": "badge.foreground",
  "statusBarItem.warningForeground": { dark: "#ffffff", light: "#ffffff" },
  "tab.activeBackground": "editor.background",
  "tab.activeBorder": "focusBorder",
  "tab.activeForeground": "foreground",
  "tab.border": "panel.border",
  "tab.hoverBackground": "tab.activeBackground",
  "tab.hoverForeground": "tab.activeForeground",
  "tab.inactiveBackground": "editorGroupHeader.tabsBackground",
  "tab.inactiveForeground": "descriptionForeground",
  "tab.lastPinnedBorder": "panel.border",
  "tab.unfocusedActiveBackground": "tab.activeBackground",
  "tab.unfocusedActiveForeground": "tab.activeForeground",
  "tab.unfocusedInactiveBackground": "tab.inactiveBackground",
  "tab.unfocusedInactiveForeground": "tab.inactiveForeground",
  "terminal.background": "panel.background",
  "terminal.border": "panel.border",
  "terminal.findMatchBackground": "editor.findMatchBackground",
  "terminal.findMatchHighlightBackground": "editor.findMatchHighlightBackground",
  "terminal.foreground": "foreground",
  "terminal.selectionBackground": "editor.selectionBackground",
  "terminalCursor.background": "panel.background",
  "terminalCursor.foreground": "editorCursor.foreground",
  "testing.iconErrored": "errorForeground",
  "testing.iconFailed": "errorForeground",
  "testing.iconPassed": "charts.green",
  "testing.iconQueued": "charts.yellow",
  "testing.iconSkipped": "descriptionForeground",
  "testing.iconUnset": "descriptionForeground",
  "testing.runAction": "charts.green",
  "titleBar.activeBackground": "sideBar.background",
  "titleBar.activeForeground": "foreground",
  "titleBar.border": "panel.border",
  "titleBar.inactiveBackground": "titleBar.activeBackground",
  "titleBar.inactiveForeground": "descriptionForeground",
  "walkThrough.embeddedEditorBackground": "textCodeBlock.background",
  "walkthrough.stepTitle.foreground": "foreground",
  "welcomePage.progress.background": "input.background",
  "welcomePage.progress.foreground": "textLink.foreground",
  "welcomePage.tileBackground": "editorWidget.background",
  "welcomePage.tileBorder": "widget.border",
  "welcomePage.tileHoverBackground": "list.hoverBackground",
  "window.activeBorder": "panel.border",
  "widget.border": "panel.border",
  "window.inactiveBorder": "panel.border",
  ...Object.fromEntries(["continue", "disconnect", "pause", "restart", "stepBack", "stepInto", "stepOut"].map((name) => [`debugIcon.${name}Foreground`, "debugIcon.stepOverForeground"])),
  "debugIcon.breakpointUnverifiedForeground": "debugIcon.breakpointDisabledForeground",
  "debugTokenExpression.error": "errorForeground",
  "debugTokenExpression.value": "foreground",
  "editorGutter.commentRangeForeground": "editorLineNumber.foreground",
  "gitDecoration.submoduleResourceForeground": "textLink.foreground",
  "keybindingTable.headerBackground": "list.hoverBackground",
  "keybindingTable.rowsBackground": "list.hoverBackground",
  "menubar.selectionBackground": "toolbar.hoverBackground",
  "menubar.selectionForeground": "foreground",
  "statusBarItem.activeBackground": "statusBarItem.hoverBackground",
  "statusBarItem.prominentForeground": "statusBar.foreground",
  "statusBarItem.prominentHoverBackground": "statusBarItem.hoverBackground",
};

/** Every colour there is, in a theme. */
export function pageColors(theme: ColorTheme): Record<string, string> {
  const current = StandaloneServices.get(IStandaloneThemeService).getColorTheme();
  const colors: Record<string, string> = {};
  for (const { id } of Registry.as<IColorRegistry>(Extensions.ColorContribution).getColors()) {
    const color = current.getColor(id);
    if (color) colors[id] = color.toString();
  }
  const slot = slotOf(theme);
  for (const [name, color] of Object.entries(ansiTheme(slot))) colors[`terminal.ansi${name[0]!.toUpperCase()}${name.slice(1)}`] = color;
  Object.assign(colors, allColors(theme));
  const find = (id: string, depth = 0): string | undefined => {
    if (colors[id]) return colors[id];
    const other = OTHERWISE[id];
    if (!other || depth > 5) return undefined;
    return typeof other === "object" ? other[slot] : find(other, depth + 1);
  };
  for (const id of Object.keys(OTHERWISE)) {
    const color = find(id);
    if (color) colors[id] = color;
  }
  return colors;
}

/** "editor.background" is `--vscode-editor-background`. */
export const variableOf = (id: string): string => `--vscode-${id.replace(/\./g, "-")}`;

export interface PageTheme {
  /** VS Code's class for the kind: `vscode-dark`. */
  kind: "vscode-light" | "vscode-dark" | "vscode-high-contrast" | "vscode-high-contrast-light";
  id: string;
  name: string;
  variables: Record<string, string>;
}

const KINDS = { light: "vscode-light", dark: "vscode-dark", hcDark: "vscode-high-contrast", hcLight: "vscode-high-contrast-light" } as const;

/** How pages look now. */
export const pageTheme = computed((): PageTheme => {
  const theme = activeTheme.value;
  void configuration.version.value;
  const root = getComputedStyle(document.documentElement);
  const variables: Record<string, string> = {
    "--vscode-font-family": root.getPropertyValue("--tc-font-ui").trim() || "system-ui, sans-serif",
    "--vscode-font-size": "13px",
    "--vscode-font-weight": "normal",
    "--vscode-editor-font-family": settingValue<string>("editor.fontFamily", "") || "monospace",
    "--vscode-editor-font-size": `${settingValue("editor.fontSize", 13)}px`,
    "--vscode-editor-font-weight": String(settingValue<string | number>("editor.fontWeight", "normal")),
  };
  for (const [id, color] of Object.entries(pageColors(theme))) variables[variableOf(id)] = color;
  return { kind: KINDS[theme.type], id: theme.id, name: theme.label, variables };
});
