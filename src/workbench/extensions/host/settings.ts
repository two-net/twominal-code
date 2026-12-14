// Settings between the window and the extension host (SRS EXT-6). The host
// has every layer, so reading a setting asks nobody; writing one happens
// here, where the settings files are.

import { effect, untracked } from "@preact/signals";
import { t } from "../../../base/l10n";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { SettingsData, SettingsLayersData, SettingsTarget, WindowServices } from "../../../extension-host/protocol/services";
import { merge, type SettingsContents, type SettingsLayers } from "../../../base/settingsModel";
import { configuration, type ConfigTarget } from "../../config/configuration";
import { allSettings, isUserOnly, settingSchema, typesOf } from "../../config/schema";
import { activeTheme, chooseTheme, colorThemes } from "../../themes/themeService";
import { folderOf, workbenchState, workspaceData } from "../../workspace";
import { isInFile, ofFolders, updateInFile, withFiles } from "./fileSettings";
import { withoutTelemetry } from "./telemetrySettings";

const dataOf = ({ values, overrides }: SettingsContents): SettingsData => ({ values, overrides: Object.fromEntries(overrides) });

/** The layers that are others than before. */
export function changedLayers(before: SettingsLayers | undefined, now: SettingsLayers): Partial<SettingsLayersData> {
  return {
    ...(now.defaults !== before?.defaults && { defaults: dataOf(now.defaults) }),
    ...(now.user !== before?.user && { user: dataOf(now.user) }),
    ...(now.workspace !== before?.workspace && { workspace: dataOf(now.workspace) }),
    ...(now.folders !== before?.folders && { folders: now.folders.map(({ folder, contents }) => ({ folder, contents: dataOf(contents) })) }),
  };
}

/**
 * VS Code has one setting for the theme. Here there is one for light and one
 * for dark, so extensions see the theme in use, and what they set is chosen
 * for the appearance that it is made for.
 */
const THEME = "workbench.colorTheme";
let themed: { from: SettingsContents; id: string; defaults: SettingsContents } | undefined;
function withTheme(layers: SettingsLayers, id: string): SettingsLayers {
  const from = layers.defaults;
  if (themed?.from !== from || themed.id !== id) themed = { from, id, defaults: { ...from, values: merge(from.values, { workbench: { colorTheme: id } }) } };
  return { ...layers, defaults: themed.defaults };
}
async function setTheme(name: unknown): Promise<void> {
  const found = colorThemes.peek().find(({ id, label }) => id === name || label === name);
  if (!found) throw new Error(t("There is no theme '{0}'.", String(name)));
  await chooseTheme(found);
}

export function followSettings({ host, store }: HostRun): void {
  let sent: SettingsLayers | undefined;
  const send = () => {
    const now = withFiles(withTheme(withoutTelemetry(configuration.layers), activeTheme.peek().id));
    const changed = changedLayers(sent, now);
    if (changed.defaults) changed.objects = allSettings().flatMap((setting) => (typesOf(setting).includes("object") ? setting.key : []));
    sent = now;
    if (Object.keys(changed).length) host.configuration.onChanged(changed);
  };
  store.add({
    dispose: effect(() => {
      void [activeTheme.value.id, ofFolders.value, workspaceData.value];
      untracked(send);
    }),
  });
  store.add(configuration.onDidChangeLayers(send));
}

const NAMES: Record<SettingsTarget, string> = { user: t("User Settings"), workspace: t("Workspace Settings"), folder: t("Folder Settings") };

/** The file that a setting goes to: what the extension says, or else what is nearest to the resource. */
export function settingsTarget(key: string, asked: SettingsTarget | undefined, resource: string | undefined): { target: ConfigTarget; folder?: string } {
  const schema = settingSchema(key);
  const forUser = !!schema && isUserOnly(schema);
  const state = workbenchState();
  if (asked === "user" || (asked === undefined && (forUser || state === "empty"))) return { target: "user" };
  const fail = (why: string) => new Error(t("Unable to write '{0}' to {1}: {2}", key, NAMES[asked ?? "workspace"], why));
  if (forUser) throw fail(t("it can only be set in the user settings."));
  if (state === "empty") throw fail(t("no workspace is open."));
  // With one folder, its settings are the workspace's.
  if (state === "folder" || asked === "workspace") return { target: "workspace" };
  const folder = resource === undefined ? undefined : folderOf(resource)?.path;
  if (folder) return { target: "folder", folder };
  if (asked === "folder") throw fail(t("no folder of the workspace was named."));
  return { target: "workspace" };
}

export const settingsServices: WindowServices["configuration"] = {
  update: async (key, value, asked, { resource, language }) => {
    if (key === THEME) return setTheme(value);
    const { target, folder } = settingsTarget(key, asked, resource);
    if (isInFile(key, target)) return updateInFile(key, value, target, folder);
    await configuration.update(key, value, target, language, folder);
  },
};
