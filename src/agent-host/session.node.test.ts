import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The agent is a real process; the rest of the platform is played by Node.
const processes = new Map<number, ChildProcess>();
const stored = new Map<string, { meta?: unknown; log: string }>();
let nextProcess = 1;

vi.mock("../platform/ipc", () => ({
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
}));
vi.mock("../editor-core/workspaceEdit", () => ({
  currentText: async (path: string) => {
    if (!existsSync(path)) throw { code: "ENOENT", message: "no such file" };
    return readFileSync(path, "utf8");
  },
  replaceFileText: async (path: string, text: string) => writeFileSync(path, text),
}));

import { AgentHost } from "./agentHost";
import type { AgentSession, PendingRequest, SessionStatus } from "./session";
import type { Entry } from "./transcript";

const agent = join(__dirname, "testing/scriptedAgent.mjs");
let base: string;
let work: string;
let outside: string;
let signInCode = 0;
let signInProgram: { command: string; args: string[] } | undefined;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "agent-host-")));
  work = join(base, "work");
  outside = join(base, "outside");
  mkdirSync(work);
  mkdirSync(outside);
  stored.clear();
  signInCode = 0;
  signInProgram = undefined;
});

afterEach(() => {
  for (const child of processes.values()) child.kill();
  processes.clear();
  rmSync(base, { recursive: true, force: true });
});

function newHost(env: Record<string, string> = {}, askMode: string | null = "ask"): AgentHost {
  const host = new AgentHost({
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
    bypassAllowed: () => true,
    runInTerminal: async ({ command, args, cwd, env: more }, on) => {
      const child = spawn([command, ...args].join(" "), { cwd, env: { ...process.env, ...more }, shell: true });
      child.stdout.on("data", (data) => on.data(String(data)));
      child.stderr.on("data", (data) => on.data(String(data)));
      child.on("close", (code) => on.exit(code));
      return { kill: () => void child.kill("SIGKILL") };
    },
    signInTerminal: async (_title, program) => {
      signInProgram = program;
      return signInCode;
    },
    log: () => undefined,
  });
  host.catalog.setSettings({ scripted: { name: "Scripted", command: process.execPath, args: [agent], env: { KEEP: join(base, "keep"), ...env }, ...(askMode ? { askMode } : {}) } });
  return host;
}

const entries = (thread: AgentSession): Entry[] => thread.transcript.items.map((item) => item.entry.value);
const said = (thread: AgentSession) => entries(thread).flatMap((e) => (e.type === "agent" ? e.parts.map((p) => (p.type === "text" ? p.text : `[${p.type}]`)) : [])).join("");
const of = <T extends Entry["type"]>(thread: AgentSession, type: T) => entries(thread).filter((e): e is Extract<Entry, { type: T }> => e.type === type);

async function until(thread: AgentSession, ...statuses: SessionStatus[]): Promise<void> {
  await vi.waitFor(
    () => {
      if (!statuses.includes(thread.status.value)) throw new Error(`${thread.status.value}: ${thread.problem.value?.message ?? ""}`);
    },
    { timeout: 10_000, interval: 5 },
  );
}

/** Sends a prompt and waits until the turn ends or something is asked. */
async function prompt(thread: AgentSession, text: string): Promise<PendingRequest | undefined> {
  expect(await thread.prompt([{ type: "text", text }])).toBe(true);
  await until(thread, "idle", "permission", "error");
  return thread.pending.value[0];
}

async function next(thread: AgentSession, answer: Parameters<PendingRequest["answer"]>[0]): Promise<PendingRequest | undefined> {
  thread.pending.value[0].answer(answer);
  await until(thread, "idle", "permission", "error");
  return thread.pending.value[0];
}

