// Menus that more than one part of the app adds to (SRS EXT-5). They have
// VS Code's names, such as "explorer/context", and its groups. The place that
// shows a menu has items of its own, and gets those of extensions with them.

import { signal } from "@preact/signals";
import { MenuId, MenuRegistry } from "monaco-editor/platform/actions/common/actions";
import { ContextKeyExpr, type ContextKeyExpression, type IContextKeyService } from "monaco-editor/platform/contextkey/common/contextkey";
import { DisposableStore, toDisposable, type Disposable } from "../base/event";
import { getCommand, titledCommands, type CommandDescriptor, type CommandIcon } from "./commands";
import { contextKeyService } from "./services";
import type { ContextMenuItem } from "./ui/contextMenu";

export interface MenuItem {
  /** One of these two. */
  command?: string;
  submenu?: string;
  /** Runs instead while Alt is held. */
  alt?: string;
  when?: string;
  /** A `when` clause: whether it is on, for what can be switched on and off. */
  toggled?: string;
  /** "navigation" comes first and, in a toolbar, is what shows there. */
  group?: string;
  order?: number;
}

export interface Submenu {
  id: string;
  label: string;
  icon?: CommandIcon;
}

const menus = new Map<string, MenuItem[]>();
const submenus = new Map<string, Submenu>();
/** The context keys that decide about items. */
const keys = new Set<string>();
/** Goes up when a menu may have other items. */
export const menusVersion = signal(0);

/** Menus that Monaco shows itself. */
const MONACO: Readonly<Record<string, MenuId>> = { "editor/context": MenuId.EditorContext };

const expressions = new Map<string, ContextKeyExpression | undefined>();
function expression(when: string | undefined): ContextKeyExpression | undefined {
  if (!when) return undefined;
  if (!expressions.has(when)) expressions.set(when, ContextKeyExpr.deserialize(when));
  return expressions.get(when);
}

/** Values of context keys that hold only for what a menu is about. */
export type MenuContext = Readonly<Record<string, unknown>>;

/** Whether a `when` clause holds. `context` counts before `base`, which is the window's if it is not given. */
export function holds(when: string | undefined, context: MenuContext = {}, base: IContextKeyService = contextKeyService()): boolean {
  const own = expression(when);
  return !own || own.evaluate({ getValue: (key) => (Object.hasOwn(context, key) ? context[key] : base.getContextKeyValue(key)) });
}

export function registerMenuItems(menu: string, items: readonly MenuItem[]): Disposable {
  const added = [...items];
  menus.set(menu, [...(menus.get(menu) ?? []), ...added]);
  const store = new DisposableStore();
  store.add(
    toDisposable(() => {
      menus.set(menu, (menus.get(menu) ?? []).filter((item) => !added.includes(item)));
      menusVersion.value++;
    }),
  );
  for (const item of added) for (const clause of [item.when, item.toggled]) watchContextKeys(clause);
  // An item may come before its command, so Monaco's get theirs when they are looked at.
  if (MONACO[menu]) store.add(addToMonaco(MONACO[menu], added));
  menusVersion.value++;
  return store;
}

function addToMonaco(menu: MenuId, items: readonly MenuItem[]): Disposable {
  const store = new DisposableStore();
  for (const item of items) {
    const common = { when: expression(item.when), group: item.group, order: item.order };
    const submenu = item.submenu ? submenus.get(item.submenu) : undefined;
    const command = item.command ? getCommand(item.command) : undefined;
    if (submenu) store.add(MenuRegistry.appendMenuItem(menu, { ...common, title: submenu.label, submenu: monacoSubmenu(submenu.id, store) }));
    else if (command) store.add(MenuRegistry.appendMenuItem(menu, { ...common, command: { id: command.id, title: command.title, precondition: expression(command.precondition) } }));
  }
  return store;
}

let submenuCount = 0;
/** Monaco's own copy of a submenu, as it is now. */
function monacoSubmenu(id: string, store: DisposableStore): MenuId {
  const menu = new MenuId(`twominal.submenu.${submenuCount++}`);
  store.add(addToMonaco(menu, menus.get(id) ?? []));
  return menu;
}

export function registerSubmenu(submenu: Submenu): Disposable {
  submenus.set(submenu.id, submenu);
  menusVersion.value++;
  return toDisposable(() => {
    if (submenus.get(submenu.id) === submenu) submenus.delete(submenu.id);
    menusVersion.value++;
  });
}

export interface ResolvedItem {
  label: string;
  icon?: CommandIcon;
  group: string;
  command?: string;
  alt?: string;
  enabled: boolean;
  /** Only for what can be switched on and off. */
  checked?: boolean;
  /** Those of a submenu. */
  items?: ResolvedItem[];
}

/** A group can have parts, such as "navigation/execute". */
export const inGroup = (group: string, name: string): boolean => group === name || group.startsWith(`${name}/`);

/** VS Code's order of groups: "navigation" first, then by name, then what is in none. */
export function compareGroups(a: string, b: string): number {
  if (a === b) return 0;
  if (!a || !b) return a ? -1 : 1;
  const [first, second] = [inGroup(a, "navigation"), inGroup(b, "navigation")];
  if (first !== second) return first ? -1 : 1;
  return a < b ? -1 : 1;
}

