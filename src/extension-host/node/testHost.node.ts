// Starts the real extension host for tests, with small extensions and with
// the test in place of the window.

import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import { decode, MessageReader, type SharedTypes } from "../protocol/codec";
import { Rpc, type Remote } from "../protocol/rpc";
import type { ExtensionStats, HostServices, InitData, WatchdogMessage, WindowServices } from "../protocol/services";
import { launchProgram, type Launched } from "./launch.node";
import { makeExtension, type TestExtension } from "./testFiles.node";
import { sharedTypes } from "./sharedTypes";

const root = resolve(import.meta.dirname, "../../..");
const bundled = join(root, "src-tauri/resources/node", process.platform === "win32" ? "node.exe" : "node");

let built: Promise<string> | undefined;
/** The host as the app has it, built once for each file of tests. */
const buildHost = () =>
  (built ??= (async () => {
    const outDir = await mkdtemp(join(tmpdir(), "twominal-host-"));
    await build({ configFile: join(root, "vite.host.config.ts"), logLevel: "error", build: { outDir } });
    process.once("exit", () => void rm(outDir, { recursive: true, force: true }));
    return outDir;
  })());

/** Starts the host as the app has it. */
export const launchHost = async (on: Parameters<typeof launchProgram>[2]): Promise<Launched> => launchProgram(existsSync(bundled) ? bundled : process.execPath, join(await buildHost(), "main.mjs"), on);

type Partials<T> = { [K in keyof T]?: Partial<T[K]> };

export interface TestHost {
  rpc: Rpc<HostServices>;
  init: InitData;
  folder: string;
  lines: { level: string; text: string; extension?: string }[];
  stats: Map<string, ExtensionStats>;
  watchdog: WatchdogMessage[];
  output: string[];
  registered: Set<string>;
  process: ChildProcess;
  exited: Promise<number | null>;
  /** Ends the connection, as closing the window does. */
  leave(): void;
  dispose(): Promise<void>;
}

export async function startTestHost(extensions: Record<string, TestExtension>, options: { services?: Partials<WindowServices>; init?: Partial<InitData>; types?: SharedTypes; open?(host: Remote<HostServices>): void } = {}): Promise<TestHost> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "twominal-ext-")));
  const lines: TestHost["lines"] = [];
  const stats: TestHost["stats"] = new Map();
  const watchdog: WatchdogMessage[] = [];
  const output: string[] = [];
  const registered = new Set<string>();

  // It says nothing before it is told to start.
  const messages = new MessageReader((message) => rpc.receive(message));
  const barks = new MessageReader((message) => watchdog.push(decode(message) as WatchdogMessage));
  const launched = await launchHost({ messages: (bytes) => messages.read(bytes), watchdog: (bytes) => barks.read(bytes), output: (text) => output.push(text) });
  const rpc = new Rpc<HostServices>({ types: options.types ?? sharedTypes, send: launched.send, onError: (text, error) => lines.push({ level: "error", text: `${text}: ${String(error)}` }) });
  const exited = launched.exited.then((code) => (rpc.close("The extension host has stopped."), code));

  const services: Partials<WindowServices> = {
    ...options.services,
    commands: { onRegistered: (id) => void registered.add(id), onUnregistered: (id) => void registered.delete(id), all: async () => ["app.one", "_app.internal"], run: async (id, args) => ({ id, args }), ...options.services?.commands },
    extensions: { onStats: (one) => void stats.set(one.id, one), ...options.services?.extensions },
    log: { onLine: (level, text, extension) => void lines.push({ level, text, extension }), ...options.services?.log },
  };
  rpc.serve(services);
  const init: InitData = {
    app: { name: "Test", version: "0.0.0", uriScheme: "test", language: "en", sessionId: "s", machineId: "m", windowId: "w1" },
    extensions: await Promise.all(Object.entries(extensions).map(([name, extension]) => makeExtension(join(folder, "extensions"), name, extension))),
    workspace: { folders: [], trusted: true },
    shell: "/bin/sh", environment: {},
    paths: { data: join(folder, "data"), workspaceData: join(folder, "workspace"), logs: join(folder, "logs") },
    ...options.init,
  };
  await rpc.remote.lifecycle.start(init);
  options.open?.(rpc.remote);
  await rpc.remote.lifecycle.run();

  return {
    rpc,
    init,
    folder,
    lines,
    stats,
    watchdog,
    output,
    registered,
    process: launched.process,
    exited,
    leave: launched.leave,
    dispose: async () => {
      await launched.dispose();
      await exited;
      await rm(folder, { recursive: true, force: true });
    },
  };
}
