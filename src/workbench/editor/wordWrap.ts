import type { monaco } from "../../editor-core/monaco";

/** Word wrap toggled for one file with ⌥Z, over the setting. */
export const wordWrapOverrides = new WeakMap<monaco.editor.ITextModel, "on" | "off">();
