// The settings of notebooks (SRS EXT-15), with VS Code's names.

import { t } from "../../base/l10n";
import { registerSettings } from "../config/schema";

const CATEGORY = t("Features › Notebook");

export function registerNotebookSettings(): void {
  registerSettings([
    { key: "notebook.displayOrder", type: "array", default: [], json: { items: { type: "string" } }, description: t("Types of output (MIME types, also with wildcards) that are shown rather than others, if an output has several. The first one that fits wins."), category: CATEGORY },
    { key: "notebook.lineNumbers", type: "string", enum: ["on", "off"], enumDescriptions: [t("Cells have line numbers."), t("Cells have no line numbers.")], default: "off", description: t("Whether the texts of cells have line numbers."), category: CATEGORY },
    { key: "notebook.editorOptionsCustomizations", type: "object", default: {}, description: t('Settings of the text editor that are different in cells, such as "editor.tabSize": 2.'), category: CATEGORY },
    { key: "notebook.navigation.allowNavigateToSurroundingCells", type: "boolean", default: true, description: t("Whether the arrow keys go on in the next cell from the first or last line of a text."), category: CATEGORY },
    { key: "notebook.confirmDeleteRunningCell", type: "boolean", default: true, description: t("Whether to ask before a cell is deleted that is still running."), category: CATEGORY },
    { key: "notebook.output.textLineLimit", type: "number", minimum: 1, default: 30, description: t("How many lines of a text output are shown."), category: CATEGORY },
    { key: "notebook.output.scrolling", type: "boolean", default: false, description: t("Whether a longer text output scrolls in its place. Otherwise it is cut off, with a link to all of it."), category: CATEGORY },
    { key: "notebook.output.wordWrap", type: "boolean", default: false, description: t("Whether long lines in text outputs are wrapped."), category: CATEGORY },
    { key: "notebook.output.linkifyFilePaths", type: "boolean", default: true, description: t("Whether paths of files in outputs are links."), category: CATEGORY },
    { key: "notebook.output.minimalErrorRendering", type: "boolean", default: false, description: t("Whether an error shows only its message, and the rest when it is opened."), category: CATEGORY },
    { key: "notebook.output.fontSize", type: "number", minimum: 0, default: 0, description: t("The font size of text outputs in pixels. 0 is that of the editor."), category: CATEGORY },
    { key: "notebook.output.lineHeight", type: "number", minimum: 0, default: 0, description: t("The line height of text outputs: up to 8 a multiple of the font size, above that in pixels. 0 goes by the font size."), category: CATEGORY },
    { key: "notebook.output.fontFamily", type: "string", default: "", description: t("The font of text outputs. If it is empty, it is that of the editor."), category: CATEGORY },
    { key: "notebook.markup.fontSize", type: "number", minimum: 0, default: 0, description: t("The font size of rendered Markdown in pixels. 0 is that of the editor."), category: CATEGORY },
  ]);
}
