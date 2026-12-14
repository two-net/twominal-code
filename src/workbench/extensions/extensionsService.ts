// What the user does with extensions: installing, updating, enabling,
// disabling and removing them, with the questions and messages that go with
// it (SRS EXT-2, SEC-5). The extensions themselves are in src/extension-host.

import { effect, signal, untracked } from "@preact/signals";
import { message } from "@tauri-apps/plugin-dialog";
import { list, plural, t } from "../../base/l10n";
import { ExtensionCatalog, chooseVersion, type ExtensionEntry, type Plan } from "../../extension-host/client/catalog";
import { compareVersions, engineProblem } from "../../extension-host/manifest/engine";
import { extensionKey, manifestId } from "../../extension-host/manifest/manifest";
import { chooseSeveral } from "../../platform/dialogs";
import { errorMessage, extensionsVersions, type ExtensionVersion } from "../../platform/ipc";
import { announce } from "../accessibility/announce";
import { configuration } from "../config/configuration";
import { setGrammarReporter } from "../../editor-core/textmate";
import { settingValue } from "../config/settingValue";
import { dialogFolder } from "../editor/editorActions";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { product } from "../product";
import { quickInput } from "../quickinput/quickinput";
import { appState } from "../session/appState";
import { workspaceMemento } from "../session/session";
import { loadChosenFileIcons } from "../themes/fileIcons";
import { loadChosenThemes } from "../themes/themeService";
import { restrictedByExtensions, workspaceTrusted } from "../trust/trust";
import { registerCommandPoints } from "./commandPoints";
import { startContributions } from "./contributions";
import { registerLanguagePoints } from "./languagePoints";
import { registerSettingPoints } from "./settingPoints";
import { registerEditorPoints } from "./editorPoints";
import { registerNotebookPoints } from "./notebookPoints";
import { registerAiPoints } from "./aiPoints";
import { registerDebugPoints } from "./debugPoints";
import { registerTaskPoints } from "./taskPoints";
import { registerTerminalPoints } from "./terminalPoints";
import { registerThemePoints } from "./themePoints";
import { registerViewPoints } from "./viewPoints";

export const extensionCatalog = new ExtensionCatalog();

const ENABLEMENT_KEY = "extensions.enablement";
export const AUTO_CHECK_SETTING = "extensions.autoCheckUpdates";
export const AUTO_UPDATE_SETTING = "extensions.autoUpdate";
export const UNTRUSTED_SETTING = "extensions.supportUntrustedWorkspaces";
const SOURCE = t("Extensions");

/** Why the last attempt to install an extension failed, by its id in lower case. */
export const installErrors = signal<ReadonlyMap<string, string>>(new Map());

function setInstallError(id: string, error: string | undefined): void {
  const next = new Map(installErrors.peek());
  if (error) next.set(extensionKey(id), error);
  else next.delete(extensionKey(id));
  installErrors.value = next;
}

async function ask(text: string, ok: string): Promise<boolean> {
  const answer = await message(text, { title: product.name, kind: "warning", buttons: { ok, cancel: t("Cancel") } });
  return answer === ok || answer === "Ok";
}

/** Reads what is installed. A window without it still starts. */
export async function loadExtensions(): Promise<void> {
  extensionCatalog.safeMode.value = product.safeMode;
  effect(() => void (extensionCatalog.trusted.value = workspaceTrusted.value));
  effect(() => void (restrictedByExtensions.value = extensionCatalog.restrictedSettings.value));
  effect(() => {
    void configuration.version.value;
    const said = Object.entries(settingValue<Record<string, { supported?: unknown } | null>>(UNTRUSTED_SETTING, {}));
    untracked(() => {
      extensionCatalog.untrustedSupport.value = new Map(said.flatMap(([id, entry]) => (entry && (typeof entry.supported === "boolean" || entry.supported === "limited") ? [[extensionKey(id), entry.supported] as const] : [])));
    });
  });
  extensionCatalog.restoreWorkspace(workspaceMemento.get(ENABLEMENT_KEY));
  extensionCatalog.saveWorkspace = (enablement) => workspaceMemento.set(ENABLEMENT_KEY, Object.keys(enablement).length ? enablement : undefined);
  try {
    await extensionCatalog.load(true);
  } catch (error) {
    mainLog.error(`Cannot read the installed extensions: ${errorMessage(error)}`);
    notifications.error(t("Cannot read the installed extensions: {0}", errorMessage(error)), { source: SOURCE });
  }
  setGrammarReporter((text) => mainLog.warn(text));
  registerLanguagePoints();
  registerThemePoints();
  registerSettingPoints();
  registerCommandPoints();
  registerViewPoints();
  registerEditorPoints();
  registerNotebookPoints();
  registerAiPoints();
  registerTaskPoints();
  registerDebugPoints();
  registerTerminalPoints();
  startContributions(extensionCatalog.enabled);
  // The first frame has the chosen theme's colours and icons.
  await Promise.all([loadChosenThemes(), loadChosenFileIcons()]);
}

