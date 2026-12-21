// The platform for tests that run real agent processes: those are real, and
// Node plays the rest. A test file uses it with
//
//   vi.mock("../platform/ipc", async () => (await import("./testing/platform.node")).ipc);
//   vi.mock("../editor-core/workspaceEdit", async () => (await import("./testing/platform.node")).workspaceEdit);
//
// so nothing here may import a module of the app that uses the platform.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach } from "vitest";
import { real, removeFolderNow } from "../../temporary.node";
import type { PermissionMode } from "../transcript";

export const processes = new Map<number, ChildProcess>();
export const stored = new Map<string, { meta?: unknown; log: string }>();
let nextProcess = 1;
const snapshots = new Map<string, Map<string, string>>();
export const dropped: string[] = [];
export const handoffs = new Map<string, string>();
/** The last commit, by path. What differs from it is changed. */
export const committed = new Map<string, string>();

/** Folders of their own for every test: `work` is the workspace. */
export let base: string;
export let work: string;
export let outside: string;
/** What a test may change. */
const usual = { useGit: true, signInCode: 0, signInProgram: undefined as { command: string; args: string[] } | undefined, trusted: true, startUntrusted: true, lastMode: undefined as PermissionMode | undefined };
export const play = { ...usual, /** The agents that the user was asked about before they started. */ asked: [] as string[], /** What the user was told beside the threads. */ warned: [] as string[], /** Nothing can be added to transcripts. */ full: false };

export function eachTestAnew(): void {
  beforeEach(() => {
    base = real(mkdtempSync(join(tmpdir(), "agent-host-")));
    work = join(base, "work");
    outside = join(base, "outside");
    mkdirSync(work);
    mkdirSync(outside);
    stored.clear();
    handoffs.clear();
    committed.clear();
    Object.assign(play, usual, { asked: [], warned: [], full: false });
  });
  afterEach(async () => {
    const running = [...processes.values()];
    const ended = running.map((child) => new Promise((resolve) => child.once("close", resolve)));
    for (const child of running) child.kill();
    // What a thread writes about it belongs to this test. And Windows does
    // not delete a folder in which a program runs.
    await Promise.race([Promise.all(ended), new Promise((resolve) => setTimeout(resolve, 2000))]);
    processes.clear();
    laneSessions.clear();
    removeFolderNow(base);
  });
}

// ---- Lane tools, as platform/lane_tools.rs does them ----

type LaneToolsEvent = { kind: "opened" | "closed"; connection: number } | { kind: "message"; connection: number; body: string };
const laneSessions = new Map<string, (event: LaneToolsEvent) => void>();
const laneSockets = new Map<number, { token: string; socket: Socket }>();
let laneServer: Promise<Server> | undefined;
let nextConnection = 1;
/** How many sessions could be reached by an agent now. */
export const openLaneTokens = () => laneSessions.size;

