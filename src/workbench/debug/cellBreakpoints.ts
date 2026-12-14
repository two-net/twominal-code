// Breakpoints in the cells of notebooks (SRS WB-13, EXT-15). A cell has an
// address only while its notebook is open, so its breakpoints are there no
// longer than it.

import { effect, untracked } from "@preact/signals";
import { t } from "../../base/l10n";
import { basename, dirname } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { CELL_SCHEME, type Cell } from "../notebook/notebookModel";
import { notebooks } from "../notebook/notebooks";
import type { BreakpointModel } from "./breakpoints";

const PREFIX = `${CELL_SCHEME}:`;
export const isCell = (path: string): boolean => path.startsWith(PREFIX);

const codeCells = (): { cell: Cell; name: string }[] => notebooks.all.value.flatMap((notebook) => notebook.cells.value.flatMap((cell, i) => (cell.isCode ? [{ cell, name: t("{0} (Cell {1})", notebook.name.value, i + 1) }] : [])));
export const cellTexts = (): monaco.editor.ITextModel[] => codeCells().map(({ cell }) => cell.model);

/** What to call the place of a breakpoint: the file's name, and the folder that it is in. */
export function describePlace(path: string): { name: string; folder: string } {
  if (!isCell(path)) return { name: basename(path), folder: dirname(path) };
  const uri = monaco.Uri.parse(path);
  return { name: codeCells().find(({ cell }) => cell.uri.toString() === path)?.name ?? basename(uri.path), folder: dirname(uri.path) };
}

/** Lets go of breakpoints whose cells are gone. */
export function followCells(breakpoints: BreakpointModel): void {
  effect(() => {
    const there = new Set(codeCells().map(({ cell }) => cell.uri.toString()));
    untracked(() => {
      const gone = breakpoints.source.peek().filter(({ path }) => isCell(path) && !there.has(path));
      if (gone.length) breakpoints.remove(gone);
    });
  });
}
