// What manifests say about notebooks besides their files (SRS EXT-5,
// EXT-15): the programs that draw outputs.

import { DisposableStore, toDisposable } from "../../base/event";
import { renderers, type Renderer } from "../notebook/renderers";
import { contributionPoint, isObject, objects, text, texts } from "./contributions";

export function registerNotebookPoints(): void {
  contributionPoint("notebookRenderer", (extension, value) => {
    const store = new DisposableStore();
    for (const given of objects(value)) {
      const id = text(given.id);
      const { entrypoint } = given;
      const file = extension.file(isObject(entrypoint) ? entrypoint.path : entrypoint);
      if (!id || !file) {
        extension.warn("A renderer of notebooks needs an id and an entrypoint.");
        continue;
      }
      if (renderers.peek().some((one) => one.id === id)) {
        extension.warn(`There is a renderer ${id} already.`);
        continue;
      }
      const entry: Renderer = {
        id,
        name: text(given.displayName) ?? id,
        extension: extension.id,
        builtin: extension.builtin,
        file,
        extends: isObject(entrypoint) ? text(entrypoint.extends) : undefined,
        mimeTypes: texts(given.mimeTypes),
        messages: given.requiresMessaging === "always" || given.requiresMessaging === "optional",
      };
      renderers.value = [...renderers.peek(), entry];
      store.add(toDisposable(() => (renderers.value = renderers.peek().filter((one) => one !== entry))));
    }
    return store;
  });
}
