// Settings values as VS Code models them, without any file access.
//
// A settings file is a JSONC object whose keys are dotted setting names
// ("editor.fontSize") or nested objects ("editor": { "fontSize": 14 }), plus
// language sections ("[python]": { ... }). Values merge across layers
// (default < user < workspace < folder): objects merge key by key, anything
// else replaces. This is what makes "files.exclude" in a user file add to the
// defaults instead of replacing them.

import { parse, type ParseError } from "jsonc-parser";
import { isEqualOrParent } from "./paths";

export type ValueTree = Record<string, unknown>;

export interface SettingsContents {
  values: ValueTree;
  /** Language sections: "[python]" → its value tree. Keys are language ids. */
  overrides: Map<string, ValueTree>;
  errors: ParseError[];
}

const OVERRIDE_PATTERN = /^(\[[^\]]+\])+$/;
/** Whether a key is a language section: "[python]", or "[javascript][typescript]". */
export const isOverride = (key: string): boolean => OVERRIDE_PATTERN.test(key);
export const languagesOf = (key: string): string[] => key.slice(1, -1).split("][");

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses settings JSONC text. Invalid text yields empty values and errors.
 * `forbidden` are the settings that this file may not set. They are taken out
 * of the result, however they are written: `"git": { "path": … }` is
 * "git.path", too.
 */
export function parseSettings(text: string, forbidden: readonly string[] = []): SettingsContents {
  const errors: ParseError[] = [];
  const raw = text.trim() ? parse(text, errors, { allowTrailingComma: true, disallowComments: false }) : {};
  const values: ValueTree = {};
  const overrides = new Map<string, ValueTree>();
  if (isObject(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (isOverride(key)) {
        if (!isObject(value)) continue;
        for (const language of languagesOf(key)) {
          const tree = overrides.get(language) ?? {};
          for (const [k, v] of Object.entries(value)) addToTree(tree, k, v);
          overrides.set(language, tree);
        }
      } else {
        addToTree(values, key, value);
      }
    }
  }
  for (const tree of [values, ...overrides.values()]) for (const key of forbidden) removeFromTree(tree, key);
  return { values, overrides, errors };
}

/** Puts `value` at the dotted `key`, merging with what is already there. */
export function addToTree(tree: ValueTree, key: string, value: unknown): void {
  const segments = key.split(".");
  // It would be a key of every object there is.
  if (segments.includes("__proto__")) return;
  let node: ValueTree = tree;
  for (let i = 0; i < segments.length - 1; i++) {
    const existing = node[segments[i]];
    if (!isObject(existing)) {
      node[segments[i]] = {};
    }
    node = node[segments[i]] as ValueTree;
  }
  const last = segments[segments.length - 1];
  node[last] = isObject(value) && isObject(node[last]) ? merge(node[last] as ValueTree, value) : clone(value);
}

/** Takes out the value at a dotted key, and one that stands in the place of an object around it. */
function removeFromTree(tree: ValueTree, key: string): void {
  const segments = key.split(".");
  let node = tree;
  for (const [i, segment] of segments.entries()) {
    const value = node[segment];
    if (value === undefined) return;
    if (i === segments.length - 1 || !isObject(value)) {
      delete node[segment];
      return;
    }
    node = value;
  }
}

/** A copy without some settings. */
export function withoutKeys(tree: ValueTree, keys: readonly string[]): ValueTree {
  const copy = clone(tree);
  for (const key of keys) removeFromTree(copy, key);
  return copy;
}

/** Reads the value at a dotted key. */
export function getFromTree(tree: ValueTree, key: string): unknown {
  let node: unknown = tree;
  for (const segment of key.split(".")) {
    if (!isObject(node)) return undefined;
    node = node[segment];
  }
  return node;
}

/** Deep-merges `source` into a copy of `target`: objects merge, the rest replaces. */
export function merge(target: ValueTree, source: ValueTree): ValueTree {
  const result: ValueTree = { ...target };
  for (const [key, value] of Object.entries(source)) {
    const existing = result[key];
    result[key] = isObject(existing) && isObject(value) ? merge(existing, value) : clone(value);
  }
  return result;
}

