// From a theme's colours to the workbench's: the CSS variables that
// workbench.css uses, and the colours of editor decorations.

import { Color } from "monaco-editor/base/common/color";
import { Registry } from "monaco-editor/platform/registry/common/platform";
import { Extensions, type ColorSource, type IColorRegistry } from "monaco-editor/platform/theme/common/colorUtils";
import { list, t } from "../../base/l10n";
import { contrastRatio, over, slotOf, withAlpha, type ColorTheme } from "./colorTheme";
import { contributedColors } from "./contributedColors";
import { twominalDark } from "./twominalDark";
import { twominalLight } from "./twominalLight";

/** The shipped theme for a theme's slot: it has every colour the workbench needs. */
export const shippedFor = (theme: ColorTheme): ColorTheme => (slotOf(theme) === "dark" ? twominalDark : twominalLight);

/**
 * Each CSS variable's VS Code colour, and then those to use instead when a
 * theme leaves it out. If it has none of them, the shipped theme's applies.
 */
export const WORKBENCH_COLORS: Readonly<Record<string, readonly string[]>> = {
  "--wb-fg": ["foreground", "editor.foreground"],
  "--wb-fg-muted": ["descriptionForeground"],
  "--wb-border": ["panel.border", "sideBar.border", "editorGroup.border"],
  "--wb-accent": ["textLink.foreground", "activityBar.activeBorder", "focusBorder"],
  "--wb-focus": ["focusBorder"],
  "--wb-highlight": ["list.highlightForeground"],
  "--wb-error": ["errorForeground"],
  "--wb-warning": ["list.warningForeground", "editorWarning.foreground"],
  "--wb-info": ["editorInfo.foreground"],
  "--wb-editor-bg": ["editor.background"],
  "--wb-sidebar-bg": ["sideBar.background", "editor.background"],
  "--wb-titlebar-bg": ["titleBar.activeBackground", "activityBar.background", "sideBar.background", "editor.background"],
  "--wb-titlebar-fg": ["titleBar.activeForeground", "foreground", "editor.foreground"],
  "--wb-titlebar-inactive-bg": ["titleBar.inactiveBackground", "titleBar.activeBackground", "activityBar.background", "sideBar.background", "editor.background"],
  "--wb-titlebar-inactive-fg": ["titleBar.inactiveForeground", "titleBar.activeForeground", "foreground", "editor.foreground"],
  "--wb-titlebar-border": ["titleBar.border", "panel.border", "sideBar.border", "editorGroup.border"],
  "--wb-commandcenter-bg": ["commandCenter.background"],
  "--wb-commandcenter-fg": ["commandCenter.foreground", "titleBar.activeForeground", "foreground", "editor.foreground"],
  "--wb-commandcenter-border": ["commandCenter.border"],
  "--wb-activitybar-bg": ["activityBar.background", "sideBar.background", "editor.background"],
  "--wb-activitybar-fg": ["activityBar.inactiveForeground", "activityBar.foreground"],
  "--wb-activitybar-active-fg": ["activityBar.foreground", "foreground"],
  "--wb-panel-bg": ["panel.background", "editor.background"],
  "--wb-tab-bg": ["tab.inactiveBackground", "editorGroupHeader.tabsBackground"],
  "--wb-tab-active-bg": ["tab.activeBackground", "editor.background"],
  "--wb-list-hover": ["list.hoverBackground"],
  "--wb-list-inactive": ["list.inactiveSelectionBackground"],
  "--wb-list-active": ["list.activeSelectionBackground"],
  "--wb-input-bg": ["input.background"],
  "--wb-input-border": ["input.border", "dropdown.border"],
  "--wb-placeholder": ["input.placeholderForeground"],
  "--wb-button-bg": ["button.background"],
  "--wb-button-fg": ["button.foreground"],
  "--wb-button-hover": ["button.hoverBackground", "button.background"],
  "--wb-widget-bg": ["editorWidget.background"],
  "--wb-widget-shadow": ["widget.shadow"],
  "--wb-statusbar-bg": ["statusBar.background"],
  "--wb-statusbar-fg": ["statusBar.foreground"],
  "--wb-statusbar-hover": ["statusBarItem.hoverBackground"],
  "--wb-statusbar-warning-bg": ["statusBarItem.warningBackground"],
  "--wb-statusbar-error-bg": ["statusBarItem.errorBackground"],
  "--wb-statusbar-prominent-bg": ["statusBarItem.prominentBackground"],
  "--wb-statusbar-debugging-bg": ["statusBar.debuggingBackground"],
  "--wb-statusbar-debugging-fg": ["statusBar.debuggingForeground", "statusBar.foreground"],
  "--wb-match-bg": ["editor.findMatchHighlightBackground"],
  "--wb-replace-removed-bg": ["diffEditor.removedTextBackground"],
  "--wb-replace-inserted-bg": ["diffEditor.insertedTextBackground"],
  "--wb-git-added": ["gitDecoration.addedResourceForeground"],
  "--wb-git-modified": ["gitDecoration.modifiedResourceForeground"],
  "--wb-git-deleted": ["gitDecoration.deletedResourceForeground"],
  "--wb-git-renamed": ["gitDecoration.renamedResourceForeground"],
  "--wb-git-untracked": ["gitDecoration.untrackedResourceForeground"],
  "--wb-git-ignored": ["gitDecoration.ignoredResourceForeground"],
  "--wb-git-stageModified": ["gitDecoration.stageModifiedResourceForeground", "gitDecoration.modifiedResourceForeground"],
  "--wb-git-stageDeleted": ["gitDecoration.stageDeletedResourceForeground", "gitDecoration.deletedResourceForeground"],
  "--wb-git-conflicting": ["gitDecoration.conflictingResourceForeground"],
  "--wb-graph-ref": ["scmGraph.historyItemRefColor", "charts.blue"],
  "--wb-graph-remote": ["scmGraph.historyItemRemoteRefColor", "charts.purple"],
  "--wb-graph-1": ["scmGraph.foreground1"],
  "--wb-graph-2": ["scmGraph.foreground2"],
  "--wb-graph-3": ["scmGraph.foreground3"],
  "--wb-graph-4": ["scmGraph.foreground4"],
  "--wb-graph-5": ["scmGraph.foreground5"],
  "--wb-gutter-added": ["editorGutter.addedBackground"],
  "--wb-gutter-modified": ["editorGutter.modifiedBackground"],
  "--wb-gutter-deleted": ["editorGutter.deletedBackground"],
  "--wb-test-passed": ["testing.iconPassed", "terminal.ansiGreen", "gitDecoration.addedResourceForeground"],
  "--wb-test-failed": ["testing.iconFailed", "errorForeground"],
  "--wb-test-queued": ["testing.iconQueued", "charts.yellow", "gitDecoration.modifiedResourceForeground"],
  "--wb-cell-bg": ["notebook.cellEditorBackground", "sideBar.background", "editor.background"],
  "--wb-cell-border": ["notebook.cellBorderColor", "panel.border", "editorGroup.border"],
  "--wb-cell-focus": ["notebook.focusedCellBorder", "focusBorder"],
  "--wb-cell-selected": ["notebook.selectedCellBackground", "list.inactiveSelectionBackground"],
  "--wb-cell-succeeded": ["notebookStatusSuccessIcon.foreground", "testing.iconPassed", "terminal.ansiGreen", "gitDecoration.addedResourceForeground"],
  "--wb-cell-failed": ["notebookStatusErrorIcon.foreground", "errorForeground"],
  "--wb-debug-breakpoint": ["debugIcon.breakpointForeground"],
  "--wb-debug-breakpoint-disabled": ["debugIcon.breakpointDisabledForeground"],
  "--wb-debug-stackframe": ["debugIcon.breakpointCurrentStackframeForeground"],
  "--wb-debug-stackframe-focused": ["debugIcon.breakpointStackframeForeground"],
  "--wb-debug-frame-line": ["editor.stackFrameHighlightBackground"],
  "--wb-debug-focused-line": ["editor.focusedStackFrameHighlightBackground"],
  "--wb-debug-inline": ["editor.inlineValuesForeground"],
  "--wb-debug-inline-bg": ["editor.inlineValuesBackground"],
  "--wb-debug-start": ["debugIcon.startForeground"],
  "--wb-debug-step": ["debugIcon.stepOverForeground"],
  "--wb-debug-stop": ["debugIcon.stopForeground"],
  "--wb-debug-name": ["debugTokenExpression.name"],
  "--wb-debug-string": ["debugTokenExpression.string"],
  "--wb-debug-number": ["debugTokenExpression.number"],
  "--wb-debug-boolean": ["debugTokenExpression.boolean"],
};

