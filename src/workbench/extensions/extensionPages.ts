// Opens the page of an extension as an editor tab. Apart from the page, for
// the list and the page each need the other.

import type { ComponentChildren } from "preact";
import { t } from "../../base/l10n";
import { extensionCatalog } from "./extensionsService";
import { editors } from "../editor/editors";
import { extensionKey } from "../../extension-host/manifest/manifest";

const PREFIX = "twominal.extension:";

let render: (id: string) => ComponentChildren = () => undefined;
export function setExtensionPage(draw: (id: string) => ComponentChildren): void {
  render = draw;
}

/** `known`: its name, if it is not installed but the registry said it. */
export function openExtensionPage(id: string, preview: boolean, known?: string): void {
  const name = extensionCatalog.entry(id)?.name ?? known ?? id;
  editors.openInput({ kind: "custom", id: PREFIX + extensionKey(id), title: t("Extension: {0}", name), icon: "extensions", single: true, render: () => render(id) }, { preview });
}
