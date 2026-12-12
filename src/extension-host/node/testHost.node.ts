// Starts the real extension host for tests, with small extensions and with
// the test in place of the window.

import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { build } from "vite";
import { decode, MessageReader, type SharedTypes } from "../protocol/codec";
import { Rpc, type Remote } from "../protocol/rpc";
import type { ExtensionData, ExtensionStats, HostServices, InitData, WatchdogMessage, WindowServices } from "../protocol/services";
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

export interface TestExtension {
  manifest?: Record<string, unknown>;
  /** By path in the extension's folder. */
  files?: Record<string, string>;
}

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

export async function writeFiles(folder: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text);
  }
}

/** An extension for tests: `test.<name>`, with a program if it has an "extension.js" or a `main`. */
export async function makeExtension(folder: string, name: string, { manifest = {}, files = {} }: TestExtension): Promise<ExtensionData> {
  const path = join(folder, name);
  const json = { publisher: "test", name, version: "1.0.0", engines: { vscode: "^1.80.0" }, ...(files["extension.js"] !== undefined && { main: "./extension" }), ...manifest };
  await writeFiles(path, { "package.json": JSON.stringify(json), ...files });
  return { id: `test.${name}`, path, builtin: false, manifest: json };
}

export interface Launched {
  process: ChildProcess;
  send(messages: Uint8Array): void;
  exited: Promise<number | null>;
  /** Ends the connection, as closing the window does. */
  leave(): void;
  dispose(): Promise<void>;
}

/** Starts the host's process and connects to it, as the app does. */
export async function launchHost(on: { messages(bytes: Uint8Array): void; watchdog(bytes: Uint8Array): void; output(text: string): void }): Promise<Launched> {
  const program = join(await buildHost(), "main.mjs");
  const token = randomBytes(16).toString("hex");
  const sockets: Socket[] = [];
  let main!: Socket;
  const server = createServer();
  const connected = new Promise<void>((done) =>
    server.on("connection", (socket) => {
      sockets.push(socket);
      socket.on("error", () => undefined);
      let read: ((bytes: Uint8Array) => void) | undefined;
      let hello = Buffer.alloc(0);
      socket.on("data", (chunk) => {
        if (read) return read(chunk);
        hello = Buffer.concat([hello, chunk]);
        const end = hello.indexOf(10);
        if (end < 0) return;
        const [said, role] = hello.subarray(0, end).toString().split(" ");
        if (said !== token) return void socket.destroy();
        read = role === "main" ? on.messages : on.watchdog;
        if (role === "main") {
          main = socket;
          done();
        }
        read(hello.subarray(end + 1));
      });
    }),
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const child = spawn(existsSync(bundled) ? bundled : process.execPath, [program], { env: { ...process.env, TWOMINAL_EXTENSION_HOST: `${port}:${token}` }, stdio: ["ignore", "pipe", "pipe"] });
  const output: string[] = [];
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => (output.push(chunk.toString()), on.output(chunk.toString())));
  const exited = new Promise<number | null>((done) => child.once("exit", done));
  await Promise.race([connected, exited.then((code) => Promise.reject(new Error(`The host ended with ${code}: ${output.join("")}`)))]);
  return {
    process: child,
    send: (messages) => void main.write(messages),
    exited,
    leave: () => sockets.forEach((socket) => socket.destroy()),
    dispose: async () => {
      child.kill("SIGKILL");
      await exited;
      sockets.forEach((socket) => socket.destroy());
      server.close();
    },
  };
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
    app: { name: "Test", version: "0.0.0", uriScheme: "test", language: "en", sessionId: "s", machineId: "m" },
    extensions: await Promise.all(Object.entries(extensions).map(([name, extension]) => makeExtension(join(folder, "extensions"), name, extension))),
    workspace: { folders: [], trusted: true },
    shell: "/bin/sh",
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
