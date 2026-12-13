// Links to the app that an extension handles (SRS EXT-6), such as at the
// end of a sign-in in the browser.

import type * as vscode from "vscode";
import type { HostLinks } from "../../protocol/accounts";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { Disposable } from "./events";

/** How long an extension may take from its start until it handles links, in ms. */
const LIMIT = 30_000;

export class Links {
  private readonly handlers = new Map<Extension, vscode.UriHandler>();
  /** Who waits for an extension to have one. */
  private readonly waiting = new Map<Extension, (() => void)[]>();

  constructor(private readonly host: Host) {}

  readonly service: HostLinks = {
    open: async (id, uri) => {
      const extension = this.host.extensions.get(id);
      if (!extension) throw new Error(`The extension '${id}' is not there.`);
      await this.host.activator.activate(extension, "onUri");
      if (!this.handlers.has(extension)) await this.handlerOf(extension);
      const handler = this.handlers.get(extension);
      if (!handler) throw new Error(`The extension '${id}' does not handle links.`);
      await extension.run(() => handler.handleUri(uri as vscode.Uri));
    },
  };

  private handlerOf(extension: Extension): Promise<void> {
    return new Promise((done) => {
      const timer = setTimeout(done, LIMIT);
      const found = () => {
        clearTimeout(timer);
        done();
      };
      this.waiting.set(extension, [...(this.waiting.get(extension) ?? []), found]);
    });
  }

  register(extension: Extension, handler: vscode.UriHandler): Disposable {
    if (this.handlers.has(extension)) throw new Error(`Protocol handler already registered for extension ${extension.id}`);
    this.handlers.set(extension, handler);
    for (const found of this.waiting.get(extension) ?? []) found();
    this.waiting.delete(extension);
    return new Disposable(() => {
      if (this.handlers.get(extension) === handler) this.handlers.delete(extension);
    });
  }
}
