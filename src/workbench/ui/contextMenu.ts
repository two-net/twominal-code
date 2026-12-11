// Context menus, shown as native menus (VS Code's default on macOS). Items
// run workbench commands or their own action; a command's keybinding is
// shown next to it.

import { Menu, type CheckMenuItemOptions, type MenuItemOptions, type PredefinedMenuItemOptions } from "@tauri-apps/api/menu";
import { executeCommand } from "../commands";
import { keybindingService } from "../services";

export type ContextMenuItem =
  | {
      label: string;
      command?: string;
      args?: unknown[];
      run?: () => unknown;
      enabled?: boolean;
      /** A check mark: shown as a checkable item. */
      checked?: boolean;
    }
  | "-";

let open: Menu | undefined;

export async function showContextMenu(items: readonly ContextMenuItem[]): Promise<void> {
  const options: (MenuItemOptions | CheckMenuItemOptions | PredefinedMenuItemOptions)[] = [];
  for (const item of items) {
    if (item === "-") {
      const last = options[options.length - 1];
      if (last && !("item" in last)) options.push({ item: "Separator" });
      continue;
    }
    const accelerator = item.command
      ? (keybindingService().lookupKeybinding(item.command)?.getElectronAccelerator() ?? undefined)
      : undefined;
    options.push({
      text: item.label,
      enabled: item.enabled ?? true,
      accelerator,
      ...(item.checked !== undefined ? { checked: item.checked } : {}),
      action: () => {
        if (item.run) void item.run();
        else if (item.command) void executeCommand(item.command, ...(item.args ?? []));
      },
    });
  }
  while (options.length && "item" in options[options.length - 1]) options.pop();
  if (options.length === 0) return;
  // The previous menu's resources go once a new one opens.
  void open?.close();
  open = await Menu.new({ items: options });
  await open.popup();
}
