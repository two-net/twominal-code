// Workspace trust (SRS EXT-10, SEC-2). A folder can bring programs along:
// tasks, debug configurations, Git hooks, settings that name a shell, and
// files that extensions run. Until the user says that they trust the authors
// of a folder, the window is in Restricted Mode, where none of that runs by
// itself. Trust holds for a folder and everything inside it.

import { computed, effect, signal } from "@preact/signals";
import { message } from "@tauri-apps/plugin-dialog";
import { basename, dirname, isEqualOrParent, resolvePath } from "../../base/paths";
import { errorMessage, onTrustChanged, trustChange, trustList } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { product } from "../product";
import { workspaceMemento } from "../session/session";
import { tildify } from "../ui/paths";
import { isUntitledWorkspace, workspaceFile, workspaceFolders } from "../workspace";

const ENABLED = "security.workspace.trust.enabled";
const STARTUP_PROMPT = "security.workspace.trust.startupPrompt";
const EMPTY_WINDOW = "security.workspace.trust.emptyWindow";
const ASKED_KEY = "trust.asked";

// Before any folder's own settings are read: these are the user's alone.
registerSettings([
  {
    key: ENABLED,
    type: "boolean",
    default: true,
    description: "Controls whether folders open in Restricted Mode until you trust their authors. When disabled, every folder is trusted.",
    scope: "application",
    category: "Security › Workspace",
  },
  {
    key: STARTUP_PROMPT,
    type: "string",
    enum: ["always", "once", "never"],
    enumDescriptions: ["Ask every time an untrusted folder is opened.", "Ask the first time a folder is opened.", "Do not ask. The status bar shows that the window is in Restricted Mode."],
    default: "once",
    description: "Controls when to ask whether you trust a folder.",
    scope: "application",
    category: "Security › Workspace",
  },
  {
    key: EMPTY_WINDOW,
    type: "boolean",
    default: true,
    description: "Controls whether a window without a folder is trusted.",
    scope: "application",
    category: "Security › Workspace",
  },
]);

/** What the user trusts: folders, with all that is inside them, and workspace files. */
export const trustedPaths = signal<readonly string[]>([]);

/** What has to be trusted for this window: its folders, and the workspace file that names them. */
export const pathsToTrust = computed<readonly string[]>(() => {
  const file = workspaceFile();
  // One that this app made, before the user saved it, has nothing of somebody else's.
  return [...workspaceFolders.value.map((folder) => folder.path), ...(file && !isUntitledWorkspace() ? [file] : [])];
});

/** The entry that a path is trusted by: itself, or a folder around it. */
export function trustedBy(path: string, trusted: readonly string[]): string | undefined {
  // "/trusted/../other" is not inside "/trusted".
  const real = resolvePath(path, ".");
  return trusted.find((entry) => isEqualOrParent(real, entry));
}

const trustEnabled = computed(() => {
  void configuration.version.value;
  return settingValue(ENABLED, true);
});

/** Whether the user trusts this window's folders. Otherwise it is in Restricted Mode. */
export const workspaceTrusted = computed<boolean>(() => {
  if (!trustEnabled.value) return true;
  const paths = pathsToTrust.value;
  void configuration.version.value;
  if (!paths.length) return settingValue(EMPTY_WINDOW, true);
  return paths.every((path) => trustedBy(path, trustedPaths.value));
});

/**
 * Whether programs may work with what is in a folder, which may be outside the
 * workspace. One around a trusted folder of this window counts: Git reads the
 * configuration of a repository, whichever of its folders is open.
 */
export function isFolderTrusted(path: string): boolean {
  if (!trustEnabled.peek()) return true;
  return !!trustedBy(path, trustedPaths.peek()) || (workspaceTrusted.peek() && workspaceFolders.peek().some((folder) => isEqualOrParent(folder.path, path)));
}

/** Settings that extensions want only from the user while the workspace is not trusted. */
export const restrictedByExtensions = signal<ReadonlySet<string>>(new Set());