function listen(): Promise<Server> {
  return new Promise((resolve) => {
    const server = createServer((socket) => {
      const connection = nextConnection++;
      let on: ((event: LaneToolsEvent) => void) | undefined;
      // An agent that is ended does not say goodbye, and Windows calls that an error.
      createInterface({ input: socket }).on("error", () => undefined).on("line", (body) => {
        if (on) return on({ kind: "message", connection, body });
        on = laneSessions.get(body);
        if (!on) return socket.destroy();
        laneSockets.set(connection, { token: body, socket });
        on({ kind: "opened", connection });
      });
      socket.on("error", () => undefined);
      socket.on("close", () => {
        laneSockets.delete(connection);
        on?.({ kind: "closed", connection });
      });
    });
    server.unref();
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

export const ipc = {
  laneToolsOpen: async (token: string, on: (event: LaneToolsEvent) => void) => {
    laneSessions.set(token, on);
    const { port } = (await (laneServer ??= listen())).address() as AddressInfo;
    return { command: process.execPath, args: [join(__dirname, "laneRelay.mjs")], env: { TWOMINAL_LANE_TOOLS: `${port}:${token}` } };
  },
  laneToolsSend: async (connection: number, message: string) => void laneSockets.get(connection)?.socket.write(`${message}\n`),
  laneToolsClose: async (token: string) => {
    laneSessions.delete(token);
    for (const other of laneSockets.values()) if (other.token === token) other.socket.destroy();
  },
  errorMessage: (error: unknown) => (error as { message?: string })?.message ?? String(error),
  isPlatformError: (error: unknown, code?: string) => typeof (error as { code?: unknown })?.code === "string" && (code === undefined || (error as { code: string }).code === code),
  agentStart: async (launch: { command: string; args: string[]; env: Record<string, string>; cwd: string }, on: (event: unknown) => void) => {
    const child = spawn(launch.command, launch.args, { cwd: launch.cwd, env: { ...process.env, ...launch.env } });
    const id = nextProcess++;
    processes.set(id, child);
    child.on("error", () => on({ kind: "exit", code: 127, signal: null }));
    // It may end while something is on its way to it.
    child.stdin!.on("error", () => undefined);
    const lines = createInterface({ input: child.stdout! });
    lines.on("line", (body) => body && on({ kind: "message", body }));
    createInterface({ input: child.stderr! }).on("line", (text) => on({ kind: "log", text }));
    child.on("close", (code) => {
      processes.delete(id);
      on({ kind: "exit", code, signal: null });
    });
    return id;
  },
  agentSend: async (id: number, message: string) => void processes.get(id)?.stdin!.write(`${message}\n`),
  agentStop: async (id: number) => void processes.get(id)?.kill(),
  agentKillWindow: async () => undefined,
  agentsInstalled: async () => [],
  realPaths: async (paths: string[]) =>
    paths.map((path) => {
      let at = path;
      const rest: string[] = [];
      while (!existsSync(at)) {
        rest.unshift(basename(at));
        at = dirname(at);
      }
      return join(real(at), ...rest);
    }),
  transcriptList: async () => [...stored].flatMap(([id, { meta }]) => (meta ? [{ id, meta }] : [])),
  transcriptRead: async (id: string) => stored.get(id)?.log ?? "",
  transcriptAppend: async (id: string, lines: string) => {
    if (play.full) throw { code: "ENOSPC", message: "the disk is full" };
    stored.set(id, { ...stored.get(id), log: `${stored.get(id)?.log ?? ""}${lines}\n` });
  },
  transcriptWriteMeta: async (id: string, meta: unknown) => void stored.set(id, { log: "", ...stored.get(id), meta }),
  transcriptDelete: async (id: string) => void stored.delete(id),
  handoffList: async () => [...handoffs].map(([id, text]) => ({ id, path: `/handoffs/${id}.md`, text })),
  handoffWrite: async (id: string, text: string) => (handoffs.set(id, text), `/handoffs/${id}.md`),
  handoffDelete: async (id: string) => void handoffs.delete(id),
  stat: async (path: string) => ({ size: statSync(path).size, mtime: statSync(path).mtimeMs }),
  // Snapshots as Git gives them, without Git. The Rust tests have the real ones.
  gitRoot: async () => work,
  gitStatus: async (_git: string, root: string) => {
    const names = new Set([...committed.keys(), ...readdirSync(root).filter((name) => statSync(join(root, name)).isFile())]);
    const files = [...names].sort().flatMap((path) => {
      const there = existsSync(join(root, path));
      if (there && readFileSync(join(root, path), "utf8") === committed.get(path)) return [];
      return [{ path, xy: committed.has(path) ? (there ? ".M" : ".D") : "??" }];
    });
    return { head: { branch: "main", commit: "0123456789abcdef" }, files, ignored: [] };
  },
  gitShow: async (_git: string, _root: string, _rev: string, path: string) => new TextEncoder().encode(committed.get(path)),
  gitSnapshot: async () => {
    const id = String(snapshots.size);
    snapshots.set(id, new Map(readdirSync(work).flatMap((name) => (statSync(join(work, name)).isFile() ? [[name, readFileSync(join(work, name), "utf8")] as const] : []))));
    return { tree: id, large: {} };
  },
  gitSnapshotChanges: async (_git: string, _root: string, _store: string, from: { tree: string }, to: { tree: string }) => {
    const [a, b] = [snapshots.get(from.tree)!, snapshots.get(to.tree)!];
    return [...new Set([...a.keys(), ...b.keys()])].flatMap((path) => (a.get(path) === b.get(path) ? [] : [{ path, kind: !a.has(path) ? "added" : b.has(path) ? "changed" : "deleted", kept: true }]));
  },
  gitSnapshotShow: async (_git: string, _root: string, _store: string, snapshot: { tree: string }, path: string) => {
    const text = snapshots.get(snapshot.tree)!.get(path);
    if (text === undefined) throw { code: "EGIT", message: "not in the snapshot" };
    return new TextEncoder().encode(text);
  },
  gitSnapshotDrop: async (store: string) => void dropped.push(store),
};

const read = async (path: string): Promise<string | null> => (existsSync(path) ? readFileSync(path, "utf8") : null);

class NotComparableError extends Error {}
class NotAFileError extends NotComparableError {}

export const workspaceEdit = {
  NotComparableError,
  NotAFileError,
  comparableText: (bytes: Uint8Array) => {
    if (bytes.includes(0)) throw new NotComparableError();
    return { text: new TextDecoder().decode(bytes), crlf: false };
  },
  rereadText: async (path: string) => {
    if (existsSync(path) && statSync(path).isDirectory()) throw new NotAFileError();
    const text = await read(path);
    if (text?.includes("\0")) throw new NotComparableError();
    return text === null ? null : { text, crlf: false };
  },
  presentText: (path: string) => read(path),
  setFileText: async (path: string, text: string | null) => (text === null ? rmSync(path) : writeFileSync(path, text)),
  currentText: async (path: string) => {
    if (!existsSync(path)) throw { code: "ENOENT", message: "no such file" };
    return readFileSync(path, "utf8");
  },
  replaceFileText: async (path: string, text: string) => writeFileSync(path, text),
};
