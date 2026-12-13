// How paths are shown to the user.

import { dirname, isEqualOrParent, relative } from "../../base/paths";
import { product } from "../product";

/** `path` with the home folder written as "~". */
export function tildify(path: string): string {
  const home = product.paths.homeDir;
  if (!home || !isEqualOrParent(path, home) || /^[a-zA-Z]:/.test(path)) return path;
  return "~" + path.slice(home.replace(/[\\/]+$/, "").length);
}

/** Where a file is, as in lists of files: its folder, from the workspace's. */
export function folderOf(path: string, folders: readonly { path: string }[]): string {
  for (const folder of folders) {
    const inside = relative(folder.path, path);
    if (inside) return inside.slice(0, Math.max(0, inside.lastIndexOf("/")));
  }
  return dirname(path);
}
