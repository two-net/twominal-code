// Icons of extensions. The page may not load pictures from elsewhere, so
// their bytes come through the app and become addresses of this page.

import { signal, type ReadonlySignal } from "@preact/signals";
import { extname, join } from "../../base/paths";
import type { ExtensionEntry } from "../../extension-host/client/catalog";
import { extensionsAsset, readFile } from "../../platform/ipc";

const TYPES: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
const MAX = 300;

const loaded = new Map<string, ReadonlySignal<string | undefined>>();

function picture(key: string, read: () => Promise<Uint8Array | ArrayBuffer>): ReadonlySignal<string | undefined> {
  const known = loaded.get(key);
  if (known) return known;
  const address = signal<string | undefined>(undefined);
  loaded.set(key, address);
  void read().then(
    (bytes) => (address.value = URL.createObjectURL(new Blob([bytes as BlobPart], { type: TYPES[extname(key.split("?")[0]).toLowerCase()] ?? "image/png" }))),
    // It may be there another time.
    () => loaded.delete(key),
  );
  // The oldest goes. If a row still shows it, the picture stays until the row is gone.
  if (loaded.size > MAX) {
    const [first, old] = loaded.entries().next().value!;
    loaded.delete(first);
    if (old.peek()) setTimeout(() => URL.revokeObjectURL(old.peek()!), 60_000);
  }
  return address;
}

const NONE = signal<string | undefined>(undefined);

export function iconOf(entry: ExtensionEntry | undefined, remote: string | null | undefined): ReadonlySignal<string | undefined> {
  const own = entry?.manifest?.icon;
  if (entry && own) {
    const path = join(entry.installed.path, own);
    return path.startsWith(entry.installed.path) ? picture(path, () => readFile(path)) : NONE;
  }
  return remote ? picture(remote, () => extensionsAsset(remote)) : NONE;
}
