import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encode, MessageReader, NO_TYPES } from "../protocol/codec";
import { Rpc } from "../protocol/rpc";
import type { InitData, WatchdogMessage, WindowServices } from "../protocol/services";
import { ExtensionHostClient, type HostListeners, type HostProcess } from "./hostClient";

/** The host's end, without a process. */
class FakeHost implements HostProcess {
  readonly events: string[] = [];
  readonly sizes: number[] = [];
  stopped: boolean | undefined;
  readonly rpc: Rpc<WindowServices>;
  private readonly reader: MessageReader;

  constructor(readonly listeners: HostListeners) {
    this.rpc = new Rpc<WindowServices>({ types: NO_TYPES, send: (message) => listeners.onMessages(message), onError: (_text, error) => errors.push(error) });
    this.reader = new MessageReader((message) => this.rpc.receive(message));
    this.rpc.serve({
      lifecycle: { start: async () => void this.events.push("start"), run: async () => void this.events.push("run") },
      extensions: { activateByEvent: async (event: string) => void this.events.push(event) },
      commands: { run: async (id: string) => id },
    });
  }

  async send(messages: Uint8Array): Promise<void> {
    this.sizes.push(messages.length);
    await Promise.resolve();
    this.reader.read(messages);
  }
  async stop(now: boolean): Promise<void> {
    this.stopped = now;
    this.listeners.onExit("code 0");
  }
  bark(message: WatchdogMessage): void {
    this.listeners.onWatchdog(encode(message, NO_TYPES));
  }
}

let hosts: FakeHost[];
let errors: unknown[];
let crashes: [string, boolean][];
let blocked: unknown[];
let disposed: number;
let launch: (listeners: HostListeners) => Promise<HostProcess>;
let client: ExtensionHostClient;

beforeEach(() => {
  [hosts, errors, crashes, blocked, disposed] = [[], [], [], [], 0];
  launch = async (listeners) => {
    const host = new FakeHost(listeners);
    hosts.push(host);
    return host;
  };
  client = new ExtensionHostClient({
    types: NO_TYPES,
    launch: (listeners) => launch(listeners),
    init: () => ({}) as InitData,
    services: ({ store }) => {
      store.add({ dispose: () => void disposed++ });
      return {} as WindowServices;
    },
    onError: (_text, error) => errors.push(error),
    onOutput: () => undefined,
    onBlocked: (one) => blocked.push(one),
    onStarted: () => undefined,
    onCrash: (how, again) => crashes.push([how, again]),
  });
});
afterEach(() => vi.useRealTimers());

describe("the extension host from the window's side (EXT-8)", () => {
  it("starts the host with what happened before, and sends what comes at once in one go", async () => {
    await client.activateByEvent("onLanguage:python");
    expect(client.state.value).toBe("off");
    await client.start();
    expect(client.state.value).toBe("running");
    await vi.waitFor(() => expect(hosts[0]!.events).toEqual(["start", "run", "onLanguage:python"]));
    const before = hosts[0]!.sizes.length;
    const { host } = client.run!;
    expect(await Promise.all(["a", "b", "c"].map((id) => host.commands.run(id, [])))).toEqual(["a", "b", "c"]);
    // The first goes at once, the others together.
    expect(hosts[0]!.sizes.length - before).toBeLessThanOrEqual(2);
  });

  it("starts it again after a crash, without what it had put into the window, but not for ever", async () => {
    await client.activateByEvent("onView:x");
    await client.activateByEvent("onCommand:once");
    await client.start();
    const call = client.run!.host.extensions.stats();
    hosts[0]!.listeners.onExit("signal 9");
    await expect(call).rejects.toThrow("The extension host has stopped.");
    expect(disposed).toBe(1);
    await client.start();
    await vi.waitFor(() => expect(hosts[1]!.events).toEqual(["start", "run", "onView:x"]));
    hosts[1]!.listeners.onExit("signal 9");
    await client.start();
    hosts[2]!.listeners.onExit("signal 9");
    expect(crashes).toEqual([
      ["signal 9", true],
      ["signal 9", true],
      ["signal 9", false],
    ]);
    expect([hosts.length, client.state.value, client.run]).toEqual([3, "failed", undefined]);
    // The user can still have it started.
    await client.restart();
    expect(client.state.value).toBe("running");
    hosts[3]!.listeners.onExit("code 1");
    expect(crashes.at(-1)).toEqual(["code 1", true]);
  });

  it("does not count crashes that are long ago", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await client.start();
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(Date.now() + 3 * 60_000);
      hosts.at(-1)!.listeners.onExit("code 1");
      await client.start();
    }
    expect(crashes.every(([, again]) => again)).toBe(true);
  });

  it("restarts without taking that for a crash", async () => {
    await client.start();
    await client.restart(true);
    expect([hosts.length, hosts[0]!.stopped, crashes, disposed]).toEqual([2, true, [], 1]);
    // The old one has nothing to say any more.
    hosts[0]!.bark({ kind: "blocked", seconds: 3 });
    expect(blocked.filter(Boolean)).toEqual([]);
  });

  it("tells when an extension keeps it from answering", async () => {
    await client.start();
    hosts[0]!.bark({ kind: "blocked", seconds: 3, extension: "test.busy" });
    hosts[0]!.bark({ kind: "running" });
    expect(blocked).toEqual([{ seconds: 3, extension: "test.busy" }, undefined]);
  });

  it("says why it cannot be started", async () => {
    launch = async () => {
      throw new Error("node is missing");
    };
    await expect(client.start()).rejects.toThrow("node is missing");
    expect([client.state.value, errors.length]).toEqual(["failed", 1]);
    await expect(client.activateByEvent("*")).resolves.toBeUndefined();
  });
});
