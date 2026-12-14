// Links to the app (SRS EXT-6): `twominal-code://publisher.name/…` is for
// an extension, `twominal-code://file/…` opens a file or folder. A page in
// the browser can have either, so the user is asked first.

import { t } from "../../base/l10n";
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
    description: t("Extensions, by id, that may open `twominal-code://` links without asking you each time."),
    scope: "application",
    category: t("Features › Extensions"),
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
    notifications.warn(t("A link is for the extension '{0}', which is not installed or is turned off.", id), { actions: [{ label: t("Show Extension"), run: () => executeCommand("extension.open", id) }] });
    return;
  }
  const confirmed = settingValue<string[]>(CONFIRMED, []);
  if (!confirmed.some((one) => one.toLowerCase() === id.toLowerCase())) {
    const answer = await ask(t("Allow the extension '{0}' to open this link?\n\n{1}", handler.name, shortened(uri.toString(true))), "info", [t("Open"), t("Open and Don't Ask Again"), t("Cancel")]);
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
    if (uri.scheme !== SCHEME) throw new Error(t("it is for another app."));
    if (uri.authority === "file") await openFile(uri);
    else if (/^[^.]+\.[^.]+/.test(uri.authority)) await openForExtension(uri.authority, uri);
    else throw new Error(t("it names no extension."));
  } catch (error) {
    // Without the link: there may be a secret in it.
    mainLog.warn(`A link could not be opened: ${errorMessage(error)}`);
    notifications.error(t("A link could not be opened: {0}", errorMessage(error)));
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
