// Bringing VS Code's settings, keybindings and snippets files into ours
// (SRS WB-15). A file of ours that is empty takes theirs as it is, comments
// and all; otherwise theirs is merged in with jsonc-parser edits, so our
// file keeps its comments and formatting and nothing we set is overwritten.

import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";
import { t } from "../../base/l10n";
import { normalizeKey } from "../keybindings/keybindingsFile";

export interface MergeResult {
  /** The file to write; the same as ours when nothing was added. */
  text: string;
  /** Entries taken from theirs. */
  added: number;
  /** Entries both have, with different values: ours were kept. */
  kept: number;
  /** Ours was empty, so theirs was copied whole. */
  copied: boolean;
}

const FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 4, eol: "\n" } };

function parseJsonc(text: string, what: string): unknown {
  const errors: ParseError[] = [];
  const value = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length) throw new Error(t("{0} is not valid JSON.", what));
  return value;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** No content but an empty object or list, so nothing is lost by replacing it. */
function isBlank(text: string | undefined, empty: "{}" | "[]"): boolean {
  if (text === undefined) return true;
  const withoutComments = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const trimmed = withoutComments.replace(/\s+/g, "");
  return trimmed === "" || trimmed === empty;
}

/** Our own file's comments are ours: only an untouched template counts as blank. */
function hasOwnComments(text: string | undefined, template?: string): boolean {
  if (text === undefined || text === template) return false;
  return /\/\/|\/\*/.test(text);
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Merges a JSON object file key by key (settings.json, a snippets file):
 * keys we lack are added, keys we have are left alone. A language section
 * such as `"[rust]"` is merged one level down.
 */
export function mergeObjectFile(ours: string | undefined, theirs: string, what: string): MergeResult {
  const their = parseJsonc(theirs, t("VS Code's {0}", what));
  if (!isObject(their)) throw new Error(t("VS Code's {0} is not a JSON object.", what));
  if (isBlank(ours, "{}") && !hasOwnComments(ours)) {
    return { text: theirs, added: Object.keys(their).length, kept: 0, copied: true };
  }
  const own = parseJsonc(ours!, t("Your {0}", what));
  if (!isObject(own)) throw new Error(t("Your {0} is not a JSON object.", what));
  let text = ours!;
  let added = 0;
  let kept = 0;
  const set = (path: string[], value: unknown) => {
    text = applyEdits(text, modify(text, path, value, FORMAT));
    added++;
  };
  for (const [key, value] of Object.entries(their)) {
    if (!(key in own)) {
      set([key], value);
    } else if (/^\[.+\]$/.test(key) && isObject(value) && isObject(own[key])) {
      const section = own[key] as Record<string, unknown>;
      for (const [inner, innerValue] of Object.entries(value)) {
        if (!(inner in section)) set([key, inner], innerValue);
        else if (!deepEqual(section[inner], innerValue)) kept++;
      }
    } else if (!deepEqual(own[key], value)) {
      kept++;
    }
  }
  return { text, added, kept, copied: false };
}

interface Binding {
  key?: unknown;
  command?: unknown;
  when?: unknown;
  args?: unknown;
}

const bindingId = (b: Binding) => JSON.stringify([normalizeKey(typeof b.key === "string" ? b.key : ""), b.command, b.when ?? "", b.args ?? null]);

/** Merges keybindings.json: their bindings we lack are added at the end, in their order. */
export function mergeKeybindingsFile(ours: string | undefined, theirs: string, template?: string): MergeResult {
  const their = parseJsonc(theirs, t("VS Code's keybindings.json"));
  if (!Array.isArray(their)) throw new Error(t("VS Code's keybindings.json is not a list."));
  const bindings = their.filter((b): b is Binding => isObject(b) && typeof b.command === "string");
  if (isBlank(ours, "[]") && !hasOwnComments(ours, template)) {
    return { text: theirs, added: bindings.length, kept: 0, copied: true };
  }
  const own = parseJsonc(ours!, t("Your keybindings.json"));
  if (!Array.isArray(own)) throw new Error(t("Your keybindings.json is not a list."));
  const have = new Set(own.filter(isObject).map((b) => bindingId(b as Binding)));
  let text = ours!;
  let index = own.length;
  let added = 0;
  for (const binding of bindings) {
    const id = bindingId(binding);
    if (have.has(id)) continue;
    have.add(id);
    text = applyEdits(text, modify(text, [index++], binding, { ...FORMAT, isArrayInsertion: true }));
    added++;
  }
  return { text, added, kept: 0, copied: false };
}
