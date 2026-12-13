// Files that are dragged in from another app (SRS §4.4). The web view gives
// their names and what is in them, and not where they are. macOS does: what is
// dragged stays on a pasteboard that the app can read.

import { isMac } from "../../base/os";
import { basename } from "../../base/paths";
import { droppedFiles } from "../../platform/ipc";
import { mainLog } from "../output/output";

/** Whether the files of a drag can be opened or copied, and not only read. */
export const canPlace = (data: DataTransfer | null | undefined): boolean => isMac() && !!data?.types?.includes("Files");

/** Where the files are that were dropped. Call it before the handler of the event waits for anything. */
export async function pathsOfDrop(data: DataTransfer | null | undefined): Promise<string[]> {
  if (!data || !canPlace(data)) return [];
  // The pasteboard has the last drag, whatever that was.
  const files = [...data.files];
  const paths = await droppedFiles().catch((error) => {
    mainLog.warn(`Cannot tell where the dropped files are: ${error?.message ?? error}`);
    return [];
  });
  return paths.filter((path) => files.some(({ name }) => isNamed(path, name)));
}

/** Whether the web view would give the file at `path` this name. */
export const isNamed = (path: string, name: string): boolean => plain(basename(path)) === plain(name);
/** macOS may write a letter with an accent in two parts, and shows a slash where the name has a colon. */
const plain = (name: string) => name.normalize("NFC").replaceAll(":", "/");
