// What is only drawn, as text in an editor of its own (SRS ACC-3): a terminal
// draws its output on a canvas, and what an agent proposes stands between the
// lines of a file, where neither the cursor nor a screen reader goes. VS Code
// has this as its accessible view.

import { t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import { resources } from "../../editor-core/resources";
import { registerCommand } from "../commands";
import { editors } from "../editor/editors";
import { registerDefaultKeybindings } from "../keybindings/defaults";
import { notifications } from "../notifications/notifications";
import { findReadable, type Readable } from "./readable";

const SCHEME = "twominal-text";
/** So many stay, for editors that are still open. */
const KEPT = 20;
const texts = new Map<string, string>();
let opened = 0;

export async function openAsText({ name, text, fromEnd }: Readable): Promise<void> {
  const key = String(++opened);
  texts.set(key, text);
  for (const old of [...texts.keys()].slice(0, -KEPT)) texts.delete(old);
  const line = fromEnd ? text.trimEnd().split("\n").length : 1;
  const uri = monaco.Uri.from({ scheme: SCHEME, path: `/${name.replace(/[\\/]/g, " ")}`, query: key });
  await editors.openResource(uri, { preview: true, selection: new monaco.Range(line, 1, line, 1) });
}

export function startReadAsText(): void {
  resources.register(SCHEME, ({ query }) => {
    const read = () => {
      const text = texts.get(query);
      if (text === undefined) throw new Error(t("This text is gone. Open it again where it came from."));
      return new TextEncoder().encode(text);
    };
    return {
      read: async () => {
        const bytes = read();
        return { bytes, version: { mtime: 0, size: bytes.length }, readonly: true };
      },
      stat: async () => ({ mtime: 0, size: read().length }),
      write: () => Promise.reject(new Error(t("This text is only to be read."))),
    };
  });
  registerCommand({
    id: "editor.action.accessibleView",
    title: t("Open Accessible View"),
    category: t("View"),
    run: () => {
      const found = findReadable();
      if (found) return openAsText(found);
      notifications.status(t("Nothing here is only drawn. It is for terminals and for changes that an agent proposes."), 5000);
      return undefined;
    },
  });
  registerDefaultKeybindings([{ command: "editor.action.accessibleView", key: { mac: "alt+f2", win: "alt+f2", linux: "shift+alt+f2" } }]);
}
