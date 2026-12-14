// How paths are shown to the user.

import { dirname, isEqualOrParent, isWindowsPath, relative } from "../../base/paths";
import { product } from "../product";

/** `path` as Windows writes it, with a large letter for the drive. */
export const shown = (path: string): string => path.replace(/^[a-z]:(?=[\\/])/, (drive) => drive.toUpperCase());

/** `path` with the home folder written as "~", which Windows does not know. */
export function tildify(path: string): string {
  const home = product.paths.homeDir;
  if (!home || !isEqualOrParent(path, home) || isWindowsPath(path)) return shown(path);
  return "~" + path.slice(home.replace(/[\\/]+$/, "").length);
}

/** Where a file is, as in lists of files: its folder, from the workspace's. */
export function folderOf(path: string, folders: readonly { path: string }[]): string {
  for (const folder of folders) {
    const inside = relative(folder.path, path);
    if (inside) return inside.slice(0, Math.max(0, inside.lastIndexOf("/")));
  }
  return shown(dirname(path));
}