function clone<T>(value: T): T {
  return isObject(value) || Array.isArray(value) ? structuredClone(value) : value;
}

/**
 * A tree as settings with their names, as they stand in a file. `hasObject`
 * says which settings have an object for a value: that is not taken apart.
 */
export function settingsIn(tree: ValueTree, hasObject: (key: string) => boolean, prefix = ""): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(tree).flatMap(([key, value]) => {
      const full = prefix + key;
      return isObject(value) && !hasObject(full) ? Object.entries(settingsIn(value, hasObject, `${full}.`)) : [[full, clone(value)]];
    }),
  );
}

/** One layer's contents, by layer order (lowest first). */
export type Layers = SettingsContents[];

/** The merged values of all layers, with language sections applied. */
export function resolve(layers: Layers, language?: string): ValueTree {
  let result: ValueTree = {};
  for (const layer of layers) {
    result = merge(result, layer.values);
  }
  if (language) {
    for (const layer of layers) {
      const override = layer.overrides.get(language);
      if (override) result = merge(result, override);
    }
  }
  return result;
}

/**
 * The dotted keys whose values differ between two trees. They are compared
 * node by node, because a key inside an object setting may itself contain
 * dots: a glob in "files.exclude", a font's name.
 */
export function changedKeys(before: ValueTree, after: ValueTree, prefix = ""): string[] {
  const changed: string[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const full = prefix ? `${prefix}.${key}` : key;
    const [a, b] = [before[key], after[key]];
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    const inside = changedKeys(isObject(a) ? a : {}, isObject(b) ? b : {}, full);
    // Two objects differ only by what is in them; otherwise the key itself
    // changed, unless what an object added or took away already says so.
    const plain = [a, b].some((v) => v !== undefined && !isObject(v));
    if (plain || (inside.length === 0 && !(isObject(a) && isObject(b)))) changed.push(full);
    changed.push(...inside);
  }
  return changed;
}

/** Whether a change to `changed` keys affects `section` (a key or a prefix). */
export function affects(changed: readonly string[], section: string): boolean {
  return changed.some(
    (key) => key === section || key.startsWith(`${section}.`) || section.startsWith(`${key}.`),
  );
}

/** The settings that differ in the language sections of two layers. */
function changedOverrides(before: SettingsContents, after: SettingsContents): string[] {
  const languages = new Set([...before.overrides.keys(), ...after.overrides.keys()]);
  return [...languages].flatMap((language) => {
    const changed = changedKeys(before.overrides.get(language) ?? {}, after.overrides.get(language) ?? {});
    return changed.length ? [...changed, `[${language}]`] : [];
  });
}

export interface ConfigScope {
  /** A file path; folder settings apply to files inside the folder. */
  resource?: string;
  language?: string;
}

export interface ConfigurationChangeEvent {
  /** Whether a setting, or one inside the section, changed: anywhere, or for one file. */
  affects(section: string, resource?: string): boolean;
  readonly keys: readonly string[];
}

export interface FolderSettings {
  folder: string;
  contents: SettingsContents;
}

export interface SettingsLayers {
  defaults: SettingsContents;
  user: SettingsContents;
  workspace: SettingsContents;
  /** In a workspace with several folders, what each says about its own files. */
  folders: readonly FolderSettings[];
}

export const emptySettings = (): SettingsContents => ({ values: {}, overrides: new Map(), errors: [] });

/** All layers together: the window has one, and so has the extension host. */
export class Settings {
  private current: SettingsLayers = { defaults: emptySettings(), user: emptySettings(), workspace: emptySettings(), folders: [] };
  /** Values by folder and language: putting them together takes a while, and most questions are alike. */
  private readonly merged = new Map<string, ValueTree>();

  get layers(): SettingsLayers {
    return this.current;
  }

  get(key: string, scope: ConfigScope = {}): unknown {
    const value = getFromTree(this.valuesFor(scope), key);
    // Whoever gets an object may change it. What is kept here stays as it is.
    return typeof value === "object" && value !== null ? structuredClone(value) : value;
  }

