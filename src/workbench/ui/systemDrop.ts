// Files that are dragged in from another app (SRS §4.4). The web view gives
// their names and what is in them, and not where they are. The app finds that
// out, on each system in another way (src-tauri/src/platform/pasteboard.rs).

import { isWindows, os } from "../../base/os";
import { basename } from "../../base/paths";
import { droppedFiles } from "../../platform/ipc";
import { mainLog } from "../output/output";

const ADDRESSES = "text/uri-list";
/**
 * On Linux, the files that are over the window. WebKitGTK tells a page only
 * that a drag has addresses, as a link of a browser has, too.
 */
let over: string[] = [];

/** Whether files from another app are dragged. */
export const canPlace = (data: DataTransfer | null | undefined): boolean => !!data?.types?.includes("Files") || (over.length > 0 && !!data?.types?.includes(ADDRESSES));

/** The web view would load a file or a link in place of the workbench. A link may become text in a field. */
const leadsAway = ({ dataTransfer: data, target }: DragEvent): boolean =>
  canPlace(data) || (!!data?.types.includes(ADDRESSES) && !(target instanceof Element && target.closest("input, textarea, [contenteditable]")));

/** Refuses files and links where no view takes them. */
export function startSystemDrop(): void {
  if (os() === "linux") {
    const ask = ({ dataTransfer: data }: DragEvent) => {
      if (data?.types.includes(ADDRESSES)) void droppedFiles(0).then((paths) => (over = paths), () => (over = []));
    };
    window.addEventListener("dragenter", ask, true);
  }
  window.addEventListener("dragover", (e) => {
    if (e.defaultPrevented || !leadsAway(e)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "none";
  });
  window.addEventListener("drop", (e) => leadsAway(e) && e.preventDefault());
}

/** What WebView2 has for handing files to the app. */
interface WebView2 {
  postMessageWithAdditionalObjects?(message: string, objects: FileList): void;
}
let drops = 0;

/** Where the files are that were dropped. Call it before the handler of the event waits for anything. */
export async function pathsOfDrop(data: DataTransfer | null | undefined): Promise<string[]> {
  if (!data || !canPlace(data)) return [];
  // The app knows the last drag, whatever that was.
  const files = [...data.files];
  drops++;
  // As a text: Tauri listens, too, and fails on anything else, and then WebView2 asks no other listener. Of the text it only says on the console that it is not for it.
  if (isWindows()) (window as { chrome?: { webview?: WebView2 } }).chrome?.webview?.postMessageWithAdditionalObjects?.(JSON.stringify({ dropped: drops }), data.files);
  const paths = await droppedFiles(drops).catch((error) => {
    mainLog.warn(`Cannot tell where the dropped files are: ${error?.message ?? error}`);
    return [];
  });
  // There the page has no names to compare with.
  return os() === "linux" ? paths : paths.filter((path) => files.some(({ name }) => isNamed(path, name)));
}

/** Whether the web view would give the file at `path` this name. */
export const isNamed = (path: string, name: string): boolean => plain(basename(path)) === plain(name);
/** macOS may write a letter with an accent in two parts, and shows a slash where the name has a colon. */
const plain = (name: string) => name.normalize("NFC").replaceAll(":", "/");
