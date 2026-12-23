// Context menus, shown as native menus (VS Code's default on macOS). Items
// run workbench commands, whose keybindings are shown next to them. A menu
// opens at the pointer, or at what has the focus if a key opened it.

import { LogicalPosition } from "@tauri-apps/api/dpi";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Menu, type CheckMenuItemOptions, type MenuItemOptions, type PredefinedMenuItemOptions, type SubmenuOptions } from "@tauri-apps/api/menu";
import { t } from "../../base/l10n";
import { executeCommand, registerCommand } from "../commands";
import { isEditable } from "../context";
import { zoomFactor, zoomLevel } from "../layout/layout";
import { keybindingService } from "../services";
import { focusedRow } from "./rowKeys";

interface Look {
  label: string;
  enabled?: boolean;
  /** A check mark: shown as a checkable item. */
  checked?: boolean;
}

export type ContextMenuItem =
  /** An action. It is a command, so that the palette has it too, and it can get a key. */
  | (Look & { command: string; args?: unknown[]; items?: undefined })
  /** One of several things to choose from, such as the names of sources. A command asks for the same. */
  | (Look & { choice: () => unknown; command?: undefined; items?: undefined })
  /** A submenu. */
  | (Look & { items: ContextMenuItem[]; command?: undefined })
  /** A note that cannot be chosen. */
  | (Look & { enabled: false; command?: undefined; choice?: undefined; items?: undefined })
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
        if (item.command !== undefined) void executeCommand(item.command, ...(item.args ?? []));
        else void item.choice?.();
      },
    });
  }
  while (options.length && "item" in options[options.length - 1]) options.pop();
  return options;
}

let byKey = false;

/** What the window has above the page: places for menus count from there. On macOS that is nothing, as the title bar is in the page. */
async function heightAbovePage(): Promise<number> {
  const window = getCurrentWindow();
  const [{ height }, scale] = await Promise.all([window.innerSize(), window.scaleFactor()]);
  return Math.max(0, height / scale - innerHeight * zoomFactor(zoomLevel.peek()));
}

/** Where a menu goes that a key opened: under the row or button it is about. */
function atFocus(): LogicalPosition | undefined {
  const row = byKey ? focusedRow() : undefined;
  // Editors and terminals are too large for that.
  if (!row || row.closest(".monaco-editor, .xterm")) return undefined;
  const { left, bottom, width, height } = row.getBoundingClientRect();
  if (!width || !height) return undefined;
  // A row can be out of its list's sight.
  const list = document.activeElement!.getBoundingClientRect();
  const zoom = zoomFactor(zoomLevel.peek());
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

/** A text field's menu, as in VS Code. Its commands act on what has the focus. */
const fieldMenu = (): ContextMenuItem[] => [
  { label: t("Undo"), command: "undo" },
  { label: t("Redo"), command: "redo" },
  "-",
  { label: t("Cut"), command: "editor.action.clipboardCutAction" },
  { label: t("Copy"), command: "editor.action.clipboardCopyAction" },
  { label: t("Paste"), command: "editor.action.clipboardPasteAction" },
  "-",
  { label: t("Select All"), command: "editor.action.selectAll" },
];

/** A click with the other button in a text field that has no menu of its own. The web view's is never shown (start.ts). */
function openFieldMenu(e: MouseEvent): void {
  const target = e.target;
  if (e.defaultPrevented || !(target instanceof HTMLElement) || !isEditable(target)) return;
  e.preventDefault();
  if (document.activeElement !== target) target.focus();
  void showContextMenu(fieldMenu());
}

export function startContextMenus(): void {
  window.addEventListener("keydown", () => (byKey = true), true);
  window.addEventListener("pointerdown", () => (byKey = false), true);
  // Before the window, where start.ts turns the web view's menu away.
  document.addEventListener("contextmenu", openFieldMenu);
  registerCommand({ id: "twominal.showContextMenu", title: t("Show Context Menu"), category: t("View"), run: openFocusedMenu });
}

export async function showContextMenu(items: readonly ContextMenuItem[]): Promise<void> {
  const options = nativeItems(items);
  if (options.length === 0) return;
  const at = atFocus();
  // The previous menu's resources go once a new one opens.
  void open?.close();
  open = await Menu.new({ items: options });
  await open.popup(at && new LogicalPosition(at.x, at.y + (await heightAbovePage().catch(() => 0))));
}
