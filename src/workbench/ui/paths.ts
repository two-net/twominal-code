// How paths are shown to the user.

import { isEqualOrParent } from "../../base/paths";
import { product } from "../product";

/** `path` with the home folder written as "~". */
export function tildify(path: string): string {
  const home = product.paths.homeDir;
  if (!home || !isEqualOrParent(path, home) || /^[a-zA-Z]:/.test(path)) return path;
  return "~" + path.slice(home.replace(/[\\/]+$/, "").length);
}
