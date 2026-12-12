// Settings values as VS Code models them, without any file access.
//
// A settings file is a JSONC object whose keys are dotted setting names
// ("editor.fontSize") or nested objects ("editor": { "fontSize": 14 }), plus
// language sections ("[python]": { ... }). Values merge across layers
// (default < user < workspace < folder): objects merge key by key, anything
// else replaces. This is what makes "files.exclude" in a user file add to the
// defaults instead of replacing them.

import { parse, type ParseError } from "jsonc-parser";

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
