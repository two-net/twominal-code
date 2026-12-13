// Between the API's values of notebooks and what travels to the window
// (SRS EXT-15).

import type * as vscode from "vscode";
import type { CellContent, NotebookContent, NotebookEditData, Output, OutputItem, Summary } from "../protocol/notebooks";
import { NotebookEdit, NotebookRange } from "./api/basics";
import { NotebookCellData, NotebookCellOutput, NotebookCellOutputItem } from "./api/objects";

/** The outputs that an extension has, whoever made them, by their ids. */
export const idOf = (output: vscode.NotebookCellOutput): string => (output as NotebookCellOutput).id;

export const fromItem = ({ mime, data }: vscode.NotebookCellOutputItem): OutputItem => ({ mime, data });
export const fromOutput = (output: vscode.NotebookCellOutput): Output => {
  if (!output || !Array.isArray(output.items)) throw new Error("Illegal argument: an output has to have items");
  return { id: idOf(output) ?? crypto.randomUUID(), items: output.items.map(fromItem), metadata: output.metadata };
};
export function toOutput({ id, items, metadata }: Output): NotebookCellOutput {
  const output = new NotebookCellOutput(
    items.map(({ mime, data }) => new NotebookCellOutputItem(data, mime)),
    metadata,
  );
  return Object.assign(output, { id });
}

const fromSummary = (summary: vscode.NotebookCellExecutionSummary | undefined): Summary | undefined => summary && { executionOrder: summary.executionOrder, success: summary.success, timing: summary.timing && { startTime: summary.timing.startTime, endTime: summary.timing.endTime } };

export const fromCell = ({ kind, value, languageId, metadata, outputs, executionSummary }: vscode.NotebookCellData): CellContent => ({ kind, text: String(value ?? ""), language: languageId, metadata, outputs: (outputs ?? []).map(fromOutput), summary: fromSummary(executionSummary) });
function toCell({ kind, text, language, metadata, outputs, summary }: CellContent): vscode.NotebookCellData {
  return Object.assign(new NotebookCellData(kind, text, language), { metadata, outputs: outputs.map(toOutput), executionSummary: summary });
}

export function fromNotebook(data: vscode.NotebookData): NotebookContent {
  if (!data || !Array.isArray(data.cells)) throw new Error("The serializer gave no notebook.");
  return { cells: data.cells.map(fromCell), metadata: data.metadata };
}

export function fromNotebookEdit({ range, newCells, newCellMetadata, newNotebookMetadata }: vscode.NotebookEdit): NotebookEditData {
  if (newCellMetadata) return { kind: "cellMetadata", index: range.start, metadata: newCellMetadata };
  if (newNotebookMetadata) return { kind: "metadata", metadata: newNotebookMetadata };
  return { kind: "cells", start: range.start, remove: range.end - range.start, cells: newCells.map(fromCell) };
}
export function toNotebookEdit(edit: NotebookEditData): vscode.NotebookEdit {
  if (edit.kind === "cellMetadata") return NotebookEdit.updateCellMetadata(edit.index, edit.metadata);
  if (edit.kind === "metadata") return NotebookEdit.updateNotebookMetadata(edit.metadata);
  return new NotebookEdit(new NotebookRange(edit.start, edit.start + edit.remove), edit.cells.map(toCell));
}
