// Workbench commands. Handlers live in VS Code's command registry (bundled in
// Monaco), so keybindings, menus and the command palette all run the same
// thing; this module adds the metadata the palette and menus show.

import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands";
import { toDisposable, type Disposable } from "../base/event";
import { t } from "../base/l10n";
import { commandService } from "./services";
import { notifications } from "./notifications/notifications";
import { errorMessage } from "../platform/ipc";

/** A codicon, or files of pictures for the two appearances. */
export type CommandIcon = string | { light: string; dark: string };

export interface CommandDescriptor {
  id: string;
  title: string;
  /** Where the place says the rest, as under "New File...". */
  shortTitle?: string;
  /** In a toolbar or a menu. */
  icon?: CommandIcon;
  /** Shown before the title in the command palette, e.g. "View". */
  category?: string;
  /** Listed in the command palette. Default true. */
  f1?: boolean;
  /** A `when` clause; while false the palette hides the command. */
  precondition?: string;
  /** Only the user runs it, not an extension, a task or a link: an agent can have a hand in all of those, and must not answer for the user (SEC-1). */
  userOnly?: boolean | (() => boolean);
  run: (...args: any[]) => unknown;
}

const descriptors = new Map<string, CommandDescriptor>();

export function registerCommand(descriptor: CommandDescriptor): Disposable {
  descriptors.set(descriptor.id, descriptor);
  const registration = CommandsRegistry.registerCommand(descriptor.id, (_accessor, ...args) =>
    descriptor.run(...args),
  );
  return toDisposable(() => {
    registration.dispose();
    if (descriptors.get(descriptor.id) === descriptor) descriptors.delete(descriptor.id);
  });
}

/** Every command with a title, for the Keyboard Shortcuts editor. */
export function titledCommands(): CommandDescriptor[] {
  return [...descriptors.values()];
}

export function getCommand(id: string): CommandDescriptor | undefined {
  return descriptors.get(id);
}

export function commandLabel(command: CommandDescriptor): string {
  return command.category ? `${command.category}: ${command.title}` : command.title;
}

/** Runs a command for an extension, a task or a link. Rejects if only the user may. */
export async function runForOthers<T = unknown>(id: string, ...args: unknown[]): Promise<T | undefined> {
  const userOnly = descriptors.get(id)?.userOnly;
  if (typeof userOnly === "function" ? userOnly() : userOnly) throw new Error(t("Only you can run the command '{0}', with a key, a button or the command palette.", id));
  return commandService().executeCommand<T>(id, ...args);
}

/** Follows a link that runs a command, and reports failures as notifications. */
export function followCommandLink({ id, args }: { id: string; args: unknown[] }): void {
  runForOthers(id, ...args).catch((error: unknown) => notifications.error(errorMessage(error)));
}

/** Runs a command and reports failures as notifications. */
export async function executeCommand<T = unknown>(id: string, ...args: unknown[]): Promise<T | undefined> {
  try {
    return await commandService().executeCommand<T>(id, ...args);
  } catch (err) {
    notifications.error(errorMessage(err));
    return undefined;
  }
}
