// Workbench commands. Handlers live in VS Code's command registry (bundled in
// Monaco), so keybindings, menus and the command palette all run the same
// thing; this module adds the metadata the palette and menus show.

import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands";
import { ContextKeyExpr } from "monaco-editor/platform/contextkey/common/contextkey";
import { toDisposable, type Disposable } from "../base/event";
import { commandService, contextKeyService } from "./services";
import { notifications } from "./notifications/notifications";
import { errorMessage } from "../platform/ipc";

export interface CommandDescriptor {
  id: string;
  title: string;
  /** Shown before the title in the command palette, e.g. "View". */
  category?: string;
  /** Listed in the command palette. Default true. */
  f1?: boolean;
  /** A `when` clause; while false the palette hides the command. */
  precondition?: string;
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

/** Commands the palette may list now: titled, `f1`, precondition met. */
export function paletteCommands(): CommandDescriptor[] {
  const result: CommandDescriptor[] = [];
  for (const command of descriptors.values()) {
    if (command.f1 === false) continue;
    if (command.precondition) {
      const expr = ContextKeyExpr.deserialize(command.precondition);
      if (!contextKeyService().contextMatchesRules(expr)) continue;
    }
    result.push(command);
  }
  return result;
}

export function commandLabel(command: CommandDescriptor): string {
  return command.category ? `${command.category}: ${command.title}` : command.title;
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