/** `alone`: nobody is there to ask, so what cannot be checked is left for later. */
async function carryOut(plan: Plan, alone = false): Promise<boolean> {
  const unchecked = plan.steps.filter((step) => !step.checksum).map((step) => step.name);
  if (unchecked.length) {
    if (alone) return false;
    const text = `${t("The registry has no checksum for {0}, so {1} cannot verify that the download is what its publisher released.", list(unchecked), product.name)}\n\n${t("Install anyway?")}`;
    if (!(await ask(text, "Install Anyway"))) return false;
  }
  const all = list(plan.steps.map((step) => step.name));
  if (!alone) announce(t("Installing {0}", all), { about: SOURCE });
  const left = await extensionCatalog.install(plan, unchecked.length > 0);
  if (!alone) announce(t("Installed {0}", all), { about: SOURCE });
  if (left.length) {
    mainLog.warn(left.map(({ id, reason }) => `Extension ${id} was left out: ${reason}`).join("\n"));
    notifications.warn(t("Not all extensions of the pack could be installed. {0}", left.map(({ id, reason }) => `${id}: ${reason}`).join(" ")), { source: SOURCE });
  }
  return true;
}

/** Runs one installation and says why if it fails. */
async function attempt(id: string, what: () => Promise<boolean>): Promise<boolean> {
  if (extensionCatalog.installing.peek().has(extensionKey(id))) return false;
  setInstallError(id, undefined);
  try {
    return await what();
  } catch (error) {
    const text = errorMessage(error);
    setInstallError(id, text);
    mainLog.error(`Cannot install extension ${id}: ${text}`);
    notifications.error(t("Cannot install {0}. {1}", id, text), { source: SOURCE });
    return false;
  }
}

/** Installs an extension with all it needs, or updates it. */
export function installExtension(id: string, options: { version?: string; preRelease?: boolean } = {}): Promise<boolean> {
  return attempt(id, async () => carryOut(await extensionCatalog.plan(id, options)));
}

export function updateExtension(entry: ExtensionEntry, alone = false): Promise<boolean> {
  return attempt(entry.id, async () => carryOut(await extensionCatalog.plan(entry.id, { version: entry.update, preRelease: entry.installed.preRelease }), alone));
}

export async function updateAll(entries: readonly ExtensionEntry[] = extensionCatalog.entries.peek(), alone = false): Promise<void> {
  for (const entry of entries) if (entry.update) await updateExtension(entry, alone);
}

export async function installFromVsix(chosen?: string): Promise<void> {
  const paths = chosen
    ? [chosen]
    : await chooseSeveral({ defaultPath: dialogFolder(), title: t("Install from VSIX"), filters: [{ name: t("VSIX Extensions"), extensions: ["vsix"] }] });
  for (const path of [paths ?? []].flat()) {
    try {
      const { manifest, otherPlatform } = await extensionCatalog.checkVsix(path);
      const id = manifestId(manifest);
      const known = extensionCatalog.entry(id);
      if (known && compareVersions(known.version, manifest.version) > 0 && !(await ask(`A newer version of ${manifest.displayName} is installed: ${known.version}. Replace it with ${manifest.version}?`, "Replace"))) continue;
      if (otherPlatform && !(await ask(t("{0} is made for another system ({1}) and may not work on this computer. Install it anyway?", manifest.displayName, otherPlatform), t("Install")))) continue;
      // What it needs comes from the registry.
      const missing = manifest.extensionDependencies.filter((needed) => !needed.startsWith("vscode.") && !extensionCatalog.entry(needed));
      await extensionCatalog.installVsix(path);
      setInstallError(id, undefined);
      notifications.info(t("Installed {0} {1}.", manifest.displayName, manifest.version), { source: SOURCE });
      for (const needed of missing) await installExtension(needed);
    } catch (error) {
      notifications.error(t("Cannot install {0}: {1}", path, errorMessage(error)), { source: SOURCE });
    }
  }
}

/** Offers the versions of an extension that fit. */
export async function installAnotherVersion(id: string): Promise<void> {
  const load = async () => {
    const { versions } = await extensionsVersions(id);
    const installed = extensionCatalog.entry(id)?.version;
    return versions.map((version: ExtensionVersion) => {
      const problem = engineProblem(version.engine);
      return {
        label: version.version,
        description: [version.version === installed ? t("Installed") : "", version.preRelease ? t("Pre-release") : "", problem ? t("Needs VS Code {0}", version.engine) : ""].filter(Boolean).join(", "),
        keybinding: version.date ? new Date(version.date).toLocaleDateString() : undefined,
        problem,
        version,
      };
    });
  };
  try {
    const picked = await quickInput.pick(load(), { placeholder: t("Select a version of {0} to install", id), keepOrder: true });
    if (!picked) return;
    if (picked.problem) notifications.error(t("Cannot install {0} {1}. {2}", id, picked.label, picked.problem), { source: SOURCE });
    else await installExtension(id, { version: picked.version.version, preRelease: picked.version.preRelease });
  } catch (error) {
    notifications.error(t("Cannot read the versions of {0}: {1}", id, errorMessage(error)), { source: SOURCE });
  }
}

