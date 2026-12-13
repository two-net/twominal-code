// The settings Twominal Code understands. Defaults are VS Code's, so an
// imported settings.json means the same thing here. Each feature registers
// its own settings next to its code; extensions contribute theirs, and other
// defaults for settings that exist (SRS EXT-5).

import { toDisposable, type Disposable } from "../../base/event";
import { addToTree, isOverride, languagesOf, type SettingsContents } from "../../base/settingsModel";

/**
 * Where a setting may be set. "application" and "machine": only in the
 * user's settings. "window": also in a workspace's. The others: also in those
 * of one of its folders.
 */
export type SettingScope = "application" | "machine" | "application-machine" | "window" | "machine-overridable" | "resource" | "language-overridable";
export type SettingType = "boolean" | "string" | "number" | "integer" | "array" | "object" | "null";

export interface SettingSchema {
  key: string;
  /** Several, if it takes more than one. */
  type: SettingType | readonly SettingType[];
  default: unknown;
  description: string;
  enum?: readonly (string | number | boolean | null)[];
  enumDescriptions?: readonly string[];
  /** What to call the values of `enum`. */
  enumLabels?: readonly string[];
  minimum?: number;
  maximum?: number;
  /** Default "window". */
  scope?: SettingScope;
  /** It can make the app run a program: a folder that is not trusted cannot set it (SRS EXT-10). */
  restricted?: boolean;
  /** Not to be found in the Settings editor: it is only there for what asks for its value. */
  hidden?: boolean;
  /** Takes effect only after a restart; the settings editor says so. */
  requiresRestart?: boolean;
  /** Settings editor group, e.g. "Workbench › Appearance". */
  category: string;
  /** Its text has several lines. */
  multiline?: boolean;
  /** Why not to use it any more. */
  deprecated?: string;
  /** The extension it is from. */
  extension?: string;
  /** More about the value than this says, as a JSON schema, for settings.json. */
  json?: Readonly<Record<string, unknown>>;
}

const registry = new Map<string, SettingSchema>();
/** Other defaults, by extensions, in the order they came. */
const otherDefaults: Readonly<Record<string, unknown>>[] = [];
const listeners = new Set<() => void>();
let waiting: boolean | undefined;
const changed = () => {
  if (waiting === undefined) listeners.forEach((listener) => listener());
  else waiting = true;
};

/** Tells about all changes that `run` makes at once. */
export function batchSettings(run: () => void): void {
  if (waiting !== undefined) return run();
  waiting = false;
  try {
    run();
  } finally {
    const any = waiting;
    waiting = undefined;
    if (any) changed();
  }
}

export function registerSettings(settings: readonly SettingSchema[]): void {
  for (const setting of settings) {
    registry.set(setting.key, setting);
  }
  changed();
}

/** Adds an extension's settings. Gives those that exist already: they stay as they are. */
export function contributeSettings(settings: readonly SettingSchema[]): Disposable & { taken: string[] } {
  const taken: string[] = [];
  const added = settings.filter((setting) => {
    if (registry.has(setting.key)) {
      taken.push(setting.key);
      return false;
    }
    registry.set(setting.key, setting);
    return true;
  });
  if (added.length) changed();
  const removal = toDisposable(() => {
    for (const setting of added) if (registry.get(setting.key) === setting) registry.delete(setting.key);
    changed();
  });
  return { ...removal, taken };
}

/**
 * Other defaults for settings, also inside language sections ("[python]").
 * Objects are added to the default that there is, as in a settings file.
 */
export function contributeDefaults(defaults: Readonly<Record<string, unknown>>): Disposable {
  otherDefaults.push(defaults);
  changed();
  return toDisposable(() => {
    otherDefaults.splice(otherDefaults.indexOf(defaults), 1);
    changed();
  });
}

export function settingSchema(key: string): SettingSchema | undefined {
  return registry.get(key);
}

export function allSettings(): SettingSchema[] {
  return [...registry.values()];
}

export function onDidRegisterSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The types a setting takes. */
export const typesOf = ({ type }: Pick<SettingSchema, "type">): readonly SettingType[] => (typeof type === "string" ? [type] : type);

/** Only the user may set it, not a project. */
export const isUserOnly = ({ scope }: Pick<SettingSchema, "scope">): boolean => scope === "application" || scope === "machine" || scope === "application-machine";
/** A folder of a workspace may set it for its files. */
export const isForFolders = ({ scope }: Pick<SettingSchema, "scope">): boolean => scope === "resource" || scope === "language-overridable" || scope === "machine-overridable";

/** Every default, as the lowest layer of the configuration. */
export function defaultSettings(): SettingsContents {
  const values = {};
  const overrides = new Map<string, Record<string, unknown>>();
  for (const setting of registry.values()) addToTree(values, setting.key, setting.default);
  // What only the user may set is not an extension's to change, either.
  const allowed = (key: string) => !(registry.has(key) && isUserOnly(registry.get(key)!));
  for (const defaults of otherDefaults) {
    for (const [key, value] of Object.entries(defaults)) {
      if (!isOverride(key)) {
        if (allowed(key)) addToTree(values, key, value);
        continue;
      }
      for (const language of languagesOf(key)) {
        const tree = overrides.get(language) ?? {};
        for (const [inner, own] of Object.entries(value ?? {})) if (allowed(inner)) addToTree(tree, inner, own);
        overrides.set(language, tree);
      }
    }
  }
  return { values, overrides, errors: [] };
}