async function load(): Promise<void> {
  try {
    trustedPaths.value = await trustList();
  } catch (error) {
    trustedPaths.value = [];
    mainLog.error(`Cannot read the trusted folders: ${errorMessage(error)}`);
  }
}

/** Before the workspace's settings are read. */
export async function startTrust(): Promise<void> {
  await load();
  void onTrustChanged(() => void load());
  effect(() => configuration.restrict(workspaceTrusted.value ? undefined : restrictedByExtensions.value));
}

async function change(add: string[], remove: string[]): Promise<boolean> {
  try {
    await trustChange(add, remove);
    await load();
    return true;
  } catch (error) {
    notifications.error(`Cannot change the trusted folders: ${errorMessage(error)}`, { source: "Workspace Trust" });
    return false;
  }
}

export const trustPaths = (paths: readonly string[]) => change([...paths], []);
export const forgetPaths = (paths: readonly string[]) => change([], [...paths]);

/** Trusts this window's folders. */
export const trustWorkspace = () => trustPaths(pathsToTrust.peek());

/** The folder around this window's only folder, if trusting all in it makes sense. */
export function parentToTrust(): string | undefined {
  const [path, ...others] = pathsToTrust.peek();
  if (!path || others.length) return undefined;
  const parent = dirname(path);
  // Not the whole disk or home folder, which downloads are in, too.
  const { homeDir } = product.paths;
  return parent === path || dirname(parent) === parent || (homeDir && isEqualOrParent(homeDir, parent)) ? undefined : parent;
}

const what = () => (pathsToTrust.peek().length === 1 ? "this folder" : "this workspace");
const list = () => pathsToTrust.peek().map(tildify).join("\n");

/**
 * Makes sure that the workspace is trusted before something from it runs.
 * Asks if it is not. `reason` is a sentence that says what is about to happen.
 */
export async function requestTrust(reason: string): Promise<boolean> {
  if (workspaceTrusted.peek()) return true;
  if (!pathsToTrust.peek().length) {
    notifications.warn(`${reason} This window is in Restricted Mode, because the setting ${EMPTY_WINDOW} is off.`, { source: "Workspace Trust" });
    return false;
  }
  const ok = "Trust and Continue";
  const answer = await message(`${reason}\n\nDo you trust the authors of the files in ${what()}?\n\n${list()}`, { title: product.name, kind: "warning", buttons: { ok, cancel: "Cancel" } });
  return (answer === ok || answer === "Ok") && (await trustWorkspace());
}

/** Once the window is up: asks whether the user trusts a folder they have not been asked about. `wanted`: the user wants to be asked. */
export async function askForTrust(wanted = false): Promise<void> {
  if (workspaceTrusted.peek() || !pathsToTrust.peek().length) return;
  const when = settingValue<string>(STARTUP_PROMPT, "once");
  if (!wanted && (when === "never" || (when === "once" && workspaceMemento.get(ASKED_KEY)))) return;
  const parent = parentToTrust();
  const yes = pathsToTrust.peek().length === 1 ? "Trust Folder" : "Trust Workspace";
  const no = "Restricted Mode";
  const inParent = parent && `Trust All in “${basename(parent)}”`;
  const text = `Do you trust the authors of the files in ${what()}?\n\n${list()}\n\n${product.name} can run programs that a folder brings along, such as tasks, debug configurations, Git hooks and files for extensions. In Restricted Mode these do not run. You can change your mind at any time.`;
  const answer = await message(text, { title: product.name, kind: "info", buttons: inParent ? { yes, no: inParent, cancel: no } : { ok: yes, cancel: no } });
  workspaceMemento.set(ASKED_KEY, true);
  if (answer === yes || answer === "Yes" || answer === "Ok") await trustWorkspace();
  else if (parent && (answer === inParent || answer === "No")) await trustPaths([parent]);
}
