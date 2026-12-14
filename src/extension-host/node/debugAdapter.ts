// Runs debug adapters for extensions (SRS EXT-6): a program that is spoken
// to over its stdin and stdout, or one that listens on a port or a pipe.

import { spawn, type ChildProcess } from "node:child_process";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import type { Readable, Writable } from "node:stream";
import { lineOf } from "../../base/shells";
import type { AdapterData } from "../protocol/debug";
import { DapReader, dapFrame } from "./dapStream";

/** How long something may take until it listens, in ms. */
const LISTEN_LIMIT = 10_000;
/** How long a program has to end by itself, in ms. */
const END_LIMIT = 2000;

export interface AdapterListeners {
  message(message: object): void;
  /** What it prints beside the protocol. */
  log(text: string): void;
  /** It is gone. `code`: of a program that ended. */
  closed(code: number | null, signal: string | null, error?: Error): void;
}
export interface RunningAdapter {
  send(message: object): void;
  stop(): void;
}

/** Those that run, so that none is left when the host ends. */
const children = new Set<ChildProcess>();
process.on("exit", () => {
  for (const child of children) child.kill("SIGKILL");
});

/** Windows runs these only in a shell. */
const isScript = (program: string): boolean => process.platform === "win32" && /\.(cmd|bat)$/i.test(program);
/** Those that run in a shell, which ends alone. */
const inShell = new WeakSet<ChildProcess>();

async function start(command: string, { args = [], cwd, env }: { args?: string[]; cwd?: string; env?: Record<string, string> }): Promise<ChildProcess> {
  const program = command === "node" ? process.execPath : command;
  const script = isScript(program);
  const child = spawn(script ? lineOf([program, ...args], "cmd") : program, script ? [] : args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: "pipe",
    windowsHide: true,
    shell: script,
  });
  if (script) inShell.add(child);
  await new Promise<void>((done, fail) => {
    child.once("spawn", done);
    child.once("error", (error: NodeJS.ErrnoException) => fail(new Error(error.code === "ENOENT" ? `Debug adapter executable '${command}' does not exist.` : `The debug adapter ${command} cannot be started: ${error.message}`)));
  });
  children.add(child);
  child.once("exit", () => children.delete(child));
  // A program that is gone is told of by its end.
  child.on("error", () => undefined);
  return child;
}

function end(child: ChildProcess): void {
  child.stdin?.end();
  if (inShell.has(child)) spawn("taskkill.exe", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill());
  else child.kill();
  const timer = setTimeout(() => child.kill("SIGKILL"), END_LIMIT);
  timer.unref();
  child.once("exit", () => clearTimeout(timer));
}

/** Connects, also if the other side does not listen yet. `gone`: it never will. */
async function reach(where: { host: string; port: number } | { path: string }, name: string, gone: () => boolean = () => false): Promise<Socket> {
  const until = Date.now() + LISTEN_LIMIT;
  for (;;) {
    try {
      return await new Promise<Socket>((done, fail) => {
        const socket = connect(where, () => {
          socket.off("error", fail);
          done(socket);
        });
        socket.once("error", fail);
      });
    } catch (error) {
      if (gone()) throw new Error(`The debug adapter ended before it could be reached at ${name}.`);
      if (Date.now() > until) throw new Error(`Cannot connect to the debug adapter at ${name}: ${(error as Error).message}`);
      await new Promise((done) => setTimeout(done, 100));
    }
  }
}

const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });

function lines(stream: Readable | null, log: (text: string) => void): void {
  let rest = "";
  stream?.setEncoding("utf8");
  stream?.on("data", (text: string) => {
    const all = (rest + text).split(/\r?\n/);
    rest = all.pop()!;
    all.forEach(log);
  });
  stream?.on("end", () => rest && log(rest));
}

function talk(input: Readable, output: Writable, listeners: AdapterListeners): (message: object) => void {
  const reader = new DapReader();
  input.on("data", (bytes: Uint8Array) => reader.push(bytes).forEach((message) => listeners.message(message)));
  // What is written to one that just ended is for nobody.
  output.on("error", () => undefined);
  return (message) => void (output.writable && output.write(dapFrame(message)));
}

/** Done when it can be talked to. */
export async function startAdapter(adapter: AdapterData, listeners: AdapterListeners): Promise<RunningAdapter> {
  let over = false;
  const closed = (code: number | null, signal: string | null, error?: Error) => {
    if (over) return;
    over = true;
    listeners.closed(code, signal, error);
  };
  if (adapter.kind === "executable") {
    const child = await start(adapter.command, adapter);
    lines(child.stderr, listeners.log);
    const send = talk(child.stdout!, child.stdin!, listeners);
    // After all that it has written.
    child.once("close", closed);
    return { send, stop: () => end(child) };
  }
  let child: ChildProcess | undefined;
  let socket: Socket;
  if (adapter.kind === "executableServer") {
    const port = await freePort();
    const args = (adapter.args ?? []).map((arg) => arg.replaceAll("{port}", String(port)));
    const own = await start(adapter.command, { ...adapter, args });
    child = own;
    lines(own.stdout, listeners.log);
    lines(own.stderr, listeners.log);
    try {
      socket = await reach({ host: "127.0.0.1", port }, `127.0.0.1:${port}`, () => own.exitCode !== null || own.signalCode !== null);
    } catch (error) {
      end(own);
      throw error;
    }
  } else if (adapter.kind === "server") {
    const host = adapter.host || "127.0.0.1";
    socket = await reach({ host, port: adapter.port }, `${host}:${adapter.port}`);
  } else {
    socket = await reach({ path: adapter.path }, adapter.path);
  }
  let failed: Error | undefined;
  const send = talk(socket, socket, listeners);
  socket.on("error", (error) => (failed = error));
  socket.once("close", () => {
    if (!child) return closed(null, null, failed);
    if (child.exitCode !== null || child.signalCode !== null) return closed(child.exitCode, child.signalCode, failed);
    child.once("exit", (code, signal) => closed(code, signal, failed));
    end(child);
  });
  return { send, stop: () => void socket.destroy() };
}
