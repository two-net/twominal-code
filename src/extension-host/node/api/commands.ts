// vscode.commands: an extension's commands, and running any (SRS EXT-6).

import type { HostServices } from "../../protocol/services";
import type { Extension } from "../extension";
import type { Api, Host } from "../host";
import { Owned } from "../references";
import { Disposable } from "./events";

interface Registered {
  extension: Extension;
  run: (...args: never[]) => unknown;
}

/** Commands of the app that have another form for extensions, with what they give back. */
export type BuiltInCommand = (extension: Extension, args: unknown[]) => unknown;

export class Commands {
  private readonly registered = new Map<string, Registered>();
  /** Filled by the parts of the API that they are about. */
  readonly builtIn = new Map<string, BuiltInCommand>();

  constructor(private readonly host: Host) {}

  readonly service: HostServices["commands"] = {
    run: async (id, args) => {
      // It may be what starts the extension.
      if (!this.registered.has(id)) await this.host.activator.activateByEvent(`onCommand:${id}`);
      const extension = this.registered.get(id)?.extension;
      return this.run(id, args.map((arg) => (arg instanceof Owned && extension ? arg.for(extension) : arg)));
    },
  };

  private run(id: string, args: unknown[]): unknown {
    const command = this.registered.get(id);
    if (!command) throw new Error(`command '${id}' not found`);
    return command.extension.run(() => command.run(...(args as never[])));
  }

  register(extension: Extension, id: string, run: Registered["run"]): Disposable {
    if (typeof id !== "string" || !id.trim()) throw new Error("invalid id");
    if (typeof run !== "function") throw new Error("Illegal argument: callback must be a function");
    if (this.registered.has(id)) throw new Error(`command '${id}' already exists`);
    const command = { extension, run };
    this.registered.set(id, command);
    this.host.window.commands.onRegistered(id, extension.data.builtin);
    return new Disposable(() => {
      if (this.registered.get(id) !== command) return;
      this.registered.delete(id);
      this.host.window.commands.onUnregistered(id);
    });
  }

  async execute(extension: Extension, id: string, args: unknown[]): Promise<unknown> {
    // One of another extension in this host gets the very objects, functions and all.
    if (this.registered.has(id)) return this.run(id, args);
    const builtIn = this.builtIn.get(id);
    if (builtIn) return builtIn(extension, args);
    return this.host.window.commands.run(id, args);
  }

  async all(withInternal: boolean): Promise<string[]> {
    const ids = new Set([...this.registered.keys(), ...this.builtIn.keys(), ...(await this.host.window.commands.all())]);
    return [...ids].filter((id) => withInternal || !id.startsWith("_"));
  }

  api(extension: Extension, activeEditor: () => unknown, edit: (editor: never, run: (edit: never) => void) => Thenable<boolean>): Api["commands"] {
    return {
      registerCommand: (id, callback, thisArg) => this.register(extension, id, (...args: never[]) => callback.apply(thisArg, args)),
      registerTextEditorCommand: (id, callback, thisArg) =>
        this.register(extension, id, async (...args: never[]) => {
          const editor = activeEditor();
          // As in VS Code, it does nothing without an editor.
          if (!editor) return this.host.log("warn", `Cannot execute ${id} because there is no active text editor.`, extension.id);
          const done = await edit(editor as never, (builder) => callback.apply(thisArg, [editor as never, builder, ...args]));
          if (!done) this.host.log("warn", `Edits from command ${id} were not applied.`, extension.id);
        }),
      executeCommand: <T>(id: string, ...args: unknown[]) => this.execute(extension, id, args) as Thenable<T>,
      getCommands: (filterInternal = false) => this.all(!filterInternal),
    };
  }
}
