// The window's side of the extension host (SRS EXT-1, EXT-8): starts the
// process, talks to it, and starts it again when it ends by itself. What the
// two have to say to each other is in protocol/services.ts.

import { signal } from "@preact/signals";
import { DisposableStore } from "../../base/event";
import { t } from "../../base/l10n";
import { decode, join, MessageReader, type SharedTypes } from "../protocol/codec";
import { Rpc, type Remote } from "../protocol/rpc";
import type { HostServices, InitData, WatchdogMessage, WindowServices } from "../protocol/services";

/** After this many crashes within this time, the host is not started again by itself. */
const MAX_CRASHES = 3;
const CRASH_TIME = 5 * 60_000;
/** How long a host has to end: its extensions have 5 s to clean up. */
const END_LIMIT = 9000;

export interface HostProcess {
  send(messages: Uint8Array): Promise<void>;
  /** `now`: without time to clean up. */
  stop(now: boolean): Promise<void>;
}

export interface HostListeners {
  onMessages(bytes: Uint8Array): void;
  onWatchdog(bytes: Uint8Array): void;
  onOutput(text: string, error: boolean): void;
  /** Comes last. */
  onExit(how: string): void;
}

/** One life of the host, until it stops or crashes. */
export interface HostRun {
  readonly host: Remote<HostServices>;
  /** What the host put into the window goes with it. */
  readonly store: DisposableStore;
}

export interface HostClientOptions {
  launch(listeners: HostListeners): Promise<HostProcess>;
  types: SharedTypes;
  init(): InitData;
  services(run: HostRun): WindowServices;
  /** The host takes calls: now it has to hear what the window has open, before extensions start. */
  onStarted(run: HostRun): void;
  onError(text: string, error: unknown): void;
  onOutput(text: string, error: boolean): void;
  /** An extension keeps the host from answering; undefined when it answers again. */
  onBlocked(blocked: { seconds: number; extension?: string } | undefined): void;
  /** It ended by itself. `again`: it is being started again. */
  onCrash(how: string, again: boolean): void;
}

export type HostState =
  /** Nothing needs it, or it was stopped. */
  | "off"
  | "starting"
  | "running"
  /** It crashed too often, or could not be started. */
  | "failed";

interface Life extends HostRun {
  rpc: Rpc<HostServices>;
  /** When it takes calls. */
  ready: Promise<void>;
  process: Promise<HostProcess>;
  ended: Promise<void>;
}

/** Sends one batch at a time: this keeps the order, and what comes meanwhile goes together. */
function batches(process: () => Promise<HostProcess>, onError: (error: unknown) => void): (message: Uint8Array) => void {
  let waiting: Uint8Array[] = [];
  let sending = false;
  const send = async () => {
    sending = true;
    try {
      const to = await process();
      while (waiting.length) await to.send(join(waiting.splice(0)));
    } catch (error) {
      waiting = [];
      onError(error);
    }
    sending = false;
  };
  return (message) => {
    waiting.push(message);
    if (!sending) void send();
  };
}

export class ExtensionHostClient {
  readonly state = signal<HostState>("off");
  private life: Life | undefined;
  private crashes: number[] = [];
  /** What has happened in this window, for a host that starts later. */
  private readonly events = new Set<string>();

  constructor(private readonly options: HostClientOptions) {}

  /** The host that runs now or starts. */
  get run(): HostRun | undefined {
    return this.life;
  }

  /** Resolves when the host takes calls; undefined if there is none. */
  async whenReady(): Promise<HostRun | undefined> {
    const life = this.life;
    if (!life) return undefined;
    await life.ready;
    return life;
  }

  /** Tells the host something that extensions may wait for, such as "onLanguage:python". Done when those have started. */
  async activateByEvent(event: string): Promise<void> {
    // What a command does is asked for once, not again after a restart.
    if (!event.startsWith("onCommand:")) this.events.add(event);
    try {
      await (await this.whenReady())?.host.extensions.activateByEvent(event);
    } catch {
      // The host ended, which is said elsewhere. The next one gets the event.
    }
  }

  start(): Promise<void> {
    return (this.life ?? this.begin()).ready;
  }

  private begin(): Life {
    this.state.value = "starting";
    const { options } = this;
    let finish!: () => void;
    const ended = new Promise<void>((done) => (finish = done));
    const store = new DisposableStore();
    const send = batches(
      () => life.process,
      (error) => this.life === life && options.onError(t("Cannot reach the extension host"), error),
    );
    const rpc = new Rpc<HostServices>({ types: options.types, send, onError: options.onError });
    const messages = new MessageReader((message) => rpc.receive(message));
    const watchdog = new MessageReader((message) => {
      if (this.life !== life) return;
      const said = decode(message) as WatchdogMessage;
      options.onBlocked(said.kind === "blocked" ? { seconds: said.seconds, extension: said.extension } : undefined);
    });
    const close = (reason: string) => {
      rpc.close(reason);
      store.dispose();
      if (this.life === life) {
        this.life = undefined;
        options.onBlocked(undefined);
        return true;
      }
      return false;
    };
    const process = options.launch({
      onMessages: (bytes) => messages.read(bytes),
      onWatchdog: (bytes) => watchdog.read(bytes),
      onOutput: options.onOutput,
      onExit: (how) => {
        finish();
        // One that was told to stop is not this window's host any more.
        if (close("The extension host has stopped.")) this.crashed(how);
      },
    });
    const ready = process
      .then(async () => {
        rpc.serve(options.services(life));
        await rpc.remote.lifecycle.start(options.init());
        options.onStarted(life);
        await rpc.remote.lifecycle.run();
      })
      .then(
        () => {
          if (this.life !== life) return;
          this.state.value = "running";
          for (const event of this.events) void rpc.remote.extensions.activateByEvent(event).catch(() => undefined);
        },
        (error: unknown) => {
          // If it ended, that has been said.
          if (close("The extension host could not be started.")) {
            this.state.value = "failed";
            options.onError(t("The extension host could not be started"), error);
          }
          throw error;
        },
      );
    ready.catch(() => undefined);
    process.catch(finish);
    const life: Life = { host: rpc.remote, store, rpc, ready, process, ended };
    return (this.life = life);
  }

  private crashed(how: string): void {
    const now = Date.now();
    this.crashes = [...this.crashes.filter((at) => now - at < CRASH_TIME), now];
    const again = this.crashes.length < MAX_CRASHES;
    this.state.value = "failed";
    this.options.onCrash(how, again);
    if (again && !this.life) this.begin();
  }

  /** Ends the host. `now`: it is stuck. Resolves when it is gone. */
  async stop(now = false): Promise<void> {
    const life = this.life;
    if (!life) return;
    this.life = undefined;
    this.state.value = "off";
    this.options.onBlocked(undefined);
    life.rpc.close(t("The extension host has been stopped."));
    life.store.dispose();
    try {
      await (await life.process).stop(now);
    } catch {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([life.ended, new Promise((done) => (timer = setTimeout(done, END_LIMIT)))]);
    clearTimeout(timer);
  }

  /** Ends the host and starts another. Whoever asked for it starts counting crashes anew. */
  async restart(now = false): Promise<void> {
    this.crashes = [];
    await this.stop(now);
    await this.start();
  }
}