/** The first of `ids` the theme has, or else the shipped theme. */
export function resolveColor(theme: ColorTheme, ...ids: readonly string[]): string {
  for (const colors of [theme.colors, shippedFor(theme).colors]) {
    for (const id of ids) if (colors[id]) return colors[id];
  }
  throw new Error(t("No theme has the colour {0}.", list(ids, "disjunction")));
}

/** Every colour that the theme, an extension, or else the shipped theme has, for what an extension names. */
export const allColors = (theme: ColorTheme): Record<string, string> => {
  const shipped = shippedFor(theme);
  return { ...shipped.colors, ...contributedColors(theme, shipped), ...theme.colors };
};

/**
 * Those, and VS Code's own for what none of them has, such as the two sides
 * of a merge conflict. For CSS, as some of these are not hex colours.
 */
export function namedColors(theme: ColorTheme): Record<string, string> {
  const colors = allColors(theme);
  const registry = Registry.as<IColorRegistry>(Extensions.ColorContribution);
  const source: ColorSource = {
    type: theme.type,
    defines: (id) => id in colors,
    getColor: (id) => (colors[id] ? Color.fromHex(colors[id]) : registry.resolveDefaultColor(id, source)),
  };
  const result = { ...colors };
  for (const { id } of registry.getColors()) {
    const color = colors[id] ? undefined : source.getColor(id);
    if (color) result[id] = color.toString();
  }
  return result;
}

