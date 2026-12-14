// Commands between the window and the extension host (SRS EXT-6).

import { CommandsRegistry } from "monaco-editor/platform/commands/common/commands";
import { effect, type ReadonlySignal } from "@preact/signals";
import { DisposableStore, type Disposable } from "../../../base/event";
import { t } from "../../../base/l10n";
import type { ExtensionEntry } from "../../../extension-host/client/catalog";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { WindowServices } from "../../../extension-host/protocol/services";
import { runForOthers } from "../../commands";
import { contextKeyService } from "../../services";
import { awaitedCommands, declaredCommands, type CommandRunner } from "../commandPoints";
import { objects } from "../contributions";

/** `setContext`: extensions make up keys for the `when` clauses of their menus, keys and views. */
function contextCommand(): DisposableStore {
  const store = new DisposableStore();
  const keys = new Map<string, ReturnType<ReturnType<typeof contextKeyService>["createKey"]>>();
  const set = (_accessor: unknown, name: unknown, value: unknown) => {
    if (typeof name !== "string" || !name) throw new Error(t("setContext needs the name of a key."));
    if (!keys.has(name)) keys.set(name, contextKeyService().createKey(name, undefined));
    keys.get(name)!.set(value);
  };
  for (const id of ["setContext", "_setContext"]) store.add(CommandsRegistry.registerCommand(id, set));
  // The next host starts without them.
  store.add({ dispose: () => keys.forEach((key) => key.reset()) });
  return store;
}

export function commandServices({ host, store }: HostRun): WindowServices["commands"] {
  const registered = new Map<string, Disposable>();
  store.add(contextCommand());
  return {
    onRegistered: (id, modest) => {
      // What a manifest declares gets to the host already, and has a title.
      if (declaredCommands.has(id) || (modest && CommandsRegistry.getCommand(id))) return;
      // The newest one counts: an extension can take over a command of the app, such as "type".
      registered.set(id, store.add(CommandsRegistry.registerCommand(id, (_accessor, ...args) => host.commands.run(id, args))));
    },
    onUnregistered: (id) => {
      registered.get(id)?.dispose();
      registered.delete(id);
    },
    run: (id, args) => runForOthers(id, ...args),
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
