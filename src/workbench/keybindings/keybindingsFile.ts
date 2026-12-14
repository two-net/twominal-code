// The user's keybindings.json, read and changed as VS Code does: a JSONC
// list of `{ key, command, when?, args? }`, where a command written as
// `-id` removes a default binding. Changes are jsonc-parser edits, so the
// file keeps its comments and formatting.

import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";
import { t } from "../../base/l10n";

export interface KeybindingEntry {
  key?: string;
  command: string;
  when?: string;
  args?: unknown;
  /** Its place in the file's list. */
  index: number;
}

/** A binding as the Keyboard Shortcuts editor shows it. */
export interface BindingRef {
  command: string;
  /** In keybindings.json's words, e.g. "cmd+k cmd+s"; none for an unbound command. */
  key?: string;
  when?: string;
  args?: unknown;
  isDefault: boolean;
}

export const EMPTY_KEYBINDINGS_FILE = "// Place your key bindings in this file to override the defaults\n[\n]\n";

const FORMAT = { formattingOptions: { insertSpaces: true, tabSize: 4, eol: "\n" } };
const MODIFIER_ORDER = ["ctrl", "shift", "alt", "cmd", "win", "meta"];

/** "Shift+Cmd+P" and "cmd+shift+p" are the same key. */
export function normalizeKey(key: string | undefined): string {
  if (!key) return "";
  return key
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((chord) => {
      const parts = chord.endsWith("++") ? [...chord.slice(0, -2).split("+"), "+"] : chord.split("+");
      const name = parts.pop() ?? "";
      const modifiers = parts.map((m) => (m === "option" ? "alt" : m === "meta" || m === "super" ? "cmd" : m));
      modifiers.sort((a, b) => MODIFIER_ORDER.indexOf(a) - MODIFIER_ORDER.indexOf(b));
      return [...modifiers, name].join("+");
    })
    .join(" ");
}

const sameWhen = (a: string | undefined, b: string | undefined) => (a ?? "").replace(/\s+/g, "") === (b ?? "").replace(/\s+/g, "");

export function parseKeybindingsFile(text: string): { entries: KeybindingEntry[]; errors: string[] } {
  const errors: string[] = [];
  const parseErrors: ParseError[] = [];
  const raw: unknown = text.trim() ? parse(text, parseErrors, { allowTrailingComma: true, disallowComments: false }) : [];
  if (parseErrors.length) errors.push(t("keybindings.json has syntax errors; the bindings that could be read apply."));
  if (!Array.isArray(raw)) {
    if (text.trim()) errors.push(t("keybindings.json must be a list of bindings."));
    return { entries: [], errors };
  }
  const entries: KeybindingEntry[] = [];
  raw.forEach((item, index) => {
    if (typeof item !== "object" || item === null || typeof (item as { command?: unknown }).command !== "string") {
      errors.push(t("Entry {0} of keybindings.json has no command.", index + 1));
      return;
    }
    const { key, command, when, args } = item as Record<string, unknown>;
    entries.push({
      key: typeof key === "string" ? key : undefined,
      command: command as string,
      when: typeof when === "string" && when.trim() ? when : undefined,
      args,
      index,
    });
  });
  return { entries, errors };
}

function listText(text: string): string {
  if (!text.trim()) return EMPTY_KEYBINDINGS_FILE;
  const raw: unknown = parse(text, [], { allowTrailingComma: true, disallowComments: false });
  if (!Array.isArray(raw)) throw new Error(t("keybindings.json must be a list of bindings: fix it before changing a binding here."));
  return text;
}

function entryValue(entry: Omit<KeybindingEntry, "index">): Record<string, unknown> {
  const value: Record<string, unknown> = { key: entry.key, command: entry.command };
  if (entry.when) value.when = entry.when;
  if (entry.args !== undefined) value.args = entry.args;
  return value;
}

function append(text: string, entry: Omit<KeybindingEntry, "index">): string {
  const base = listText(text);
  return applyEdits(base, modify(base, [-1], entryValue(entry), { ...FORMAT, isArrayInsertion: true }));
}

function removeAt(text: string, indices: number[]): string {
  let result = text;
  for (const index of [...indices].sort((a, b) => b - a)) result = applyEdits(result, modify(result, [index], undefined, FORMAT));
  return result;
}

/** The user entry that is this binding, if it is the user's own. */
function userEntry(text: string, ref: BindingRef): KeybindingEntry | undefined {
  return parseKeybindingsFile(text).entries.find(
    (e) => e.command === ref.command && normalizeKey(e.key) === normalizeKey(ref.key) && sameWhen(e.when, ref.when),
  );
}

/**
 * Gives `ref` the key `key` (and `when`, if given). A default binding is
 * left in place and removed by a `-command` entry, as VS Code writes it.
 */
export function defineKeybinding(text: string, ref: BindingRef, key: string, when: string | undefined = ref.when): string {
  const own = !ref.isDefault && ref.key ? userEntry(text, ref) : undefined;
  if (own) {
    let result = applyEdits(text, modify(text, [own.index, "key"], key, FORMAT));
    if (!sameWhen(when, own.when)) result = applyEdits(result, modify(result, [own.index, "when"], when || undefined, FORMAT));
    return result;
  }
  let result = append(text, { key, command: ref.command, when, args: ref.args });
  if (ref.isDefault && ref.key) result = append(result, { key: ref.key, command: `-${ref.command}`, when: ref.when });
  return result;
}

/** Adds another key for the command, keeping the ones it has. */
export function addKeybinding(text: string, command: string, key: string, when?: string, args?: unknown): string {
  return append(text, { key, command, when, args });
}

/** Changes only the `when` of `ref`. */
export function changeWhen(text: string, ref: BindingRef, when: string | undefined): string {
  if (!ref.key) return text;
  return defineKeybinding(text, ref, ref.key, when);
}

/** Removes `ref`: the user's own entry goes, a default gets a `-command` entry. */
export function removeKeybinding(text: string, ref: BindingRef): string {
  if (!ref.key) return text;
  if (!ref.isDefault) {
    const own = userEntry(text, ref);
    return own ? removeAt(text, [own.index]) : text;
  }
  return append(text, { key: ref.key, command: `-${ref.command}`, when: ref.when });
}

/** Back to the defaults for the command: every user entry for it goes. */
export function resetKeybinding(text: string, command: string): string {
  const indices = parseKeybindingsFile(text)
    .entries.filter((e) => e.command === command || e.command === `-${command}`)
    .map((e) => e.index);
  return indices.length ? removeAt(text, indices) : text;
}