/** What text needs (SRS TH-5). */
const READABLE = 4.5;

/**
 * What is written on each colour of the Graph, as the name of a branch on its
 * badge, by the colour's variable with `-fg`: the side bar's background or its
 * text, whichever reads better, and black or white where neither reaches
 * 4.5:1. One of those two always does.
 */
export function textOnGraph(theme: ColorTheme): Record<string, string> {
  const color = (name: string) => resolveColor(theme, ...WORKBENCH_COLORS[name]!);
  const under = color("--wb-sidebar-bg").slice(0, 7);
  const result: Record<string, string> = {};
  for (const name of Object.keys(WORKBENCH_COLORS).filter((one) => one.startsWith("--wb-graph-"))) {
    const background = over(color(name), under);
    const ratio = (text: string) => contrastRatio(over(text, background), background);
    const best = (choices: string[]) => choices.reduce((most, one) => (ratio(one) > ratio(most) ? one : most));
    const ours = best([under, color("--wb-fg")]);
    result[`${name}-fg`] = ratio(ours) >= READABLE ? ours : best(["#000000", "#ffffff"]);
  }
  return result;
}

function variables(theme: ColorTheme): string {
  const own = Object.entries(WORKBENCH_COLORS).map(([name, ids]) => [name, resolveColor(theme, ...ids)]);
  return [...own, ...Object.entries(textOnGraph(theme))].map(([name, value]) => `  ${name}: ${value};`).join("\n");
}

/**
 * The variables for both appearances. The browser picks between them, so
 * everything in the window changes at once.
 */
export function themeCss(light: ColorTheme, dark: ColorTheme): string {
  return `:root {\n${variables(light)}\n}\n@media (prefers-color-scheme: dark) {\n:root {\n${variables(dark)}\n}\n}\n`;
}

/**
 * The theme's colours for the editor, with those of the workbench's own
 * decorations added. Monaco has no defaults for these, as VS Code has.
 */
export function editorColors(theme: ColorTheme): Record<string, string> {
  const added: Record<string, string> = {};
  for (const id of ["debugIcon.breakpointForeground", "editorGutter.addedBackground", "editorGutter.modifiedBackground", "editorGutter.deletedBackground"]) {
    added[id] = resolveColor(theme, id);
  }
  // As in VS Code: the overview ruler shows the gutter's colour at 60%.
  for (const kind of ["added", "modified", "deleted"]) {
    const gutter = added[`editorGutter.${kind}Background`];
    added[`editorOverviewRuler.${kind}Foreground`] = withAlpha(gutter, 0.6);
    added[`minimapGutter.${kind}Background`] = gutter;
  }
  return { ...added, ...contributedColors(theme, shippedFor(theme)), ...theme.colors };
}