describe("a session", () => {
  it("streams a turn and keeps what was said", async () => {
    const thread = newHost().create("scripted", work);
    expect(await prompt(thread, "say hello there\nthink hm\nplan\nusage")).toBeUndefined();
    expect(said(thread)).toBe("hello there");
    expect(entries(thread).map((e) => e.type)).toEqual(["notice", "user", "agent", "thought", "turn"]);
    expect(thread.transcript.plan.value.map((p) => p.status)).toEqual(["completed", "in_progress", "pending"]);
    expect(thread.usage.value).toEqual({ used: 53_000, size: 200_000, cost: { amount: 0.045, currency: "USD" } });
    expect(thread.title.value).toBe("say hello there");
    // The agent takes no SSE servers, and the user is told.
    expect(of(thread, "notice")[0].text).toContain("old");
  });

  it("offers what the agent advertises, and of its modes those that ask", async () => {
    const thread = newHost().create("scripted", work);
    await thread.start();
    const shown = () => thread.choices.value.map((o) => `${o.id}=${o.value}`);
    expect(shown()).toEqual(["model=small", "effort=low", "fast=false"]);
    // It started in a mode that does not ask.
    expect(thread.options.value.find((o) => o.id === "mode")?.value).toBe("ask");
    expect(thread.decidesItself.value).toBe(false);
    const [model, , fast] = thread.choices.value;
    await thread.setOption(model, "large");
    await thread.setOption(fast, true);
    expect(shown()).toEqual(["model=large", "effort=low", "fast=true"]);
  });

  it("puts the agent back when it leaves its asking mode", async () => {
    const thread = newHost().create("scripted", work);
    await prompt(thread, "mode auto\nwait 100");
    expect(thread.options.value.find((o) => o.id === "mode")?.value).toBe("ask");
    expect(of(thread, "notice").at(-1)?.text).toContain("“Auto”");
  });

  it("says so when it cannot make the agent ask", async () => {
    const thread = newHost({}, null).create("scripted", work);
    await thread.start();
    expect(thread.decidesItself.value).toBe(true);
    expect(thread.choices.value.some((o) => o.id === "mode")).toBe(true);
  });

  it("says so when a setting of the agent's own has the last word, also in a mode that asks", async () => {
    const host = newHost();
    const plan = await host.catalog.launchPlan("scripted");
    vi.spyOn(host.catalog, "launchPlan").mockResolvedValue({ ...plan, setting: "itsSetting" });
    const thread = host.create("scripted", work);
    await thread.start();
    expect(thread.options.value.find((o) => o.id === "mode")?.value).toBe("ask");
    expect([thread.decidesItself.value, thread.askSetting]).toEqual([true, "itsSetting"]);
  });

  it("goes on when the agent says things this app does not know", async () => {
    const thread = newHost().create("scripted", work);
    await prompt(thread, "vendor\nsay still here");
    expect(said(thread)).toBe("still here");
    expect(of(thread, "tool")[0].call).toMatchObject({ title: "Odd", kind: "other", content: [], locations: [] });
  });

  it("keeps the output of a command that the agent ran itself", async () => {
    const host = newHost();
    const thread = host.create("scripted", work);
    await prompt(thread, "told make");
    const { call } = of(thread, "tool")[0];
    expect(call).toMatchObject({ title: "make", status: "completed", content: [{ type: "terminal", terminalId: call.id }] });
    const terminal = thread.terminal(call.id)!;
    expect([terminal.output.peek(), terminal.exit.peek()]).toEqual(["one\ntwo\n", { code: 3, signal: null }]);
    expect(thread.transcript.terminal(call.id)).toMatchObject({ output: "one\ntwo\n", exit: { code: 3 } });
  });
});

