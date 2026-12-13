// What extensions gave back and will be asked for again: the items of a list
// that is shown, to say more about one of them, and commands whose arguments
// mean something only here. The window names them by two numbers, and says
// when it has no more use for a list.

import type * as vscode from "vscode";
import type { CommandData, KeptData } from "../protocol/languages";
import type { Extension } from "./extension";

/** The window may still run a command of a list that it has just given up. */
const LATE = 10_000;

export class KeptList<T = unknown> {
  readonly items: T[] = [];
  readonly commands: vscode.Command[] = [];
  constructor(
    readonly id: number,
    readonly extension: Extension,
  ) {}

  add(item: T): KeptData {
    return [this.id, this.items.push(item) - 1];
  }

  /** A command without arguments is known by its name alone. */
  command(command: vscode.Command | undefined): CommandData | undefined {
    if (!command || typeof command.command !== "string") return undefined;
    const data: CommandData = { id: command.command, title: String(command.title ?? ""), tooltip: command.tooltip };
    return command.arguments?.length ? { ...data, kept: [this.id, this.commands.push(command) - 1] } : data;
  }
}

export class KeptLists {
  private readonly lists = new Map<number, KeptList>();
  private last = 0;

  make<T>(extension: Extension): KeptList<T> {
    const list = new KeptList<T>(++this.last, extension);
    this.lists.set(list.id, list as KeptList);
    return list;
  }

  item([list, index]: KeptData): { list: KeptList; item: unknown } | undefined {
    const found = this.lists.get(list);
    return found && index in found.items ? { list: found, item: found.items[index] } : undefined;
  }

  command([list, index]: KeptData): { extension: Extension; command: vscode.Command } | undefined {
    const found = this.lists.get(list);
    const command = found?.commands[index];
    return command && { extension: found.extension, command };
  }

  release(id: number): void {
    setTimeout(() => this.lists.delete(id), LATE).unref();
  }
  /** One that nobody has heard of yet. */
  drop(list: KeptList): void {
    this.lists.delete(list.id);
  }
}
