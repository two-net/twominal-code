// When extensions start and how they end (SRS EXT-7): by the events their
// manifests name or imply, after those they depend on, each only once.

import type * as vscode from "vscode";
import { describeError } from "../protocol/codec";
import type { ExtensionStats } from "../protocol/services";
import { activationEvents } from "../manifest/activation";
import { reportError } from "./api/events";
import type { Extension, Extensions } from "./extension";
import { loadProgram, type ExtensionModule } from "./loader";
import { containedEvent } from "./workspaceContains";

/** Only manifests of the app's own extensions name it: see scripts/builtin-extensions.mjs. */
const FOR_OTHERS = "onOtherPrograms";

/** How long all extensions together have for cleaning up. */
const STOP_LIMIT = 5000;

interface Active {
  module: ExtensionModule;
  exports: unknown;
  context?: vscode.ExtensionContext;
}

export interface ActivatorOptions {
  extensions: Extensions;
  /** The workspace's, as paths. */
  folders: readonly string[];
  createContext(extension: Extension): Promise<vscode.ExtensionContext>;
  onStats(stats: ExtensionStats): void;
}

export class Activator {
  private readonly started = new Map<Extension, Promise<Active>>();
  private readonly active = new Map<Extension, Active>();
  private readonly events = new Map<Extension, Set<string>>();
  /** Events that have been: one that is enabled later has not missed them. */
  private readonly happened = new Set<string>();
  /** Nothing starts before the host knows what is open in the window. */
  private begin!: () => void;
  private readonly begun = new Promise<void>((done) => (this.begin = done));

  constructor(private readonly options: ActivatorOptions) {}

  isActive(extension: Extension): boolean {
    return this.active.has(extension);
  }
  exportsOf(extension: Extension): unknown {
    return this.active.get(extension)?.exports;
  }
  isStarted(extension: Extension): boolean {
    return this.started.has(extension);
  }

  private waitsFor(extension: Extension, event: string): boolean {
    let events = this.events.get(extension);
    if (!events) this.events.set(extension, (events = activationEvents(extension.manifest)));
    return events.has(event);
  }

  /** One that fails keeps none of the others from starting. */
  async activateByEvent(event: string): Promise<void> {
    this.happened.add(event);
    await this.begun;
    const waiting = this.options.extensions.all.filter((extension) => this.waitsFor(extension, event));
    await Promise.allSettled(waiting.map((extension) => this.activate(extension, event)));
  }

  /** What starts with the window: in three steps, so that the last of them find the others. */
  async startUp(): Promise<void> {
    this.begin();
    const helpers = this.startHelpers();
    await this.activateByEvent("*");
    await this.startContained(this.options.extensions.all);
    await helpers;
    await this.activateByEvent("onStartupFinished");
  }

  /** Those of the app that only do something for others start once there are others. */
  private async startHelpers(): Promise<void> {
    const others = this.options.extensions.all.some(({ data, manifest }) => !data.builtin && manifest.main);
    if (others && !this.happened.has(FOR_OTHERS)) await this.activateByEvent(FOR_OTHERS);
  }

  private async startContained(extensions: readonly Extension[]): Promise<void> {
    await Promise.allSettled(
      extensions.map(async (extension) => {
        const event = !this.started.has(extension) && (await containedEvent(extension, this.options.folders));
        if (event) await this.activate(extension, event);
      }),
    );
  }

  /** Extensions that came later get what they would have started with. */
  async catchUp(added: readonly Extension[]): Promise<void> {
    await this.startHelpers();
    await this.startContained(added);
    for (const event of this.happened) await Promise.allSettled(added.filter((extension) => this.waitsFor(extension, event)).map((extension) => this.activate(extension, event)));
  }

  activate(extension: Extension, reason: string, above: readonly Extension[] = []): Promise<Active> {
    let started = this.started.get(extension);
    if (!started) {
      started = this.start(extension, reason, above);
      this.started.set(extension, started);
      // Whoever asked is told; that nobody did is no error of the host's.
      started.catch(() => undefined);
    }
    return started;
  }

  private async start(extension: Extension, reason: string, above: readonly Extension[]): Promise<Active> {
    const { main } = extension.manifest;
    const stats: ExtensionStats = { id: extension.id, reason, state: "activating", loadTime: 0, activateTime: 0, busyTime: 0, longest: 0 };
    // One without a program does not run, and there is nothing to say about it.
    if (main) extension.stats = stats;
    try {
      await this.startDependencies(extension, above);
      if (!main) return this.finish(extension, { module: {}, exports: undefined });
      this.options.onStats(stats);
      const context = await this.options.createContext(extension);
      let from = performance.now();
      const module = await loadProgram(extension);
      stats.loadTime = performance.now() - from;
      from = performance.now();
      // Called as a method of the module, like any other exported function.
      const exports = typeof module.activate === "function" ? await extension.run(() => module.activate!(context)) : module;
      stats.activateTime = performance.now() - from;
      return this.finish(extension, { module, exports, context });
    } catch (error) {
      stats.state = "failed";
      stats.error = describeError(error).message;
      this.options.onStats(stats);
      extension.run(() => reportError(new Error(`Activating extension '${extension.id}' failed: ${stats.error}`, { cause: error })));
      throw error;
    }
  }

  private finish(extension: Extension, active: Active): Active {
    this.active.set(extension, active);
    if (extension.stats) {
      extension.stats.state = "active";
      this.options.onStats(extension.stats);
    }
    return active;
  }

  private async startDependencies(extension: Extension, above: readonly Extension[]): Promise<void> {
    for (const id of extension.manifest.extensionDependencies) {
      const needed = this.options.extensions.get(id);
      // VS Code's own are not all here, and few that name one cannot do without.
      if (!needed && id.startsWith("vscode.")) continue;
      if (!needed) throw new Error(`It needs the extension '${id}', which is not installed or is disabled.`);
      // Two that need each other: the one that was asked for first waits.
      if (needed === extension || above.includes(needed)) continue;
      try {
        await this.activate(needed, extension.id, [...above, extension]);
      } catch {
        throw new Error(`It needs the extension '${id}', which could not be started.`);
      }
    }
  }

  stats(): ExtensionStats[] {
    return [...this.started.keys()].flatMap((extension) => extension.stats ?? []);
  }

  /** Lets every extension clean up, those that others depend on last. */
  async stop(): Promise<void> {
    const all = [...this.active].reverse();
    this.active.clear();
    const stopped = Promise.allSettled(
      all.map(async ([extension, { module, context }]) => {
        try {
          if (typeof module.deactivate === "function") await extension.run(() => module.deactivate!());
        } catch (error) {
          extension.run(() => reportError(error));
        }
        for (const one of [...(context?.subscriptions ?? [])].reverse()) {
          try {
            await extension.run(() => one?.dispose());
          } catch (error) {
            extension.run(() => reportError(error));
          }
        }
      }),
    );
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([stopped, new Promise((done) => (timer = setTimeout(done, STOP_LIMIT)))]);
    clearTimeout(timer);
  }
}
