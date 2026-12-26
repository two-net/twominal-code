// The icons of extensions, and the pictures in their READMEs and changelogs.

import { signal, type ReadonlySignal } from "@preact/signals";
import { join } from "../../base/paths";
import type { ExtensionEntry } from "../../extension-host/client/catalog";
import { extensionsAsset, extensionsPicture } from "../../platform/ipc";
import { addressOf, picture } from "../ui/pictures";

const NONE = signal<string | undefined>(undefined);

export function iconOf(entry: ExtensionEntry | undefined, remote: string | null | undefined): ReadonlySignal<string | undefined> {
  const own = entry?.manifest?.icon;
  if (entry && own) {
    const path = join(entry.installed.path, own);
    return path.startsWith(entry.installed.path) ? picture(path) : NONE;
  }
  return remote ? picture(remote, () => extensionsAsset(remote)) : NONE;
}

/**
 * Takes the addresses of the pictures out of HTML that is not drawn yet, for
 * `loadPictures`. The page would ask for them itself, and may not.
 */
export function setPicturesAside(html: string): string {
  // Nothing is loaded in a document that has no window.
  const { body } = new DOMParser().parseFromString(html, "text/html");
  for (const img of body.querySelectorAll("img")) {
    const from = img.getAttribute("src") ?? "";
    img.removeAttribute("data-href");
    if (!/^https:/i.test(from)) continue;
    img.removeAttribute("src");
    img.setAttribute("data-href", from);
  }
  return body.innerHTML;
}

/** Loads them through the app, which sends no more than the address. One that does not come leaves its text. */
export function loadPictures(root: HTMLElement): () => void {
  const addresses: string[] = [];
  let shown = true;
  for (const img of root.querySelectorAll<HTMLImageElement>("img[data-href]")) {
    const from = img.dataset.href!;
    void extensionsPicture(from).then(
      (bytes) => {
        if (!shown) return;
        img.src = addressOf(bytes, from);
        addresses.push(img.src);
      },
      () => undefined,
    );
  }
  return () => {
    shown = false;
    addresses.forEach((address) => URL.revokeObjectURL(address));
  };
}
