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

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses settings JSONC text. Invalid text yields empty values and errors. */
/** Parses a settings file; `keep` leaves out the keys this layer may not set. */
export function parseSettings(text: string, keep: (key: string) => boolean = () => true): SettingsContents {
  const errors: ParseError[] = [];
  const raw = text.trim() ? parse(text, errors, { allowTrailingComma: true, disallowComments: false }) : {};
  const values: ValueTree = {};
  const overrides = new Map<string, ValueTree>();
  if (isObject(raw)) {
    for (const [key, value] of Object.entries(raw)) {
      if (OVERRIDE_PATTERN.test(key)) {
        if (!isObject(value)) continue;
        for (const language of key.slice(1, -1).split("][")) {
          const tree = overrides.get(language) ?? {};
          for (const [k, v] of Object.entries(value)) if (keep(k)) addToTree(tree, k, v);
          overrides.set(language, tree);
        }
      } else if (keep(key)) {
        addToTree(values, key, value);
      }
    }
  }
  return { values, overrides, errors };
}

/** Puts `value` at the dotted `key`, merging with what is already there. */
export function addToTree(tree: ValueTree, key: string, value: unknown): void {
  const segments = key.split(".");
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

/** Every dotted key that leads to a non-object value, e.g. "editor.fontSize". */
export function leafKeys(tree: ValueTree, prefix = "", out = new Set<string>()): Set<string> {
  for (const [key, value] of Object.entries(tree)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (isObject(value) && Object.keys(value).length > 0) {
      leafKeys(value, full, out);
    } else {
      out.add(full);
    }
  }
  return out;
}

/** The dotted keys whose values differ between two trees. */
export function changedKeys(before: ValueTree, after: ValueTree): string[] {
  const keys = new Set([...leafKeys(before), ...leafKeys(after)]);
  const changed: string[] = [];
  for (const key of keys) {
    if (JSON.stringify(getFromTree(before, key)) !== JSON.stringify(getFromTree(after, key))) {
      changed.push(key);
    }
  }
  return changed;
}

/** Whether a change to `changed` keys affects `section` (a key or a prefix). */
export function affects(changed: readonly string[], section: string): boolean {
  return changed.some(
    (key) => key === section || key.startsWith(`${section}.`) || section.startsWith(`${key}.`),
  );
}