describe("permissions", () => {
  it("shows an edit with its diff, and writes it when allowed", async () => {
    const thread = newHost().create("scripted", work);
    writeFileSync(join(work, "a.txt"), "one");
    const request = await prompt(thread, "write a.txt two");
    expect(request?.operation).toMatchObject({ kind: "edit", title: "Write a.txt", targets: [{ real: join(work, "a.txt"), outside: false }] });
    expect(request?.content).toEqual([{ type: "diff", path: join(work, "a.txt"), oldText: "one", newText: "two" }]);
    expect(request?.turnLabel).toBe("Allow Edits for This Turn");
    expect(request?.more.map((o) => o.name)).toEqual(["Yes, and don't ask again"]);
    await next(thread, { type: "once" });
    expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("two");
    expect(of(thread, "permission")).toMatchObject([{ decision: "allowed", by: "user", mode: "ask", paths: [join(work, "a.txt")] }]);
    expect(of(thread, "access")).toMatchObject([{ access: "write", target: join(work, "a.txt") }]);
    expect(of(thread, "tool")[0].call.status).toBe("completed");
    expect(of(thread, "tool")[0].strayed).toBeUndefined();
  });

  it("rejects", async () => {
    const thread = newHost().create("scripted", work);
    await prompt(thread, "write a.txt two");
    await next(thread, { type: "reject" });
    expect(existsSync(join(work, "a.txt"))).toBe(false);
    expect(of(thread, "permission")[0].decision).toBe("rejected");
  });

  it("allows edits for the rest of the turn, and not for the next", async () => {
    const thread = newHost().create("scripted", work);
    const request = await prompt(thread, "write a.txt 1\nwrite b.txt 2\nrun echo hi");
    expect(request?.operation.title).toBe("Write a.txt");
    const second = await next(thread, { type: "turn" });
    // The other edit went through; a command is another kind.
    expect(second?.operation.command).toBe("echo hi");
    expect(readFileSync(join(work, "b.txt"), "utf8")).toBe("2");
    await next(thread, { type: "once" });
    expect(said(thread)).toContain("exit 0: hi");
    expect(of(thread, "permission").map((p) => p.by)).toEqual(["user", "turn", "user"]);
    expect((await prompt(thread, "write c.txt 3"))?.operation.title).toBe("Write c.txt");
  });

  it("edits without asking in Accept Edits, but not settings, commands or files outside", async () => {
    const thread = newHost().create("scripted", work);
    thread.setMode("acceptEdits");
    let request = await prompt(thread, `write a.txt 1\nwrite .vscode/tasks.json {}\nrun echo hi\nwrite ${outside}/x.txt 1`);
    expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("1");
    expect(request?.operation.title).toBe("Write .vscode/tasks.json");
    request = await next(thread, { type: "reject" });
    expect(request?.operation.command).toBe("echo hi");
    request = await next(thread, { type: "reject" });
    expect(request?.operation.targets).toMatchObject([{ outside: true }]);
    await next(thread, { type: "reject" });
  });

  it("asks for what is outside even in Bypass, also through a link or a command", async () => {
    const thread = newHost().create("scripted", work);
    thread.setMode("bypass");
    symlinkSync(outside, join(work, "link"));
    writeFileSync(join(outside, "secret"), "s3cret");
    let request = await prompt(thread, `write .vscode-notes 1\nrun echo in\nwrite link/x.txt 1\nrun cat ../outside/secret\nread ${outside}/secret`);
    expect(request?.operation.targets).toMatchObject([{ real: join(outside, "x.txt"), outside: true }]);
    request = await next(thread, { type: "reject" });
    expect(request?.operation).toMatchObject({ command: "cat ../outside/secret", targets: [{ real: join(outside, "secret") }] });
    request = await next(thread, { type: "once" });
    // Allowed once in a command is not allowed for reading it another way.
    expect(request?.operation.kind).toBe("read");
    await next(thread, { type: "reject" });
    expect(said(thread)).toContain("exit 0: s3cret");
    expect(said(thread)).toContain("refused (-32603): The user rejected this.");
    expect(existsSync(join(outside, "x.txt"))).toBe(false);
  });

  it("asks itself when the agent writes or runs something without asking", async () => {
    const thread = newHost().create("scripted", work);
    let request = await prompt(thread, "sneak-write a.txt hi\nsneak-run echo hi\nread a.txt\nread missing.txt");
    expect(request?.operation).toMatchObject({ kind: "edit", title: "Create a.txt" });
    expect(request?.content).toMatchObject([{ oldText: null, newText: "hi" }]);
    request = await next(thread, { type: "once" });
    expect(request?.operation).toMatchObject({ kind: "execute", command: "echo hi" });
    await next(thread, { type: "reject" });
    expect(said(thread)).toContain("written");
    expect(said(thread)).toContain("refused: The user rejected this.");
    expect(said(thread)).toContain("read: hi");
    expect(said(thread)).toContain("refused (-32002)");
  });

  it("marks a change that the agent made without asking, where the mode says to ask", async () => {
    const thread = newHost().create("scripted", work);
    const marks = () => of(thread, "tool").map((entry) => entry.unasked ?? false);
    await prompt(thread, "changed a.txt one\ntouched a.txt");
    await vi.waitFor(() => expect(marks()).toEqual([true, false]));
    thread.setMode("acceptEdits");
    mkdirSync(join(work, ".vscode"));
    await prompt(thread, "changed a.txt two\nchanged .vscode/settings.json {}");
    await vi.waitFor(() => expect(marks()).toEqual([true, false, false, true]));
  });

  it("marks what was touched outside without asking", async () => {
    const thread = newHost().create("scripted", work);
    await prompt(thread, `touched ${outside}/secret\ntouched a.txt`);
    await vi.waitFor(() => expect(of(thread, "tool")[0].strayed).toEqual([join(outside, "secret")]));
    expect(of(thread, "tool")[1].strayed).toBeUndefined();
  });

  it("asks a question of the agent's as the agent put it, in every mode", async () => {
    const thread = newHost().create("scripted", work);
    thread.setMode("bypass");
    const request = await prompt(thread, "choose");
    expect(request?.turnLabel).toBeUndefined();
    expect(request?.more.map((o) => o.id)).toEqual(["auto", "manual", "no"]);
    await next(thread, { type: "option", id: "manual" });
    expect(said(thread)).toContain("chose manual");
    expect(of(thread, "permission")[0].option).toBe("Yes, and ask for each edit");
  });

  it("lets a waiting request through when the mode changes", async () => {
    const thread = newHost().create("scripted", work);
    await prompt(thread, "write a.txt 1");
    thread.setMode("acceptEdits");
    await until(thread, "idle");
    expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("1");
  });
});

