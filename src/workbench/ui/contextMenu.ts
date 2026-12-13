// Context menus, shown as native menus (VS Code's default on macOS). Items
// run workbench commands or their own action; a command's keybinding is
// shown next to it. A menu opens at the pointer, or at what has the focus if
// a key opened it.

import { LogicalPosition } from "@tauri-apps/api/dpi";
import { Menu, type CheckMenuItemOptions, type MenuItemOptions, type PredefinedMenuItemOptions, type SubmenuOptions } from "@tauri-apps/api/menu";
import { executeCommand, registerCommand } from "../commands";
import { zoomFactor, zoomLevel } from "../layout/layout";
import { keybindingService } from "../services";
import { focusedRow } from "./rowKeys";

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

let byKey = false;

/** Where a menu goes that a key opened: under the row or button it is about. */
function atFocus(): LogicalPosition | undefined {
  const row = byKey ? focusedRow() : undefined;
  // Editors and terminals are too large for that.
  if (!row || row.closest(".monaco-editor, .xterm")) return undefined;
  const { left, bottom, width, height } = row.getBoundingClientRect();
  if (!width || !height) return undefined;
  // A row can be out of its list's sight.
  const list = document.activeElement!.getBoundingClientRect();
  const zoom = zoomFactor(zoomLevel.peek() ?? 0);
  return new LogicalPosition(Math.max(left, list.left) * zoom, Math.max(list.top, Math.min(bottom, list.bottom)) * zoom);
}

/** Opens the menu of what has the focus, as a click on it with the other button does. */
function openFocusedMenu(): void {
  const row = focusedRow();
  if (!row) return;
  byKey = true;
  const { left, bottom } = row.getBoundingClientRect();
  // What handles it may be inside the row.
  const target = row === document.activeElement ? row : (row.firstElementChild ?? row);
  target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: left, clientY: bottom }));
}

export function startContextMenus(): void {
  window.addEventListener("keydown", () => (byKey = true), true);
  window.addEventListener("pointerdown", () => (byKey = false), true);
  registerCommand({ id: "twominal.showContextMenu", title: "Show Context Menu", category: "View", run: openFocusedMenu });
}

export async function showContextMenu(items: readonly ContextMenuItem[]): Promise<void> {
  const options = nativeItems(items);
  if (options.length === 0) return;
  const at = atFocus();
  // The previous menu's resources go once a new one opens.
  void open?.close();
  open = await Menu.new({ items: options });
  await open.popup(at);
}