/** Changes to versions that are not final, or back. */
export async function switchPreRelease(entry: ExtensionEntry, preRelease: boolean): Promise<void> {
  await attempt(entry.id, async () => carryOut(await extensionCatalog.plan(entry.id, { version: (await chooseVersion(entry.id, preRelease)).version, preRelease })));
}

export async function removeExtension(entry: ExtensionEntry): Promise<void> {
  const others = extensionCatalog.dependents(entry.id).map((other) => other.name);
  if (others.length && !(await ask(plural(others.length, "{1} needs {2} and will not work without it. Uninstall it anyway?", "{1} need {2} and will not work without it. Uninstall it anyway?", list(others), entry.name), "Uninstall"))) return;
  try {
    await extensionCatalog.remove(entry.id);
    announce(t("Uninstalled {0}", entry.name), { about: SOURCE });
    setInstallError(entry.id, undefined);
  } catch (error) {
    notifications.error(t("Cannot uninstall {0}: {1}", entry.name, errorMessage(error)), { source: SOURCE });
  }
}

/** Turns an extension on, with those it needs, or off. */
export async function setEnabled(entry: ExtensionEntry, enabled: boolean, where: "everywhere" | "workspace"): Promise<void> {
  try {
    const seen = new Set<string>();
    const turn = async (one: ExtensionEntry): Promise<void> => {
      if (seen.has(one.key)) return;
      seen.add(one.key);
      await extensionCatalog.enable(one.id, enabled, where);
      if (!enabled) return;
      for (const id of one.manifest?.extensionDependencies ?? []) {
        const needed = extensionCatalog.entry(id);
        if (needed?.off && needed.off.kind !== "problem") await turn(needed);
      }
    };
    await turn(entry);
    announce(enabled ? t("Enabled {0}", entry.name) : t("Disabled {0}", entry.name), { about: SOURCE });
  } catch (error) {
    notifications.error(enabled ? t("Cannot enable {0}: {1}", entry.name, errorMessage(error)) : t("Cannot disable {0}: {1}", entry.name, errorMessage(error)), { source: SOURCE });
  }
}

// ---- Updates ----

const DAY = 24 * 60 * 60 * 1000;
/** When the registry was last asked, and what it said: for all windows. */
export const checkingUpdates = signal(false);

function lastCheck(): { at: number; updates: unknown } {
  const { at, updates } = (appState.get("extensionUpdates") ?? {}) as { at?: unknown; updates?: unknown };
  return { at: typeof at === "number" ? at : 0, updates };
}

const fromRegistry = () => extensionCatalog.entries.peek().filter((entry) => entry.installed.source.kind === "registry");

/** Asks the registry about newer versions. Gives how many there are. */
export async function checkForUpdates(): Promise<number> {
  if (checkingUpdates.peek()) return 0;
  checkingUpdates.value = true;
  try {
    const asked = fromRegistry().length;
    const failed = await extensionCatalog.checkUpdates();
    for (const { id, reason } of failed) mainLog.warn(`Cannot look for updates of ${id}: ${reason}`);
    // Nothing answered: there may be no network now. The next window tries again.
    if (asked && failed.length >= asked) throw new Error(failed[0].reason);
    appState.set("extensionUpdates", { at: Date.now(), updates: extensionCatalog.knownUpdates() });
    return extensionCatalog.entries.peek().filter((entry) => entry.update).length;
  } finally {
    checkingUpdates.value = false;
  }
}

/** Once a day, in the window that comes first. The others show what it found. */
export async function checkDaily(): Promise<void> {
  if (product.safeMode || !settingValue(AUTO_CHECK_SETTING, true) || !fromRegistry().length) return;
  const { at, updates } = lastCheck();
  // A clock that went back must not stop the check for good.
  if (at <= Date.now() && Date.now() - at < DAY) {
    extensionCatalog.restoreUpdates(updates);
    return;
  }
  try {
    if (!(await checkForUpdates())) return;
    // VS Code's setting also takes words.
    const auto = settingValue<unknown>(AUTO_UPDATE_SETTING, false);
    if (auto !== true && auto !== "onlyEnabledExtensions") return;
    await updateAll(
      extensionCatalog.entries.peek().filter((entry) => auto === true || !entry.off),
      true,
    );
  } catch (error) {
    mainLog.warn(`Cannot look for updates of extensions: ${errorMessage(error)}`);
  }
}
