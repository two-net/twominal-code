// This app has no telemetry, so there is nothing to turn on. Extensions ask
// VS Code's settings whether they may report something, and are told that it
// is off, whatever a file says (SRS SEC-3): the workspace's own settings could
// turn it on, and so could settings that came along from VS Code.

import { merge, withoutKeys, type SettingsContents, type SettingsLayers, type ValueTree } from "../../../base/settingsModel";

const OFF = { telemetryLevel: "off", enableTelemetry: false, enableCrashReporter: false };
const KEYS = Object.keys(OFF).map((name) => `telemetry.${name}`);

/** The same contents again for the same ones, so that only layers that changed are sent. */
function once<A extends object, B>(work: (from: A) => B): (from: A) => B {
  const known = new WeakMap<A, B>();
  return (from) => {
    if (!known.has(from)) known.set(from, work(from));
    return known.get(from)!;
  };
}

const says = (tree: ValueTree) => "telemetry" in tree;
const quiet = once((contents: SettingsContents): SettingsContents => {
  const { values, overrides } = contents;
  if (![values, ...overrides.values()].some(says)) return contents;
  return { ...contents, values: withoutKeys(values, KEYS), overrides: new Map([...overrides].map(([language, tree]) => [language, withoutKeys(tree, KEYS)])) };
});
// Extensions can bring defaults, too.
const quietDefaults = once((defaults: SettingsContents): SettingsContents => {
  const rest = quiet(defaults);
  return { ...rest, values: merge(rest.values, { telemetry: OFF }) };
});
const quietFolders = once((folders: SettingsLayers["folders"]): SettingsLayers["folders"] => folders.map(({ folder, contents }) => ({ folder, contents: quiet(contents) })));

export const withoutTelemetry = ({ defaults, user, workspace, folders }: SettingsLayers): SettingsLayers => ({ defaults: quietDefaults(defaults), user: quiet(user), workspace: quiet(workspace), folders: quietFolders(folders) });
