// From one change to the next: in a file against what it was before, or
// between the sides of a comparison. And how comparisons are shown: these
// are in their title bar, as in VS Code.

import { t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { activateGiven } from "../editor/editorArgs";
import { editors } from "../editor/editors";
import { registerDefaultKeybindings } from "../keybindings/defaults";
import { registerMenuItems } from "../menus";
import { adjacentChange } from "./quickDiff";

const NEXT_CHANGE = "workbench.action.editor.nextChange";
const PREVIOUS_CHANGE = "workbench.action.editor.previousChange";

/** The commands in the title bar of a comparison. */
const COMPARISON = {
  previous: "workbench.action.compareEditor.previousChange",
  next: "workbench.action.compareEditor.nextChange",
  whitespace: "toggle.diff.ignoreTrimWhitespace",
  unchanged: "diffEditor.toggleCollapseUnchangedRegions",
  inline: "toggle.diff.renderSideBySide",
};
const COMPARES = "textCompareEditorActive && notebookDiff != 'cells'";

function goToChange(forward: boolean): void {
  const editor = editors.activeCodeEditor();
  const diff = monaco.editor.getDiffEditors().find((d) => d.getModifiedEditor() === editor || d.getOriginalEditor() === editor);
  if (diff) {
    diff.goToDiff(forward ? "next" : "previous");
    return;
  }
  const model = editor?.getModel();
  const position = editor?.getPosition();
  if (!editor || !model || !position) return;
  const line = adjacentChange(model, position.lineNumber, forward);
  if (line === undefined) return;
  editor.setPosition({ lineNumber: line, column: Math.max(1, model.getLineFirstNonWhitespaceColumn(line)) });
  editor.revealLineInCenterIfOutsideViewport(line);
}

function registerComparisonCommands(): void {
  const category = t("Compare");
  const precondition = "textCompareEditorActive";
  const go = (forward: boolean) => (...args: unknown[]) => {
    activateGiven(args);
    goToChange(forward);
  };
  const toggle = (setting: string) => () => configuration.update(setting, !configuration.get<boolean>(setting));
  // The palette has these two for every editor.
  registerCommand({ id: COMPARISON.previous, title: t("Previous Change"), icon: "arrow-up", f1: false, run: go(false) });
  registerCommand({ id: COMPARISON.next, title: t("Next Change"), icon: "arrow-down", f1: false, run: go(true) });
  registerCommand({ id: COMPARISON.whitespace, title: t("Show Leading/Trailing Whitespace Differences"), category, icon: "whitespace", precondition, run: toggle("diffEditor.ignoreTrimWhitespace") });
  registerCommand({ id: COMPARISON.unchanged, title: t("Collapse Unchanged Regions"), category, icon: "map", precondition, run: toggle("diffEditor.hideUnchangedRegions.enabled") });
  registerCommand({ id: COMPARISON.inline, title: t("Inline View"), category, precondition, run: toggle("diffEditor.renderSideBySide") });
  registerMenuItems("editor/title", [
    { command: COMPARISON.previous, when: COMPARES, group: "navigation", order: 10 },
    { command: COMPARISON.next, when: COMPARES, group: "navigation", order: 11 },
    { command: COMPARISON.whitespace, when: COMPARES, toggled: "!config.diffEditor.ignoreTrimWhitespace", group: "navigation", order: 20 },
    { command: COMPARISON.unchanged, when: COMPARES, toggled: "config.diffEditor.hideUnchangedRegions.enabled", group: "navigation", order: 22 },
    { command: COMPARISON.inline, when: COMPARES, toggled: "!config.diffEditor.renderSideBySide", group: "1_diff", order: 10 },
  ]);
}

export function registerChangeCommands(): void {
  registerCommand({ id: NEXT_CHANGE, title: t("Go to Next Change"), category: t("Source Control"), run: () => goToChange(true) });
  registerCommand({ id: PREVIOUS_CHANGE, title: t("Go to Previous Change"), category: t("Source Control"), run: () => goToChange(false) });
  // An agent's changes have the same keys, where there are some.
  registerDefaultKeybindings([
    { command: NEXT_CHANGE, key: "alt+f5", when: "editorTextFocus && !twominal.agents.changesInEditor" },
    { command: PREVIOUS_CHANGE, key: "shift+alt+f5", when: "editorTextFocus && !twominal.agents.changesInEditor" },
  ]);
  registerComparisonCommands();
}
