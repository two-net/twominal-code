// From one change to the next: in a file against what it was before, or
// between the sides of a comparison.

import { t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import { registerCommand } from "../commands";
import { editors } from "../editor/editors";
import { registerDefaultKeybindings } from "../keybindings/defaults";
import { adjacentChange } from "./quickDiff";

const NEXT_CHANGE = "workbench.action.editor.nextChange";
const PREVIOUS_CHANGE = "workbench.action.editor.previousChange";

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

export function registerChangeCommands(): void {
  registerCommand({ id: NEXT_CHANGE, title: t("Go to Next Change"), category: t("Source Control"), run: () => goToChange(true) });
  registerCommand({ id: PREVIOUS_CHANGE, title: t("Go to Previous Change"), category: t("Source Control"), run: () => goToChange(false) });
  // An agent's changes have the same keys, where there are some.
  registerDefaultKeybindings([
    { command: NEXT_CHANGE, key: "alt+f5", when: "editorTextFocus && !twominal.agents.changesInEditor" },
    { command: PREVIOUS_CHANGE, key: "shift+alt+f5", when: "editorTextFocus && !twominal.agents.changesInEditor" },
  ]);
}
