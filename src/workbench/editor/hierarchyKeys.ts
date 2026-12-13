// Whether the calls and types of the text in front can be shown: menus and
// key bindings for that are there only then.

import { effect } from "@preact/signals";
import { callHierarchy, typeHierarchy } from "../../editor-core/languageFeatures";
import { createContextKey } from "../context";
import { activeEditorTick } from "./activeEditor";
import { editors } from "./editors";

export function startHierarchyKeys(): void {
  for (const [name, registry] of [["editorHasCallHierarchyProvider", callHierarchy] as const, ["editorHasTypeHierarchyProvider", typeHierarchy] as const]) {
    const key = createContextKey(name, false);
    const update = () => {
      const model = editors.activeCodeEditor()?.getModel();
      key.set(!!model && registry.has(model));
    };
    registry.onDidChange(update);
    effect(() => {
      void activeEditorTick.value;
      void editors.activeEntry.value;
      update();
    });
  }
}
