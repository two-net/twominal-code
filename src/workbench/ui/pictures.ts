// Pictures from files and from the registry. The page may not load them from
// elsewhere, so their bytes come through the app and become addresses here.

import { signal, type ReadonlySignal } from "@preact/signals";
import { extname } from "../../base/paths";
import { readFile } from "../../platform/ipc";

export const TYPES: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".ico": "image/x-icon" };
const MAX = 300;

const loaded = new Map<string, ReadonlySignal<string | undefined>>();

/** The address of a picture, once it is read. `key`: its path or where it is from. */
export function picture(key: string, read: () => Promise<Uint8Array | ArrayBuffer> = () => readFile(key)): ReadonlySignal<string | undefined> {
  const known = loaded.get(key);
  if (known) return known;
  // All of it is in the address.
  if (key.startsWith("data:image/")) return signal(key);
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
