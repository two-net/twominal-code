// What the Keyboard Shortcuts editor lists: every binding the resolver has
// now (defaults less the user's removals, plus the user's own), and every
// titled command without one.

import { EditorExtensionsRegistry } from "monaco-editor/editor/browser/editorExtensions";
import type { ResolvedKeybinding } from "monaco-editor/base/common/keybindings";
import { t } from "../../base/l10n";
import { commandLabel, getCommand, titledCommands } from "../commands";
import { monacoCommands } from "../menus";
import { keybindingService } from "../services";
import { keybindingOwner } from "./contributed";
import { normalizeKey, type BindingRef } from "./keybindingsFile";

export interface KeybindingRow extends BindingRef {
  /** A stable key for the list. */
  id: string;
  title: string;
  /** As shown, e.g. "⇧⌘P", split into its chords. */
  chords: string[];
  /** Where its key is from: "" without one. */
  origin: "default" | "user" | "extension" | "";
  /** The same in words: "Default", "User" or the name of an extension. */
  source: string;
}

/** Those of Monaco, which have no descriptor. */
function editorActionTitles(): Map<string, string> {
  const titles = new Map<string, string>(monacoCommands().map(({ id, label }) => [id, label]));
  for (const action of EditorExtensionsRegistry.getEditorActions()) titles.set(action.id, action.label);
  return titles;
}

export function titleOf(command: string, actions = editorActionTitles()): string {
  const descriptor = getCommand(command);
  return descriptor ? commandLabel(descriptor) : (actions.get(command) ?? command);
}

/** Every command that can have a key, with its name. */
export function commandTitles(actions = editorActionTitles()): Map<string, string> {
  const own = titledCommands().filter(({ id }) => !id.startsWith("_"));
  return new Map([...actions, ...own.map((command) => [command.id, commandLabel(command)] as const)]);
}

function chordsOf(resolved: ResolvedKeybinding): string[] {
  const label = resolved.getLabel() ?? "";
  return label.split(" ").filter(Boolean);
}

export function keybindingRows(): KeybindingRow[] {
  const actions = editorActionTitles();
  const bound: KeybindingRow[] = [];
  const seen = new Set<string>();
  let n = 0;
  for (const item of keybindingService().getKeybindings()) {
    if (!item.command || item.command.startsWith("-") || !item.resolvedKeybinding) continue;
    const key = item.resolvedKeybinding.getUserSettingsLabel() ?? undefined;
    const when = item.when?.serialize() || undefined;
    seen.add(item.command);
    const owner = item.isDefault ? keybindingOwner(item.command, when) : undefined;
    bound.push({
      id: `${n++}`,
      command: item.command,
      title: titleOf(item.command, actions),
      key,
      chords: chordsOf(item.resolvedKeybinding),
      when,
      args: item.commandArgs,
      isDefault: item.isDefault,
      origin: !item.isDefault ? "user" : owner ? "extension" : "default",
      source: !item.isDefault ? t("User") : (owner ?? t("Default")),
    });
  }
  const unbound: KeybindingRow[] = [];
  const add = (command: string, title: string) => {
    if (seen.has(command)) return;
    seen.add(command);
    unbound.push({ id: `${n++}`, command, title, chords: [], isDefault: true, origin: "", source: "" });
  };
  for (const [id, title] of commandTitles(actions)) add(id, title);
  const byTitle = (a: KeybindingRow, b: KeybindingRow) => a.title.localeCompare(b.title) || a.command.localeCompare(b.command);
  return [...bound.sort(byTitle), ...unbound.sort(byTitle)];
}

/**
 * Filters rows as VS Code's search does: words match the title, id, key,
 * `when` or source; a quoted key ("cmd+k") matches that key exactly;
 * `@source:user` keeps the user's own, `@source:extension` those of extensions.
 */
export function filterRows(rows: readonly KeybindingRow[], query: string): KeybindingRow[] {
  let text = query.trim();
  let source: string | undefined;
  text = text.replace(/@source:(\w+)/i, (_, s: string) => {
    source = s.toLowerCase();
    return "";
  });
  let exactKey: string | undefined;
  text = text.replace(/"([^"]*)"?/, (_, k: string) => {
    exactKey = normalizeKey(k);
    return "";
  });
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((row) => {
    if (source && row.origin !== source) return false;
    if (exactKey !== undefined && exactKey !== "" && !(normalizeKey(row.key) === exactKey || normalizeKey(row.key).startsWith(`${exactKey} `))) return false;
    if (words.length === 0) return true;
    const haystack = `${row.title} ${row.command} ${row.key ?? ""} ${row.chords.join(" ")} ${row.when ?? ""} ${row.source}`.toLowerCase();
    return words.every((w) => haystack.includes(w));
  });
}
