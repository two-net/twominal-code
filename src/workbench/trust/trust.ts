// Workspace trust (SRS EXT-10, SEC-2). A folder can bring programs along:
// tasks, debug configurations, Git hooks, settings that name a shell, and
// files that extensions run. Until the user says that they trust the authors
// of a folder, the window is in Restricted Mode, where none of that runs by
// itself. Trust holds for a folder and everything inside it.

import { computed, effect, signal } from "@preact/signals";
import { message } from "@tauri-apps/plugin-dialog";
import { plural, t } from "../../base/l10n";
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
    description: t("Controls whether folders open in Restricted Mode until you trust their authors. When disabled, every folder is trusted."),
    scope: "application",
    category: t("Security › Workspace"),
  },
  {
    key: STARTUP_PROMPT,
    type: "string",
    enum: ["always", "once", "never"],
    enumDescriptions: [t("Ask every time an untrusted folder is opened."), t("Ask the first time a folder is opened."), t("Do not ask. The status bar shows that the window is in Restricted Mode.")],
    default: "once",
    description: t("Controls when to ask whether you trust a folder."),
    scope: "application",
    category: t("Security › Workspace"),
  },
  {
    key: EMPTY_WINDOW,
    type: "boolean",
    default: true,
    description: t("Controls whether a window without a folder is trusted."),
    scope: "application",
    category: t("Security › Workspace"),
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
    notifications.error(t("Cannot change the trusted folders: {0}", errorMessage(error)), { source: t("Workspace Trust") });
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

const question = () => (pathsToTrust.peek().length === 1 ? t("Do you trust the authors of the files in this folder?") : t("Do you trust the authors of the files in this workspace?"));
const folders = () => pathsToTrust.peek().map(tildify).join("\n");

/**
 * Makes sure that the workspace is trusted before something from it runs.
 * Asks if it is not. `reason` is a sentence that says what is about to happen.
 */
export async function requestTrust(reason: string): Promise<boolean> {
  if (workspaceTrusted.peek()) return true;
  if (!pathsToTrust.peek().length) {
    notifications.warn(`${reason} ${t("This window is in Restricted Mode, because the setting {0} is off.", EMPTY_WINDOW)}`, { source: t("Workspace Trust") });
    return false;
  }
  const ok = t("Trust and Continue");
  const answer = await message(`${reason}\n\n${question()}\n\n${folders()}`, { title: product.name, kind: "warning", buttons: { ok, cancel: t("Cancel") } });
  return (answer === ok || answer === "Ok") && (await trustWorkspace());
}

/** Once the window is up: asks whether the user trusts a folder they have not been asked about. `wanted`: the user wants to be asked. */
export async function askForTrust(wanted = false): Promise<void> {
  if (workspaceTrusted.peek() || !pathsToTrust.peek().length) return;
  const when = settingValue<string>(STARTUP_PROMPT, "once");
  if (!wanted && (when === "never" || (when === "once" && workspaceMemento.get(ASKED_KEY)))) return;
  const parent = parentToTrust();
  const yes = plural(pathsToTrust.peek().length, "Trust Folder", "Trust Workspace");
  const no = t("Restricted Mode");
  const inParent = parent && t("Trust All in “{0}”", basename(parent));
  const text = `${question()}\n\n${folders()}\n\n${t("{0} can run programs that a folder brings along, such as tasks, debug configurations, Git hooks and files for extensions. In Restricted Mode these do not run. You can change your mind at any time.", product.name)}`;
  const answer = await message(text, { title: product.name, kind: "info", buttons: inParent ? { yes, no: inParent, cancel: no } : { ok: yes, cancel: no } });
  workspaceMemento.set(ASKED_KEY, true);
  if (answer === yes || answer === "Yes" || answer === "Ok") await trustWorkspace();
  else if (parent && (answer === inParent || answer === "No")) await trustPaths([parent]);
}