  /** Everything that is set, for reading only: later changes make another tree and leave this one. */
  valuesFor({ resource, language }: ConfigScope): ValueTree {
    const folder = this.folderOf(resource);
    const key = `${language ?? ""}\n${folder?.folder ?? ""}`;
    let values = this.merged.get(key);
    if (!values) {
      const { defaults, user, workspace } = this.current;
      values = resolve([defaults, user, workspace, ...(folder ? [folder.contents] : [])], language);
      this.merged.set(key, values);
    }
    return values;
  }

  /** The innermost folder with settings of its own that a file is in. */
  folderOf(resource: string | undefined): FolderSettings | undefined {
    const { folders } = this.current;
    if (!resource || !folders.length) return undefined;
    return folders.filter((f) => isEqualOrParent(resource, f.folder)).sort((a, b) => b.folder.length - a.folder.length)[0];
  }

  /** The value in each layer; with `language`, the values in that language's sections too. */
  inspect(key: string, language?: string, folder?: string) {
    const inLanguage = (c: SettingsContents | undefined) => (language && c ? getFromTree(c.overrides.get(language) ?? {}, key) : undefined);
    const { defaults, user, workspace, folders } = this.current;
    const folderLayer = folder ? folders.find((f) => f.folder === folder)?.contents : undefined;
    return {
      default: getFromTree(defaults.values, key),
      defaultLanguage: inLanguage(defaults),
      user: getFromTree(user.values, key),
      workspace: getFromTree(workspace.values, key),
      folder: folderLayer ? getFromTree(folderLayer.values, key) : undefined,
      userLanguage: inLanguage(user),
      workspaceLanguage: inLanguage(workspace),
      folderLanguage: inLanguage(folderLayer),
      value: this.get(key, { language, resource: folder }),
    };
  }

  /** What is said for one language, in all layers together or in one. */
  sectionOf(language: string, resource?: string, layer?: keyof SettingsLayers): ValueTree | undefined {
    const { defaults, user, workspace } = this.current;
    const folders = this.folderOf(resource)?.contents;
    const all = layer ? [layer === "folders" ? folders : this.current[layer]] : [defaults, user, workspace, folders];
    const trees = all.map((one) => one?.overrides.get(language)).filter((tree) => tree !== undefined);
    return trees.length ? trees.reduce(merge, {}) : undefined;
  }

  /** The languages that say something of their own about a setting. */
  languagesWith(key: string): string[] {
    const { defaults, user, workspace, folders } = this.current;
    const all = [defaults, user, workspace, ...folders.map((f) => f.contents)].flatMap((layer) => [...layer.overrides].filter(([, tree]) => getFromTree(tree, key) !== undefined).map(([language]) => language));
    return [...new Set(all)];
  }

  /** Takes other layers in place of those given, and says what is different; nothing if all is as it was. */
  replace(change: Partial<SettingsLayers>): ConfigurationChangeEvent | undefined {
    const before = this.current;
    const valuesBefore = this.valuesFor({});
    const after = (this.current = { ...before, ...change });
    this.merged.clear();
    const keys = changedKeys(valuesBefore, this.valuesFor({}));
    // A change inside a language section affects that setting, too.
    for (const layer of ["defaults", "user", "workspace"] as const) if (before[layer] !== after[layer]) keys.push(...changedOverrides(before[layer], after[layer]));
    // What a folder says about its own files.
    const contents = (layers: readonly FolderSettings[], folder: string) => layers.find((f) => f.folder === folder)?.contents ?? emptySettings();
    const inFolders = [...new Set([...before.folders, ...after.folders].map((f) => f.folder))]
      .map((folder) => {
        const [was, is] = [contents(before.folders, folder), contents(after.folders, folder)];
        return { folder, keys: [...changedKeys(was.values, is.values), ...changedOverrides(was, is)] };
      })
      .filter((one) => one.keys.length > 0);
    const all = [...new Set([...keys, ...inFolders.flatMap((one) => one.keys)])];
    if (!all.length) return undefined;
    return {
      keys: all,
      affects: (section, resource) => affects(resource === undefined ? all : [...keys, ...inFolders.filter(({ folder }) => isEqualOrParent(resource, folder)).flatMap((one) => one.keys)], section),
    };
  }
}
