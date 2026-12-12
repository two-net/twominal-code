// Vim-style keys for what the editor and the workbench add to Vim (SRS
// VIM-8). They follow Neovim's defaults (`gr…`, `K`, `]d`), with the usual
// `gd`, and run the commands that the rest of the workbench runs, so language
// support from extensions is reached by the same keys.

import type { KeymapSource, MappedCommand } from "./keymap";

export const NEXT_CHANGE = "twominal.vim.nextChange";
export const PREVIOUS_CHANGE = "twominal.vim.previousChange";

const run = (command: string): MappedCommand => ({ command });
const workbench = (name: string) => run(`workbench.action.${name}`);

/** Window commands work with Ctrl still held for the second key, too. */
function windowKeys(commands: Record<string, MappedCommand>): Record<string, MappedCommand> {
  const keys: Record<string, MappedCommand> = {};
  for (const [key, command] of Object.entries(commands)) {
    keys[`<C-w>${key}`] = command;
    if (/^[a-z]$/.test(key)) keys[`<C-w><C-${key}>`] = command;
  }
  return keys;
}

const inspect = {
  K: run("editor.action.showHover"),
  gh: run("editor.action.showHover"),
  gra: run("editor.action.quickFix"),
};

export const defaultKeymap: KeymapSource = {
  normal: {
    ...inspect,
    gd: run("editor.action.revealDefinition"),
    gD: run("editor.action.revealDeclaration"),
    grr: run("editor.action.goToReferences"),
    gri: run("editor.action.goToImplementation"),
    grt: run("editor.action.goToTypeDefinition"),
    grn: run("editor.action.rename"),
    gO: workbench("gotoSymbol"),
    "]d": run("editor.action.marker.next"),
    "[d": run("editor.action.marker.prev"),
    "]c": run(NEXT_CHANGE),
    "[c": run(PREVIOUS_CHANGE),
    za: run("editor.toggleFold"),
    zo: run("editor.unfold"),
    zc: run("editor.fold"),
    zA: run("editor.toggleFoldRecursively"),
    zO: run("editor.unfoldRecursively"),
    zC: run("editor.foldRecursively"),
    zR: run("editor.unfoldAll"),
    zM: run("editor.foldAll"),
    ZZ: ":x<CR>",
    ZQ: ":q!<CR>",
    gt: workbench("nextEditorInGroup"),
    gT: workbench("previousEditorInGroup"),
    "<C-o>": workbench("navigateBack"),
    "<C-i>": workbench("navigateForward"),
    "<Tab>": workbench("navigateForward"),
    ...windowKeys({
      s: workbench("splitEditorDown"),
      S: workbench("splitEditorDown"),
      v: workbench("splitEditorRight"),
      h: workbench("focusLeftGroup"),
      j: workbench("focusBelowGroup"),
      k: workbench("focusAboveGroup"),
      l: workbench("focusRightGroup"),
      "<Left>": workbench("focusLeftGroup"),
      "<Down>": workbench("focusBelowGroup"),
      "<Up>": workbench("focusAboveGroup"),
      "<Right>": workbench("focusRightGroup"),
      w: workbench("focusNextGroup"),
      W: workbench("focusPreviousGroup"),
      H: workbench("moveEditorToLeftGroup"),
      J: workbench("moveEditorToBelowGroup"),
      K: workbench("moveEditorToAboveGroup"),
      L: workbench("moveEditorToRightGroup"),
      c: workbench("closeGroup"),
      q: workbench("closeActiveEditor"),
      o: workbench("joinAllGroups"),
      "=": workbench("evenEditorWidths"),
    }),
  },
  visual: inspect,
};
