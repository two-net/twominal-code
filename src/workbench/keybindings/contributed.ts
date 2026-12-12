// The key bindings of extensions: over the app's own, under the user's
// (SRS EXT-5).

import { KeybindingsRegistry } from "monaco-editor/platform/keybinding/common/keybindingsRegistry";
import { ContextKeyExpr } from "monaco-editor/platform/contextkey/common/contextkey";
import { toDisposable, type Disposable } from "../../base/event";
import { os } from "../../base/os";
import { keybindingService } from "../services";
import { keyForThisPlatform } from "./defaults";
import { parseKeybinding } from "./parse";

/** VS Code's KeybindingWeight.BuiltinExtension and ExternalExtension. */
const WEIGHTS = { builtin: 300, installed: 400 } as const;

export interface ExtensionKeybinding {
  command: string;
  key?: string;
  mac?: string;
  win?: string;
  linux?: string;
  when?: string;
  args?: unknown;
}

export interface ContributingExtension {
  name: string;
  builtin: boolean;
}

/** Who a binding is from, for the Keyboard Shortcuts editor. */
const owners = new Map<string, ContributingExtension[]>();
const ownerKey = (command: string, when: string | undefined) => `${command}\n${when ?? ""}`;
export const keybindingOwner = (command: string, when: string | undefined): string | undefined => owners.get(ownerKey(command, when))?.at(-1)?.name;

/** Adds them. Gives the keys that cannot be read. */
export function contributeKeybindings(extension: ContributingExtension, bindings: readonly ExtensionKeybinding[]): Disposable & { unreadable: string[] } {
  const unreadable: string[] = [];
  const undo: (() => void)[] = [];
  for (const { command, key, mac, win, linux, when, args } of bindings) {
    const text = keyForThisPlatform({ mac: mac ?? key, win: win ?? key, linux: linux ?? key });
    if (!text) continue;
    const keybinding = parseKeybinding(text, os());
    if (keybinding === undefined) {
      unreadable.push(text);
      continue;
    }
    const condition = ContextKeyExpr.deserialize(when);
    const rule = KeybindingsRegistry.registerKeybindingRule({ id: command, weight: extension.builtin ? WEIGHTS.builtin : WEIGHTS.installed, primary: keybinding, when: condition, args });
    const owner = ownerKey(command, condition?.serialize() || undefined);
    owners.set(owner, [...(owners.get(owner) ?? []), extension]);
    undo.push(() => {
      rule.dispose();
      const left = (owners.get(owner) ?? []).filter((one) => one !== extension);
      if (left.length) owners.set(owner, left);
      else owners.delete(owner);
    });
  }
  if (undo.length) keybindingService().updateResolver();
  const removal = toDisposable(() => {
    undo.forEach((one) => one());
    if (undo.length) keybindingService().updateResolver();
  });
  return { ...removal, unreadable };
}