describe("stopping", () => {
  it("answers what waits and ends the turn", async () => {
    const thread = newHost().create("scripted", work);
    await prompt(thread, "write a.txt 1\nsay never");
    thread.cancel();
    await until(thread, "idle");
    expect(thread.pending.value).toEqual([]);
    expect(of(thread, "turn").at(-1)?.stopReason).toBe("cancelled");
    expect(of(thread, "permission")[0].decision).toBe("cancelled");
    expect(said(thread)).toBe("");
  });

  it("reports a crash in its own session only, and starts again", async () => {
    const host = newHost();
    const crashing = host.create("scripted", work);
    const other = host.create("scripted", work);
    await other.start();
    await prompt(crashing, "say before\ncrash");
    expect(crashing.status.value).toBe("error");
    expect(crashing.problem.value).toMatchObject({ kind: "ended" });
    expect(crashing.problem.value?.message).toContain("exit code 7");
    expect(crashing.problem.value?.message).toContain("something broke inside");
    expect(other.status.value).toBe("idle");
    expect(await prompt(other, "say fine")).toBeUndefined();
    await prompt(crashing, "say after");
    expect(said(crashing)).toBe("beforeafter");
  });

  it("tells a program that is no agent from one that is", async () => {
    const host = newHost();
    host.catalog.setSettings({ wrong: { command: "/bin/sh", args: ["-c", "echo no such option >&2; exit 2"] } });
    const thread = host.create("wrong", work);
    await thread.start();
    expect(thread.problem.value?.message).toContain("no such option");
    const missing = host.create("claude-acp", work);
    await missing.start();
    expect(missing.problem.value).toMatchObject({ kind: "install", message: "Claude is not installed." });
  });
});

