// An agent host whose agent is the scripted one, and what tests ask of it.

import { spawn } from "node:child_process";
import { join } from "node:path";
import { expect, vi } from "vitest";
import { AgentHost } from "../agentHost";
import type { ExtensionTools } from "../extensionTools";
import type { AgentSession, PendingRequest, SessionStatus } from "../session";
import type { Entry } from "../transcript";
import { base, play, work } from "./platform.node";

export const agent = join(__dirname, "scriptedAgent.mjs");

export function newHost(env: Record<string, string> = {}, askMode: string | null = "ask", extensionTools?: ExtensionTools): AgentHost {
  const host = new AgentHost({
    ...(extensionTools ? { extensionTools } : {}),
    version: "0.1.0",
    home: "/home/someone",
    roots: () => [work],
    toolServers: async () => ({
      servers: [
        { type: "stdio", name: "files", command: "/bin/files", args: [], env: { A: "1" } },
        { type: "sse", name: "old", url: "https://example.com", headers: {} },
      ],
      skipped: [],
    }),
    trusted: () => play.trusted,
    lastMode: { get: () => play.lastMode, set: (mode) => void (play.lastMode = mode) },
    allowUntrusted: async (id) => (play.asked.push(id), play.startUntrusted),
    git: async () => (play.useGit ? "git" : undefined),
    runInTerminal: async ({ command, args, cwd, env: more }, on) => {
      const child = spawn([command, ...args].join(" "), { cwd, env: { ...process.env, ...more }, shell: true });
      child.stdout.on("data", (data) => on.data(String(data)));
      child.stderr.on("data", (data) => on.data(String(data)));
      child.on("close", (code) => on.exit(code));
      return { kill: () => void child.kill("SIGKILL") };
    },
    signInTerminal: async (_title, program) => {
      play.signInProgram = program;
      return play.signInCode;
    },
    log: () => undefined,
    warn: (text) => play.warned.push(text),
  });
  host.catalog.setSettings({ scripted: { name: "Scripted", command: process.execPath, args: [agent], env: { KEEP: join(base, "keep"), ...env }, ...(askMode ? { askMode } : {}) } });
  return host;
}

export const entries = (thread: AgentSession): Entry[] => thread.transcript.items.map((item) => item.entry.value);
export const said = (thread: AgentSession) => entries(thread).flatMap((e) => (e.type === "agent" ? e.parts.map((p) => (p.type === "text" ? p.text : `[${p.type}]`)) : [])).join("");
/** The kind of entry with this type; one for messages has several. */
type EntryOf<T extends Entry["type"], E = Entry> = E extends { type: Entry["type"] } ? (T extends E["type"] ? E : never) : never;
export const of = <T extends Entry["type"]>(thread: AgentSession, type: T) => entries(thread).filter((e) => e.type === type) as EntryOf<T>[];

export async function until(thread: AgentSession, ...statuses: SessionStatus[]): Promise<void> {
  await vi.waitFor(
    () => {
      if (!statuses.includes(thread.status.value)) throw new Error(`${thread.status.value}: ${thread.problem.value?.message ?? ""}`);
    },
    { timeout: 10_000, interval: 5 },
  );
}

/** Sends a prompt and waits until the turn ends or something is asked. */
export async function prompt(thread: AgentSession, text: string): Promise<PendingRequest | undefined> {
  expect(await thread.prompt([{ type: "text", text }])).toBe(true);
  await until(thread, "idle", "permission", "error");
  return thread.pending.value[0];
}

export async function next(thread: AgentSession, answer: Parameters<PendingRequest["answer"]>[0]): Promise<PendingRequest | undefined> {
  thread.pending.value[0].answer(answer);
  await until(thread, "idle", "permission", "error");
  return thread.pending.value[0];
}
