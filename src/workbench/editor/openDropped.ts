import { basename } from "../../base/paths";
import { errorMessage, openPaths, stat } from "../../platform/ipc";
import { notifications } from "../notifications/notifications";
import { editors, type EditorGroup } from "./editors";

/** Opens what was dropped from another program: files in the group, folders in their own windows, as `twc` does. */
export async function openDropped(paths: readonly string[], group: EditorGroup, index?: number): Promise<void> {
  const folders: string[] = [];
  for (const path of paths) {
    try {
      if ((await stat(path)).kind === "directory") folders.push(path);
      else await editors.openFile(path, { group, preview: false, index: index === undefined ? undefined : index++ });
    } catch (err) {
      notifications.error(`Cannot open '${basename(path)}': ${errorMessage(err)}`);
    }
  }
  if (folders.length) await openPaths(folders);
}
