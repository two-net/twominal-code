// The contribution points for commands and where they are: menus and keys
// (SRS EXT-5). The command itself is in the extension's program, so these do
// nothing until there is something to run it (`setCommandRunner`).

import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands";
import { DisposableStore, toDisposable, type Disposable } from "../../base/event";
import { registerCommand, type CommandIcon } from "../commands";
import { contributeKeybindings, type ExtensionKeybinding } from "../keybindings/contributed";
import { registerMenuItems, registerSubmenu, type MenuItem } from "../menus";
import { contributionPoint, isObject, objects, text, type Contributor } from "./contributions";

/** Starts the extension if it does not run yet, and gives the command to it. */
export type CommandRunner = (extension: string, command: string, args: unknown[]) => Promise<unknown>;
let runner: CommandRunner | undefined;
export function setCommandRunner(run: CommandRunner | undefined): void {
  runner = run;
}

/** Whether programs of extensions can run. What is of no use without one is left out until then. */
export const programsRun = (): boolean => runner !== undefined;

/** The commands of manifests. Those that nobody declared are not here. */
export const declaredCommands: ReadonlySet<string> = new Set<string>();
const declared = declaredCommands as Set<string>;

/** Commands that are there only until somebody brings them. */
export const awaitedCommands = new Set<string>();

/** An icon as a manifest names it: "$(name)", or one file or two. */
export function commandIcon(extension: Pick<Contributor, "file">, value: unknown): CommandIcon | undefined {
  const codicon = typeof value === "string" ? /^\$\(([a-z0-9-]+)(?:~spin)?\)$/i.exec(value)?.[1] : undefined;
  if (codicon) return codicon;
  const [light, dark] = isObject(value) ? [extension.file(value.light), extension.file(value.dark)] : [extension.file(value), undefined];
  return light || dark ? { light: (light ?? dark)!, dark: (dark ?? light)! } : undefined;
}

/** "navigation@2": the group and the place in it. */
export function menuGroup(value: unknown): Pick<MenuItem, "group" | "order"> {
  const found = typeof value === "string" ? /^(.*?)(?:@(-?\d+(?:\.\d+)?))?$/.exec(value) : null;
  return { group: found?.[1] || undefined, order: found?.[2] === undefined ? undefined : Number(found[2]) };
}

/** Where manifests and the app have other names for the same menu. */
const MENU_NAMES: Readonly<Record<string, string>> = { "editor/context/copy": "editor/context", "editor/context/share": "editor/context", "explorer/context/share": "explorer/context", "editor/title/context/share": "editor/title/context" };

export function registerCommandPoints(): void {
  contributionPoint("commands", (extension, value) => {
    const store = new DisposableStore();
    if (!runner) return store;
    for (const command of objects(value)) {
      const id = text(command.command);
      const title = text(command.title);
      if (!id || !title) {
        extension.warn(`The command ${id ?? ""} needs an id and a title.`);
        continue;
      }
      // One that the app has already stays the app's.
      if (CommandsRegistry.getCommand(id) && !awaitedCommands.has(id)) continue;
      declared.add(id);
      store.add(toDisposable(() => declared.delete(id)));
      store.add(
        registerCommand({
          id,
          title,
          shortTitle: text(command.shortTitle),
          category: text(command.category),
          icon: commandIcon(extension, command.icon),
          precondition: text(command.enablement),
          run: (...args) => runner?.(extension.id, id, args),
        }),
      );
    }
    return store;
  });

  contributionPoint("submenus", (extension, value) => {
    const store = new DisposableStore();
    for (const submenu of objects(value)) {
      const id = text(submenu.id);
      if (id) store.add(registerSubmenu({ id, label: text(submenu.label) ?? id, icon: commandIcon(extension, submenu.icon) }));
    }
    return store;
  });

  contributionPoint("menus", (_extension, value) => {
    const store = new DisposableStore();
    // The editor's menu copies the submenus it has, so it comes when those are there.
    const all = Object.entries(isObject(value) ? value : {}).sort(([a], [b]) => Number(a.startsWith("editor/context")) - Number(b.startsWith("editor/context")));
    for (const [menu, items] of all) {
      const read = objects(items).map((item): MenuItem => ({ command: text(item.command), submenu: text(item.submenu), alt: text(item.alt), when: text(item.when), ...menuGroup(item.group) }));
      store.add(registerMenuItems(MENU_NAMES[menu] ?? menu, read));
    }
    return store;
  });

  contributionPoint("keybindings", (extension, value): Disposable | void => {
    if (!runner) return;
    const bindings = objects(value).flatMap((binding): ExtensionKeybinding[] => {
      const command = text(binding.command);
      return command ? [{ command, key: text(binding.key), mac: text(binding.mac), win: text(binding.win), linux: text(binding.linux), when: text(binding.when), args: binding.args }] : [];
    });
    const added = contributeKeybindings(extension, bindings);
    if (added.unreadable.length) extension.warn(`These keys cannot be read: ${added.unreadable.join(", ")}.`);
    return added;
  });
}
