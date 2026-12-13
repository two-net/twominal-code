// Links to the app (SRS EXT-6): `twominal-code://publisher.name/…` is for
// an extension, `twominal-code://file/…` opens a file or folder. A page in
// the browser can have either, so the user is asked first.

import { basename } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { errorMessage, linksTake, onLinksArrived, stat } from "../../platform/ipc";
import { executeCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { editors } from "../editor/editors";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { ask } from "../ui/ask";
import { openTargetHere } from "../window/windowContribution";

export const SCHEME = "twominal-code";
const CONFIRMED = "extensions.confirmedUriHandlerExtensionIds";

registerSettings([
  {
    key: CONFIRMED,
    type: "array",
    default: [],
    description: "When an extension is listed here, a confirmation prompt will not be shown when that extension handles a URI.",
    scope: "application",
    category: "Features › Extensions",
  },
]);

/** An extension that a link names. */
export interface LinkHandler {
  name: string;
  open(uri: monaco.Uri): Promise<void>;
}

/** Undefined if there is no such extension, or it is off. */
let handlerOf: (extension: string) => LinkHandler | undefined = () => undefined;
export function setLinkHandlers(find: typeof handlerOf): void {
  handlerOf = find;
}

async function openForExtension(id: string, uri: monaco.Uri): Promise<void> {
  const handler = handlerOf(id);
  if (!handler) {
    notifications.warn(`A link is for the extension '${id}', which is not installed or is turned off.`, { actions: [{ label: "Show Extension", run: () => executeCommand("extension.open", id) }] });
    return;
  }
  const confirmed = settingValue<string[]>(CONFIRMED, []);
  if (!confirmed.some((one) => one.toLowerCase() === id.toLowerCase())) {
    const answer = await ask(`Allow the extension '${handler.name}' to open this link?\n\n${shortened(uri.toString(true))}`, "info", ["Open", "Open and Don't Ask Again", "Cancel"]);
    if (answer === 2) return;
    if (answer === 1) await configuration.update(CONFIRMED, [...confirmed, id]);
  }
  await handler.open(uri);
}

/** A code that signs somebody in is long, and nobody reads it. */
const shortened = (text: string) => (text.length > 100 ? `${text.slice(0, 100)}…` : text);

/** `/path/to/file:line:column`. */
async function openFile(uri: monaco.Uri): Promise<void> {
  const [, path, line, column] = /^(.+?)(?::(\d+))?(?::(\d+))?$/.exec(uri.path)!;
  const file = monaco.Uri.file(path!).fsPath;
  const { kind } = await stat(file);
  if ((await ask(`A link wants to open '${basename(file)}'. Do you want that?\n\n${file}`, "info", ["Open", "Cancel"])) !== 0) return;
  if (kind === "directory") return openTargetHere(file);
  const at = { lineNumber: Number(line ?? 1), column: Number(column ?? 1) };
  await editors.openFile(file, { preview: false, ...(line && { selection: monaco.Range.fromPositions(at) }) });
}

export async function openLink(link: string): Promise<void> {
  try {
    const uri = monaco.Uri.parse(link, true);
    if (uri.scheme !== SCHEME) throw new Error("it is for another app.");
    if (uri.authority === "file") await openFile(uri);
    else if (/^[^.]+\.[^.]+/.test(uri.authority)) await openForExtension(uri.authority, uri);
    else throw new Error("it names no extension.");
  } catch (error) {
    // Without the link: there may be a secret in it.
    mainLog.warn(`A link could not be opened: ${errorMessage(error)}`);
    notifications.error(`A link could not be opened: ${errorMessage(error)}`);
  }
}

/** Once the window is up. Those that started the app wait until then. */
export async function startLinks(): Promise<void> {
  // One after the other: each may ask.
  let last: Promise<void> = Promise.resolve();
  const take = async () => {
    for (const link of await linksTake()) last = last.then(() => openLink(link));
  };
  await onLinksArrived(() => void take());
  await take();
}
