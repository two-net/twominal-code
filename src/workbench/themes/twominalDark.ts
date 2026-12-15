// Twominal Dark, the shipped dark theme: the colours of VS Code's Dark 2026,
// with its blue accent made green. The button is #63b946; white reaches only
// 2.45:1 on it, so its text is the editor's background. Every other accent
// colour keeps its own step from the button, but links and list highlights
// are a little darker (0.06 in OKLCH lightness). Colours that fall below 4.5:1
// here are made lighter (SRS TH-5; see themes.test.ts). Status bar items are
// written in the status bar's own text colour, so theirs are mixed into its
// background.

import { t } from "../../base/l10n";
import type { ColorTheme } from "./colorTheme";
import { syntaxColors } from "./syntax";

const FG = "#bfbfbf";
const MUTED = "#a9a9a9";
const EDITOR = "#121314";
const CHROME = "#191a1b";
const WIDGET = "#202122";
const BORDER = "#2a2b2c";
/** The accent: buttons, badges. */
const GREEN = "#63b946";
/** The accent as text. */
const LINK = "#72ce53";
/** The accent as a line: the focus ring. */
const FOCUS = "#77d557b3";

export const twominalDark: ColorTheme = {
  id: "Twominal Dark",
  label: t("Twominal Dark"),
  type: "dark",
  colors: {
    foreground: FG,
    descriptionForeground: MUTED,
    errorForeground: "#f48771",
    focusBorder: FOCUS,
    "textLink.foreground": LINK,
    "textLink.activeForeground": "#7bd260",
    "textBlockQuote.background": "#242526",
    "textBlockQuote.border": BORDER,
    "widget.shadow": "#0000005c",
    "progressBar.background": "#878889",

    "editor.background": EDITOR,
    "editor.foreground": "#bbbebf",
    "editor.lineHighlightBackground": "#242526",
    "editor.lineHighlightBorder": "#282828",
    "editor.selectionBackground": "#5fa14a88",
    "editor.inactiveSelectionBackground": "#5fa14a3b",
    "editor.findMatchHighlightBackground": "#5fa14a4e",
    "editor.stackFrameHighlightBackground": "#ffff0033",
    "editor.focusedStackFrameHighlightBackground": "#7abd7a4d",
    "editorCursor.foreground": "#bbbebf",
    "editorLineNumber.foreground": "#858889",
    "editorLineNumber.activeForeground": "#bbbebf",
    "editorGutter.background": EDITOR,
    "editorGutter.addedBackground": "#72c892",
    "editorGutter.modifiedBackground": "#0078d4",
    "editorGutter.deletedBackground": "#f28772",
    "editorOverviewRuler.rangeHighlightForeground": "#77d55799",
    "editorWidget.background": WIDGET,
    "editorWidget.foreground": FG,
    "editorWidget.border": BORDER,
    "editorInfo.foreground": "#59a4f9",
    "minimap.background": EDITOR,
    "diffEditor.removedTextBackground": "#f470674d",
    "diffEditor.insertedTextBackground": "#57ab5a4d",

    "activityBar.background": CHROME,
    "activityBar.foreground": FG,
    "activityBar.inactiveForeground": "#8c8c8c",
    "activityBar.activeBorder": FG,
    "sideBar.background": CHROME,
    "sideBar.border": BORDER,
    "panel.background": CHROME,
    "panel.border": BORDER,
    "tab.activeBackground": EDITOR,
    "tab.inactiveBackground": CHROME,
    "statusBar.background": CHROME,
    "statusBar.foreground": "#8c8c8c",
    "statusBar.debuggingBackground": GREEN,
    "statusBar.debuggingForeground": EDITOR,
    "statusBarItem.hoverBackground": "#323233",
    "statusBarItem.warningBackground": "#282619",
    "statusBarItem.errorBackground": "#2c2322",
    "statusBarItem.prominentBackground": "#20281f",

    "list.hoverBackground": "#ffffff14",
    "list.activeSelectionBackground": "#ffffff22",
    "list.activeSelectionForeground": "#ededed",
    "list.activeSelectionIconForeground": "#ffffff",
    "list.inactiveSelectionBackground": "#2c2d2e",
    "list.highlightForeground": LINK,
    "list.focusHighlightForeground": LINK,
    "list.warningForeground": "#e5ba7d",

    "input.background": CHROME,
    "input.foreground": FG,
    "input.border": "#333536",
    "input.placeholderForeground": "#555555",
    "dropdown.background": CHROME,
    "dropdown.foreground": FG,
    "dropdown.border": "#333536",
    "button.background": GREEN,
    "button.foreground": EDITOR,
    "button.hoverBackground": "#66bc48",
    "badge.background": "#6bbb51",
    "badge.foreground": EDITOR,
    "scrollbarSlider.background": "#a8a9aa85",
    "scrollbarSlider.hoverBackground": "#a8a9aa90",
    "scrollbarSlider.activeBackground": "#a8a9aa9c",

    "terminal.selectionBackground": "#77d55723",
    "terminal.findMatchBackground": "#5fa14a58",
    "terminal.findMatchHighlightBackground": "#5fa14a4e",

    "notebook.cellEditorBackground": CHROME,
    "notebook.cellBorderColor": "#2c2d2e",
    "notebook.focusedCellBorder": FOCUS,
    "notebook.selectedCellBackground": "#2c2d2e",
    "notebookStatusSuccessIcon.foreground": "#89d185",
    "notebookStatusErrorIcon.foreground": "#f48771",
    "testing.iconPassed": "#73c991",
    "testing.iconFailed": "#f88070",
    "testing.iconQueued": "#e5ba7d",
    "gitDecoration.addedResourceForeground": "#73c991",
    "gitDecoration.modifiedResourceForeground": "#e5ba7d",
    "gitDecoration.deletedResourceForeground": "#f48771",
    "gitDecoration.renamedResourceForeground": "#73c991",
    "gitDecoration.untrackedResourceForeground": "#73c991",
    "gitDecoration.ignoredResourceForeground": "#8c8c8c",
    "gitDecoration.stageModifiedResourceForeground": "#e5ba7d",
    "gitDecoration.stageDeletedResourceForeground": "#f48771",
    "gitDecoration.conflictingResourceForeground": "#f48771",

    "editor.inlineValuesForeground": "#ffffff80",
    "editor.inlineValuesBackground": "#ffc80033",
    "debugIcon.breakpointForeground": "#e51400",
    "debugIcon.breakpointDisabledForeground": "#848484",
    "debugIcon.breakpointCurrentStackframeForeground": "#ffcc00",
    "debugIcon.breakpointStackframeForeground": "#89d185",
    "debugIcon.startForeground": "#89d185",
    "debugIcon.stepOverForeground": "#75beff",
    "debugIcon.stopForeground": "#f48771",
    "debugTokenExpression.name": "#cc8cc6",
    "debugTokenExpression.string": "#d09379",
    "debugTokenExpression.number": "#b5cea8",
    "debugTokenExpression.boolean": "#61a7e2",
  },
  semanticHighlighting: true,
  tokenColors: syntaxColors({
    text: "#bbbebf",
    comment: "#8b949e",
    string: "#a5d6ff",
    escape: "#d7ba7d",
    regexp: "#a5d6ff",
    number: "#b5cea8",
    constant: "#569cd6",
    named: "#79c0ff",
    keyword: "#ff7b72",
    control: "#c586c0",
    type: "#4ec9b0",
    function: "#d2a8ff",
    variable: "#ffa657",
    tag: "#7ee787",
    bracket: "#8b8b8b",
    attribute: "#9cdcfe",
    key: "#9cdcfe",
    selector: "#d7ba7d",
    link: "#a5d6ff",
    inserted: "#7ee787",
    deleted: "#ffa198",
    changed: "#ffa657",
    invalid: "#ffa198",
  }),
  rules: [
    { token: "invalid", foreground: "f6504f" },
    { token: "variable.predefined", foreground: "758bc0" },
    { token: "comment", foreground: "6e965d" },
    { token: "regexp", foreground: "bc75a0" },
    { token: "annotation", foreground: "d06f6e" },
    { token: "delimiter.html", foreground: "8b8b8b" },
    { token: "delimiter.xml", foreground: "8b8b8b" },
    { token: "tag.id.pug", foreground: "6c8dba" },
    { token: "tag.class.pug", foreground: "6c8dba" },
    { token: "string.sql", foreground: "ff4443" },
    { token: "operator.sql", foreground: "7c8e9e" },
  ],
};
