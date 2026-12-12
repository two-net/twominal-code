// A thread beside the extension host. If an extension keeps the host from
// doing anything, the host cannot say so; this thread can, and it finds out
// which one it is (SRS EXT-8). It also ends a host that its window has left.

import { Session } from "node:inspector";
import { createConnection } from "node:net";
import { fileURLToPath } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { encode } from "../protocol/codec";
import type { WatchdogMessage } from "../protocol/services";

export interface WatchdogData {
  port: number;
  token: string;
  /** [a number that the host counts up, the extension that was let in last] */
  shared: SharedArrayBuffer;
}

/** The extensions by their numbers, and where they are. */
export type WatchdogExtensions = { index: number; id: string; paths: string[] }[];

/** How often the host must count, and how many times it may miss that. */
const CHECK = 500;
const MISSED = 6;
/** How long a host may live on without its window, in checks. It wants 5 s for its extensions. */
const ALONE = 14;

const { port, token, shared } = workerData as WatchdogData;
const numbers = new Int32Array(shared);
const socket = createConnection({ port, host: "127.0.0.1" });
socket.write(`${token} watchdog\n`);
const say = (message: WatchdogMessage) => void socket.write(encode(message));

let extensions: WatchdogExtensions = [];
parentPort?.on("message", (list: WatchdogExtensions) => (extensions = list));

const pathOf = (url: string) => (url.startsWith("file:") ? fileURLToPath(url) : url);
/** Whose code that is: the innermost that is an extension's. */
const ownerOf = (files: readonly string[]) => files.map(pathOf).flatMap((file) => extensions.find(({ paths }) => paths.some((path) => file.startsWith(path))) ?? [])[0]?.id;

let left = false;
socket.on("error", () => (left = true));
socket.on("close", () => (left = true));

// Connecting waits for the main thread, so it happens while that still answers.
// It costs nothing until the debugger is turned on.
const session = new Session();
session.connectToMainThread();

/** Stops the main thread for a moment to see what it does, innermost first. Native code cannot be stopped. */
function whatRuns(): Promise<string[]> {
  return new Promise((done) => {
    const scripts = new Map<string, string>();
    const onScript = ({ params }: { params: { scriptId: string; url: string } }) => void scripts.set(params.scriptId, params.url);
    const finish = (files: string[]) => {
      clearTimeout(timer);
      session.removeAllListeners();
      session.post("Debugger.resume", () => undefined);
      session.post("Debugger.disable");
      done(files);
    };
    const timer = setTimeout(() => finish([]), 1000);
    // Turning it on tells of every script there is.
    session.on("Debugger.scriptParsed", onScript);
    session.on("Debugger.paused", ({ params }) => finish(params.callFrames.flatMap((frame) => scripts.get(frame.location.scriptId) ?? [])));
    session.post("Debugger.enable");
    session.post("Debugger.pause");
  });
}

let count = -1;
let missed = 0;
let alone = 0;
let blocked = false;
setInterval(() => {
  if (left && ++alone > ALONE) process.kill(process.pid, "SIGKILL");
  const now = Atomics.load(numbers, 0);
  if (now !== count) {
    count = now;
    missed = 0;
    if (blocked) say({ kind: "running" });
    blocked = false;
    return;
  }
  if (++missed !== MISSED) return;
  blocked = true;
  const seconds = Math.round((MISSED * CHECK) / 1000);
  const index = Atomics.load(numbers, 1);
  void whatRuns().then((files) => {
    // It may have come back while this looked.
    if (blocked) say({ kind: "blocked", seconds, extension: ownerOf(files) ?? extensions.find((extension) => extension.index === index)?.id });
  });
}, CHECK);