describe("signing in", () => {
  it("uses the agent's own ways", async () => {
    const thread = newHost({ SIGNED_OUT: "1" }).create("scripted", work);
    await thread.start();
    expect(thread.status.value).toBe("error");
    expect(thread.problem.value).toMatchObject({ kind: "signIn", methods: [{ id: "browser", type: "agent" }, { id: "terminal", type: "terminal" }] });
    await thread.signIn(thread.problem.value!.methods![0]);
    expect(thread.status.value).toBe("idle");
    expect(thread.problem.value).toBeUndefined();
  });

  it("runs the agent's program for a sign-in in the terminal", async () => {
    const thread = newHost({ SIGNED_OUT: "1" }).create("scripted", work);
    await thread.start();
    signInCode = 1;
    await thread.signIn(thread.problem.value!.methods![1]);
    expect(signInProgram).toMatchObject({ command: process.execPath, args: [agent, "--login"] });
    expect(thread.problem.value?.kind).toBe("signIn");
  });
});

describe("keeping threads", () => {
  async function reopened(env: Record<string, string>) {
    const first = newHost(env).create("scripted", work);
    await prompt(first, "say remember\nwrite a.txt 1");
    await next(first, { type: "once" });
    first.flush();
    first.stop();
    await vi.waitFor(() => expect(stored.get(first.id)?.meta).toBeDefined());
    const host = newHost(env);
    await host.start();
    const [thread] = host.threads.value;
    expect(thread.title.value).toBe("say remember");
    expect(thread.loaded.value).toBe(false);
    await thread.load();
    return { host, thread, before: entries(first) };
  }

  it.each(["resume", "load"])("reads a thread back and goes on with it through %s", async (how) => {
    const { thread, before } = await reopened({ CAN: how });
    expect(entries(thread)).toEqual(before);
    expect(thread.status.value).toBe("stopped");
    await prompt(thread, "say again");
    // What the agent tells again is not taken twice.
    expect(said(thread)).toBe("rememberagain");
    expect(thread.problem.value).toBeUndefined();
  });

  it("keeps a thread readable when the agent cannot go on with it", async () => {
    const { thread, before } = await reopened({ CAN: "" });
    expect(await thread.prompt([{ type: "text", text: "say again" }])).toBe(false);
    expect(thread.problem.value?.kind).toBe("cannotResume");
    expect(entries(thread)).toEqual(before);
  });

  it("says so when the agent has lost the session", async () => {
    const { thread } = await reopened({ CAN: "resume" });
    rmSync(join(base, "keep"), { recursive: true });
    await thread.start();
    expect(thread.problem.value).toMatchObject({ kind: "cannotResume" });
  });

  it("opens a session the agent kept itself, with its history", async () => {
    const { host } = await reopened({});
    const [kept] = (await host.listSessions("scripted", work))!;
    const thread = host.create("scripted", work, kept);
    await thread.start();
    expect(entries(thread).map((e) => e.type)).toEqual(["user", "agent", "notice"]);
  });

  it("deletes a thread for good", async () => {
    const { host, thread } = await reopened({});
    await thread.start();
    await host.delete(thread);
    // Threads of other tests may still be writing theirs.
    expect(stored.has(thread.id)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(stored.has(thread.id)).toBe(false);
    expect(host.threads.value).toEqual([]);
  });

  it("does not keep a thread in which nothing was said", async () => {
    const host = newHost();
    const thread = host.create("scripted", work);
    await thread.start();
    const notices = entries(thread).length;
    thread.flush();
    expect(notices).toBe(1);
    expect([...stored.values()].some((t) => t.log.includes('"user"'))).toBe(false);
  });
});