/** The items of a menu that apply now, in order. */
export function menuItems(menu: string, context?: MenuContext, base?: IContextKeyService, around: readonly string[] = []): ResolvedItem[] {
  const found = (menus.get(menu) ?? []).flatMap((item): (ResolvedItem & { order: number })[] => {
    if (!holds(item.when, context, base)) return [];
    const common = { group: item.group ?? "", order: item.order ?? 0 };
    if (item.submenu) {
      const submenu = submenus.get(item.submenu);
      // One could be inside itself.
      const items = submenu && !around.includes(submenu.id) ? menuItems(submenu.id, context, base, [...around, submenu.id]) : [];
      return submenu && items.length ? [{ ...common, label: submenu.label, icon: submenu.icon, enabled: true, items }] : [];
    }
    const command = item.command ? getCommand(item.command) : undefined;
    return command ? [{ ...common, label: command.title, icon: command.icon, command: command.id, alt: item.alt, enabled: holds(command.precondition, context, base), ...(item.toggled && { checked: holds(item.toggled, context, base) }) }] : [];
  });
  return found.sort((a, b) => compareGroups(a.group, b.group) || a.order - b.order || a.label.localeCompare(b.label));
}

/** Items as a context menu shows them, with a line between the groups. */
export function asContextMenu(items: readonly ResolvedItem[], args: readonly unknown[]): ContextMenuItem[] {
  return items.flatMap((item, i): ContextMenuItem[] => {
    const look = { label: item.label, enabled: item.enabled, ...(item.checked !== undefined && { checked: item.checked }) };
    const one: ContextMenuItem = item.items ? { ...look, items: asContextMenu(item.items, args) } : { ...look, command: item.command!, args: [...args] };
    return i > 0 && items[i - 1]!.group !== item.group ? ["-", one] : [one];
  });
}

/**
 * The items of the place that shows the menu, with those of extensions in
 * their groups. In `own`, `{ group }` starts one; its name is VS Code's.
 * `without`: a group that a toolbar shows as buttons.
 */
export function contextMenu(menu: string, own: readonly ContextMenuItem[], { context, base, args = [], without }: { context?: MenuContext; base?: IContextKeyService; args?: readonly unknown[]; without?: string } = {}): ContextMenuItem[] {
  const groups = new Map<string, ContextMenuItem[]>();
  const groupOf = (name: string) => {
    if (!groups.has(name)) groups.set(name, []);
    return groups.get(name)!;
  };
  let current = "navigation";
  for (const item of own) {
    if (typeof item === "object" && "group" in item) current = item.group;
    else groupOf(current).push(item);
  }
  for (const item of menuItems(menu, context, base)) if (without === undefined || !inGroup(item.group, without)) groupOf(item.group).push(...asContextMenu([item], args));
  return [...groups].sort(([a], [b]) => compareGroups(a, b)).flatMap(([, items]) => ["-" as const, ...items]);
}

/** An editor's own context keys, such as `editorLangId`, with the window's behind them. */
export function contextOfEditor(editor: object | undefined): IContextKeyService | undefined {
  return (editor as { contextKeyService?: IContextKeyService } | undefined)?.contextKeyService;
}

let activeContext: () => IContextKeyService | undefined = () => undefined;
/** Where the context keys of the active editor are, such as `editorLangId`. */
export function setActiveContext(active: () => IContextKeyService | undefined): void {
  activeContext = active;
}

/** Commands the palette may list now: titled, `f1`, and nothing says otherwise. `context`: where the focus was before. */
export function paletteCommands(context: MenuContext = {}): CommandDescriptor[] {
  const base = activeContext();
  const shown = new Map<string, boolean>();
  for (const { command, when } of menus.get("commandPalette") ?? []) if (command) shown.set(command, shown.get(command) === true || holds(when, context, base));
  return titledCommands().filter((command) => command.f1 !== false && shown.get(command.id) !== false && holds(command.precondition, context, base));
}

/**
 * Monaco's commands that are not actions of an editor, such as Paste, Undo
 * and "Go to Definition". Monaco names them in the menu of its own palette,
 * and nowhere else.
 */
export function monacoCommands(): { id: string; label: string; when: string | undefined }[] {
  return MenuRegistry.getMenuItems(MenuId.CommandPalette).flatMap(({ command, when }) =>
    command && !getCommand(command.id) ? [{ id: command.id, label: typeof command.title === "string" ? command.title : command.title.value, when: when?.serialize() || undefined }] : [],
  );
}

/** Those the palette may list now. */
export const monacoPaletteCommands = (context: MenuContext = {}) => monacoCommands().filter(({ when }) => holds(when, context, activeContext()));

/** Tells about changes of the context that can change a menu. After `startMenus`, for the window's own context. */
export function followContext(base: IContextKeyService, changed: () => void): Disposable {
  return base.onDidChangeContext((e) => {
    if (e.affectsSome(keys)) changed();
  });
}

/** Has `menusVersion` follow the context keys of a `when` clause. */
export function watchContextKeys(when: string | undefined): void {
  expression(when)?.keys().forEach((key) => keys.add(key));
}

export function startMenus(): void {
  followContext(contextKeyService(), () => menusVersion.value++);
}
