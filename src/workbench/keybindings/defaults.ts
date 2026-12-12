// Registers default keybindings in VS Code's keybinding registry with the
// workbench's weight, so they win over Monaco's editor defaults for the same
// key, as in VS Code.

import { KeybindingsRegistry } from "monaco-editor/platform/keybinding/common/keybindingsRegistry";
import { ContextKeyExpr } from "monaco-editor/platform/contextkey/common/contextkey";
import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands";
import { os } from "../../base/os";
import { keybindingService } from "../services";
import { parseKeybinding } from "./parse";

/** VS Code's KeybindingWeight.WorkbenchContrib. */
const WORKBENCH_WEIGHT = 200;

export interface DefaultKeybinding {
  command: string;
  /** One key for every platform, or a key per platform (`null`: none there). */
  key: string | { mac?: string | null; win?: string | null; linux?: string | null };
  when?: string | null;
  args?: unknown;
  /**
   * VS Code's KeybindingWeight when it is not WorkbenchContrib (200): of two
   * bindings for a key whose `when` both hold, the heavier wins (Terminal:
   * Clear's ⌘K, 201, over the ⌘K chords).
   */
  weight?: number;
  /** Where VS Code defines it, for reference. */
  source?: string;
}

export function keyForThisPlatform(key: DefaultKeybinding["key"]): string | null | undefined {
  if (typeof key === "string") return key;
  switch (os()) {
    case "macos":
      return key.mac;
    case "windows":
      return key.win;
    default:
      return key.linux;
  }
}

/**
 * Registers the keybindings whose commands exist. A key for a command this
 * build lacks does nothing, so the key keeps its ordinary meaning.
 *
 * Entries for the same command, `when` and args are one rule, as in VS Code:
 * the first key is primary (shown in menus and the palette), the others are
 * secondary.
 */
export function registerDefaultKeybindings(entries: readonly DefaultKeybinding[]): void {
  const rules = new Map<string, { entry: DefaultKeybinding; keys: number[] }>();
  for (const entry of entries) {
    if (!CommandsRegistry.getCommand(entry.command)) continue;
    const key = keyForThisPlatform(entry.key);
    if (!key) continue;
    const keybinding = parseKeybinding(key, os());
    if (keybinding === undefined) {
      console.warn(`Cannot parse the default keybinding "${key}" of ${entry.command}`);
      continue;
    }
    const id = JSON.stringify([entry.command, entry.when ?? "", entry.args ?? null, entry.weight ?? WORKBENCH_WEIGHT]);
    const rule = rules.get(id);
    if (rule) rule.keys.push(keybinding);
    else rules.set(id, { entry, keys: [keybinding] });
  }
  for (const { entry, keys } of rules.values()) {
    KeybindingsRegistry.registerKeybindingRule({
      id: entry.command,
      weight: entry.weight ?? WORKBENCH_WEIGHT,
      primary: keys[0],
      secondary: keys.slice(1),
      when: ContextKeyExpr.deserialize(entry.when ?? undefined),
      args: entry.args,
    });
  }
  // The resolver is cached; rebuild it with the new defaults.
  keybindingService().updateResolver();
}

/** The keybinding label to show next to a command, e.g. "⇧⌘P". */
export function keybindingLabel(commandId: string): string | undefined {
  return keybindingService().lookupKeybinding(commandId)?.getLabel() ?? undefined;
}
