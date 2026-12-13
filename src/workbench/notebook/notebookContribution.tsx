// Notebooks as a part of the window (SRS EXT-15): their editor, and what
// was chosen for them before.

import { setNotebookOf } from "../../editor-core/languageFeatures";
import { startKernels } from "./kernels";
import { startNotebookCommands } from "./notebookCommands";
import { startNotebookDiff } from "./NotebookDiffPage";
import { startNotebookInputs } from "./notebookInput";
import { CELL_SCHEME } from "./notebookModel";
import { notebooks } from "./notebooks";
import { registerNotebookSettings } from "./notebookSettings";
import { startRenderers } from "./renderers";

export function startNotebooks(): void {
  registerNotebookSettings();
  startKernels();
  startRenderers();
  startNotebookInputs();
  startNotebookCommands();
  startNotebookDiff();
  // What an extension knows about `{ notebookType, pattern }` is about the notebook of a cell.
  setNotebookOf((uri) => {
    const notebook = uri.scheme === CELL_SCHEME ? notebooks.all.peek().find(({ cells }) => cells.peek().some((cell) => cell.uri.toString() === uri.toString())) : undefined;
    return notebook && { uri: notebook.resource, type: notebook.type };
  });
}
