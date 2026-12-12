// The platform for tests that run real agent processes: those are real, and
// Node plays the rest. A test file uses it with
//
//   vi.mock("../platform/ipc", async () => (await import("./testing/platform.node")).ipc);
//   vi.mock("../editor-core/workspaceEdit", async () => (await import("./testing/platform.node")).workspaceEdit);
//
// so nothing here may import a module of the app.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach } from "vitest";

export const processes = new Map<number, ChildProcess>();
export const stored = new Map<string, { meta?: unknown; log: string }>();
let nextProcess = 1;
const snapshots = new Map<string, Map<string, string>>();
export const dropped: string[] = [];

/** Folders of their own for every test: `work` is the workspace. */
export let base: string;
export let work: string;
export let outside: string;
/** What a test may change. */
export const play = { useGit: true, signInCode: 0, signInProgram: undefined as { command: string; args: string[] } | undefined };

export function eachTestAnew(): void {
  beforeEach(() => {
    base = realpathSync(mkdtempSync(join(tmpdir(), "agent-host-")));
    work = join(base, "work");
    outside = join(base, "outside");
    mkdirSync(work);
    mkdirSync(outside);
    stored.clear();
    Object.assign(play, { useGit: true, signInCode: 0, signInProgram: undefined });
  });
  afterEach(() => {
    for (const child of processes.values()) child.kill();
    processes.clear();
    rmSync(base, { recursive: true, force: true });
  });
}

export const ipc = {
  errorMessage: (error: unknown) => (error as { message?: string })?.message ?? String(error),
  isPlatformError: (error: unknown, code?: string) => typeof (error as { code?: unknown })?.code === "string" && (code === undefined || (error as { code: string }).code === code),
  agentStart: async (launch: { command: string; args: string[]; env: Record<string, string>; cwd: string }, on: (event: unknown) => void) => {
    const child = spawn(launch.command, launch.args, { cwd: launch.cwd, env: { ...process.env, ...launch.env } });
    const id = nextProcess++;
    processes.set(id, child);
    child.on("error", () => on({ kind: "exit", code: 127, signal: null }));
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
      return join(realpathSync(at), ...rest);
    }),
  transcriptList: async () => [...stored].flatMap(([id, { meta }]) => (meta ? [{ id, meta }] : [])),
  transcriptRead: async (id: string) => stored.get(id)?.log ?? "",
  transcriptAppend: async (id: string, lines: string) => void stored.set(id, { ...stored.get(id), log: `${stored.get(id)?.log ?? ""}${lines}\n` }),
  transcriptWriteMeta: async (id: string, meta: unknown) => void stored.set(id, { log: "", ...stored.get(id), meta }),
  transcriptDelete: async (id: string) => void stored.delete(id),
  stat: async (path: string) => ({ size: statSync(path).size, mtime: statSync(path).mtimeMs }),
  // Snapshots as Git gives them, without Git. The Rust tests have the real ones.
  gitRoot: async () => work,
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
  comparableText: (bytes: Uint8Array) => ({ text: new TextDecoder().decode(bytes), crlf: false }),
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
