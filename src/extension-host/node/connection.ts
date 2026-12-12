// The way to the window: a connection to the app on this computer, which
// passes everything on (src-tauri/src/platform/extension_host.rs).

import { createConnection, type Socket } from "node:net";
import { Worker } from "node:worker_threads";
import { MessageReader } from "../protocol/codec";
import { Rpc } from "../protocol/rpc";
import type { WindowServices } from "../protocol/services";
import { setCurrentMark, type Extensions } from "./extension";
import { sharedTypes } from "./sharedTypes";
import type { WatchdogData } from "./watchdog";

/** Where to go. Only this process is told, and what extensions start does not see it. */
const ADDRESS = "TWOMINAL_EXTENSION_HOST";
const BEAT = 200;

export interface Connection {
  rpc: Rpc<WindowServices>;
  /** Ends the watchdog, which would keep the process from ending. */
  release(): Promise<unknown>;
  /** Tells the watchdog which extensions there are. */
  watch(extensions: Extensions): void;
  closed: Promise<void>;
}

export async function connect(onError: (text: string, error: unknown) => void): Promise<Connection> {
  const [port, token] = (process.env[ADDRESS] ?? "").split(":");
  delete process.env[ADDRESS];
  if (!port || !token) throw new Error("This program runs the extensions of Twominal Code. It is not for use by hand.");
  const address = { port: Number(port), token };

  const socket = await new Promise<Socket>((resolve, reject) => {
    const made = createConnection({ port: address.port, host: "127.0.0.1", noDelay: true }, () => resolve(made));
    made.once("error", reject);
  });
  socket.write(`${token} main\n`);

  const rpc = new Rpc<WindowServices>({
    types: sharedTypes,
    onError,
    send: (message) => {
      // What is sent in one go is written in one go.
      if (!socket.writableCorked) {
        socket.cork();
        process.nextTick(() => socket.uncork());
      }
      socket.write(message);
    },
  });
  const reader = new MessageReader((message) => rpc.receive(message));
  socket.on("data", (chunk) => reader.read(chunk));
  socket.on("error", () => undefined);
  const closed = new Promise<void>((done) => socket.once("close", () => (rpc.close("The window is gone."), done())));

  const shared = new SharedArrayBuffer(8);
  const numbers = new Int32Array(shared);
  setInterval(() => Atomics.add(numbers, 0, 1), BEAT);
  setCurrentMark((extension) => void Atomics.store(numbers, 1, extension?.index ?? 0));
  const watchdog = new Worker(new URL("./watchdog.mjs", import.meta.url), { workerData: { ...address, shared } satisfies WatchdogData });
  watchdog.on("error", (error) => onError("The watchdog has stopped", error));

  return { rpc, release: () => watchdog.terminate(), watch: (extensions) => watchdog.postMessage(extensions.folders), closed };
}
