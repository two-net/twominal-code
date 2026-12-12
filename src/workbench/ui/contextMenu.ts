// Context menus, shown as native menus (VS Code's default on macOS). Items
// run workbench commands or their own action; a command's keybinding is
// shown next to it.

import { Menu, type CheckMenuItemOptions, type MenuItemOptions, type PredefinedMenuItemOptions, type SubmenuOptions } from "@tauri-apps/api/menu";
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
      /** Those of a submenu. */
      items?: ContextMenuItem[];
    }
  | "-"
  /** Starts a group: a line, and where extensions add to it (see menus.ts). */
  | { group: string };

let open: Menu | undefined;

type NativeItem = MenuItemOptions | CheckMenuItemOptions | PredefinedMenuItemOptions | SubmenuOptions;

function nativeItems(items: readonly ContextMenuItem[]): NativeItem[] {
  const options: NativeItem[] = [];
  for (const item of items) {
    if (item === "-" || "group" in item) {
      const last = options[options.length - 1];
      if (last && !("item" in last)) options.push({ item: "Separator" });
      continue;
    }
    if (item.items) {
      options.push({ text: item.label, enabled: item.enabled ?? true, items: nativeItems(item.items) } satisfies SubmenuOptions);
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
  return options;
}

export async function showContextMenu(items: readonly ContextMenuItem[]): Promise<void> {
  const options = nativeItems(items);
  if (options.length === 0) return;
  // The previous menu's resources go once a new one opens.
  void open?.close();
  open = await Menu.new({ items: options });
  await open.popup();
}
