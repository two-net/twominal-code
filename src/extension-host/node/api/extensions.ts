// vscode.extensions: the extensions there are, and what they offer each
// other (SRS EXT-6, EXT-7).

import type * as vscode from "vscode";
import type { ExtensionData, HostServices } from "../../protocol/services";
import type { Extension } from "../extension";
import type { Api, Host } from "../host";
import { ExtensionKind } from "./enums";
import { EventEmitter } from "./events";

export class ExtensionList {
  private readonly changed = new EventEmitter<void>();
  private readonly objects = new Map<Extension, vscode.Extension<unknown>>();
  /** Called when the list has changed. */
  onList: () => void = () => undefined;

  constructor(private readonly host: Host) {}

  readonly service: HostServices["extensions"] = {
    activateByEvent: (event) => this.host.activator.activateByEvent(event),
    stats: async () => this.host.activator.stats(),
    change: (added, removed) => this.change(added, removed),
  };

  private async change(added: readonly ExtensionData[], removed: readonly string[]): Promise<string[]> {
    const { extensions, activator } = this.host;
    const still: string[] = [];
    for (const id of removed) {
      const extension = extensions.get(id);
      if (!extension) continue;
      // What runs cannot be taken back: Node.js keeps modules.
      if (activator.isStarted(extension) && extension.manifest.main) still.push(extension.id);
      else extensions.remove(id);
    }
    const fresh = added.filter(({ id }) => {
      const known = extensions.get(id);
      if (known) still.push(id);
      return !known;
    });
    const made = fresh.map((data) => extensions.add(data));
    this.onList();
    if (made.length || removed.length) this.changed.fire();
    // Nobody waits for them to start.
    void activator.catchUp(made);
    return [...new Set(still)];
  }

  object(extension: Extension): vscode.Extension<any> {
    let object = this.objects.get(extension);
    if (!object) {
      const { activator } = this.host;
      object = Object.freeze({
        id: extension.id,
        extensionUri: extension.uri,
        extensionPath: extension.data.path,
        packageJSON: extension.data.manifest,
        extensionKind: ExtensionKind.UI,
        get isActive() {
          return activator.isActive(extension);
        },
        get exports() {
          return activator.exportsOf(extension);
        },
        activate: async () => (await activator.activate(extension, "api")).exports,
      });
      this.objects.set(extension, object);
    }
    return object;
  }

  api(own: Extension): Api["extensions"] {
    const { extensions } = this.host;
    const list = this;
    return {
      getExtension: (id: string) => {
        const found = extensions.get(id);
        return found && list.object(found);
      },
      get all() {
        return extensions.all.map((extension) => list.object(extension));
      },
      get onDidChange() {
        return own.event(list.changed.event);
      },
    } as Api["extensions"];
  }
}
