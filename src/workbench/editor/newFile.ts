// "New File...": a text without a file yet, or what extensions offer to make
// (SRS EXT-5), such as a notebook.

import { t } from "../../base/l10n";
import { executeCommand, getCommand, registerCommand } from "../commands";
import { menuItems } from "../menus";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { keybindingService } from "../services";

/** The menu of extensions for it. */
const MENU = "file/newFile";
const TEXT = "workbench.action.files.newUntitledFile";
/** What extensions call the kinds, and what they are. */
const GROUPS: Readonly<Record<string, string>> = { notebook: t("Notebook"), file: t("File"), "": t("File") };

type Item = QuickPickItem & { command: string };

export function startNewFile(): void {
  registerCommand({
    id: "workbench.action.files.newFile",
    title: t("New File..."),
    category: t("File"),
    run: async () => {
      const others = menuItems(MENU).filter(({ command, enabled }) => command && enabled);
      const item = (command: string, label: string, kind: string, separator?: string): Item => ({ label, description: kind, command, separator, keybinding: keybindingService().lookupKeybinding(command)?.getLabel() ?? undefined });
      const kindOf = (group: string) => GROUPS[group] ?? group;
      const items = [item(TEXT, t("Text File"), "Built-In"), ...others.map(({ command, label, group }, i) => item(command!, getCommand(command!)?.shortTitle ?? label, kindOf(group), i === 0 || others[i - 1]!.group !== group ? kindOf(group) : undefined))];
      // Without a choice there is nothing to ask.
      const chosen = items.length === 1 ? items[0] : await quickInput.pick(items, { title: t("New File..."), placeholder: t("Select a file type") });
      if (chosen) await executeCommand(chosen.command);
    },
  });
}
