// Commands between the window and the extension host (SRS EXT-6).

import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands";
import { effect, type ReadonlySignal } from "@preact/signals";
import { DisposableStore, type Disposable } from "../../../base/event";
import type { ExtensionEntry } from "../../../extension-host/client/catalog";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { WindowServices } from "../../../extension-host/protocol/services";
import { commandService } from "../../services";
import { awaitedCommands, declaredCommands, type CommandRunner } from "../commandPoints";
import { objects } from "../contributions";

export function commandServices({ host, store }: HostRun): WindowServices["commands"] {
  const registered = new Map<string, Disposable>();
  return {
    onRegistered: (id) => {
      // What a manifest declares gets to the host already, and has a title.
      if (declaredCommands.has(id)) return;
      // The newest one counts: an extension can take over a command of the app, such as "type".
      registered.set(id, store.add(CommandsRegistry.registerCommand(id, (_accessor, ...args) => host.commands.run(id, args))));
    },
    onUnregistered: (id) => {
      registered.get(id)?.dispose();
      registered.delete(id);
    },
    run: (id, args) => commandService().executeCommand(id, ...args),
    all: async () => [...CommandsRegistry.getCommands().keys()],
  };
}

/**
 * Commands that an extension waits for without declaring them. A key or a
 * menu can have them, so they need to be there before the extension is.
 */
export function followAwaitedCommands(enabled: ReadonlySignal<readonly ExtensionEntry[]>, run: CommandRunner): void {
  let added = new DisposableStore();
  effect(() => {
    added.dispose();
    awaitedCommands.clear();
    added = new DisposableStore();
    for (const { id: extension, manifest } of enabled.value) {
      const declared = new Set(objects(manifest?.contributes.commands).map(({ command }) => command));
      for (const event of manifest?.activationEvents ?? []) {
        const id = event.startsWith("onCommand:") ? event.slice("onCommand:".length) : "";
        if (!id || declared.has(id) || CommandsRegistry.getCommand(id)) continue;
        awaitedCommands.add(id);
        added.add(CommandsRegistry.registerCommand(id, (_accessor, ...args) => run(extension, id, args)));
      }
    }
  });
}
