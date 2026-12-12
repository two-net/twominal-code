// The icons of extensions.

import { signal, type ReadonlySignal } from "@preact/signals";
import { join } from "../../base/paths";
import type { ExtensionEntry } from "../../extension-host/client/catalog";
import { extensionsAsset } from "../../platform/ipc";
import { picture } from "../ui/pictures";

const NONE = signal<string | undefined>(undefined);

export function iconOf(entry: ExtensionEntry | undefined, remote: string | null | undefined): ReadonlySignal<string | undefined> {
  const own = entry?.manifest?.icon;
  if (entry && own) {
    const path = join(entry.installed.path, own);
    return path.startsWith(entry.installed.path) ? picture(path) : NONE;
  }
  return remote ? picture(remote, () => extensionsAsset(remote)) : NONE;
}
