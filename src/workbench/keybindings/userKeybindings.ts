// The user's keybindings.json, applied over the defaults: additions win
// over defaults (they are the resolver's overrides), and `-command` entries
// remove default bindings, as in VS Code.

import { signal } from "@preact/signals";
import { ContextKeyExpr } from "monaco-editor/platform/contextkey/common/contextkey";
import { t } from "../../base/l10n";
import { join } from "../../base/paths";
import { os } from "../../base/os";
import { monaco } from "../../editor-core/monaco";
import { writeFileThroughEditor } from "../../editor-core/workspaceEdit";
import { readTextFile } from "../../platform/ipc";
import { mainLog } from "../output/output";
import { product } from "../product";
import { EMPTY_KEYBINDINGS_FILE, parseKeybindingsFile } from "./keybindingsFile";
import { parseKeybinding } from "./parse";

export const keybindingsFilePath = () => join(product.paths.userDir, "keybindings.json");

/** The file's text as last read or written. */
export const userKeybindingsText = signal("");
/** Problems in the file, for the Keyboard Shortcuts editor. */
export const userKeybindingProblems = signal<readonly string[]>([]);

let applied: monaco.IDisposable | undefined;

export function applyUserKeybindings(text: string): void {
  const { entries, errors } = parseKeybindingsFile(text);
  const problems = [...errors];
  const rules: monaco.editor.IKeybindingRule[] = [];
  for (const entry of entries) {
    if (entry.when && !ContextKeyExpr.deserialize(entry.when)) {
      problems.push(t('The "when" of {0} cannot be read: {1}', entry.command, entry.when));
      continue;
    }
    if (!entry.key) {
      // Only a removal may leave out the key: it removes every key of the command.
      if (entry.command.startsWith("-")) rules.push({ keybinding: 0, command: entry.command, when: entry.when });
      else problems.push(t("{0} has no key.", entry.command));
      continue;
    }
    const keybinding = parseKeybinding(entry.key, os());
    if (keybinding === undefined) {
      problems.push(t('The key "{0}" of {1} cannot be read.', entry.key, entry.command));
      continue;
    }
    rules.push({ keybinding, command: entry.command, commandArgs: entry.args, when: entry.when });
  }
  applied?.dispose();
  applied = monaco.editor.addKeybindingRules(rules);
  userKeybindingsText.value = text;
  userKeybindingProblems.value = problems;
  for (const problem of problems) mainLog.warn(problem);
}

export async function loadUserKeybindings(): Promise<void> {
  const text = (await readTextFile(keybindingsFilePath()).catch(() => undefined)) ?? "";
  applyUserKeybindings(text);
}

/** Writes keybindings.json and applies it at once. */
export async function writeUserKeybindings(text: string): Promise<void> {
  await writeFileThroughEditor(keybindingsFilePath(), text);
  applyUserKeybindings(text);
}

/** The file's text to change, creating it if there is none yet. */
export async function currentKeybindingsText(): Promise<string> {
  const text = (await readTextFile(keybindingsFilePath()).catch(() => undefined)) ?? "";
  return text.trim() ? text : EMPTY_KEYBINDINGS_FILE;
}
