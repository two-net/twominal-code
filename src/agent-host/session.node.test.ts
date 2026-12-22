import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../platform/ipc", async () => (await import("./testing/platform.node")).ipc);
vi.mock("../editor-core/workspaceEdit", async () => (await import("./testing/platform.node")).workspaceEdit);

import { spelled } from "../base/paths";
import { removeFolderNow } from "../temporary.node";
import { openChanges } from "./changes";
import type { AgentSession } from "./session";
import { Transcript } from "./transcript";
import { agent, entries, newHost, next, of, prompt, said, until } from "./testing/host.node";
import { base, dropped, eachTestAnew, ipc, outside, play, processes, stored, work } from "./testing/platform.node";

eachTestAnew();

describe("a session", () => {
  it("streams a turn and keeps what was said (ACP-1, ACP-2, ACP-16)", async () => {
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

  it("offers what the agent advertises, and of its modes those that ask (ACP-11)", async () => {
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

  it("goes on when the agent says things this app does not know (ACP-18)", async () => {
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

describe("a workspace that is not trusted (SEC-2)", () => {
  /** As if there were a way to keep the scripted agent from what the folder sets up. */
  async function kept(host: ReturnType<typeof newHost>) {
    const plan = await host.catalog.launchPlan("scripted");
    return vi.spyOn(host.catalog, "launchPlan").mockImplementation(async (_id, untrusted) => (untrusted ? { ...plan, meta: { only: "user" } } : plan));
  }

  it("starts in Ask, has no Bypass, and tells the agent to leave the folder's settings alone", async () => {
    play.trusted = false;
    const host = newHost();
    const launchPlan = await kept(host);
    const thread = host.create("scripted", work);
    thread.setMode("bypass");
    expect(thread.mode.value).toBe("ask");
    await prompt(thread, "setup");
    expect(said(thread)).toBe('setup: {"only":"user"}\n');
    expect(launchPlan).toHaveBeenLastCalledWith("scripted", [work]);
    expect(play.asked).toEqual([]);
    // Also when it goes on with an earlier session.
    await thread.restart();
    await prompt(thread, "setup");
    expect(said(thread)).toBe('setup: {"only":"user"}\n'.repeat(2));
    // And where nobody is there to be asked.
    const session = host.assist("scripted", work);
    await session.ask({ path: join(work, "a.txt"), uri: "file:///a.txt", name: "a.txt", language: "", text: "", start: 1, end: 1 }, "setup");
    expect(session.status.value).toBe("idle");
    expect(launchPlan).toHaveBeenLastCalledWith("scripted", [work]);
    session.close();
  });

  it("starts a thread in Ask, whatever it was in or was picked last", async () => {
    const thread = newHost().create("scripted", work);
    thread.setMode("acceptEdits");
    await prompt(thread, "say hello");
    thread.stop();
    await thread.flush();
    play.trusted = false;
    const host = newHost();
    await host.start();
    expect(host.thread(thread.id)?.mode.value).toBe("ask");
    expect(host.create("scripted", work).mode.value).toBe("ask");
  });

  it("tells it nothing in a trusted one", async () => {
    const host = newHost();
    await kept(host);
    const thread = host.create("scripted", work);
    await prompt(thread, "setup");
    expect(said(thread)).toBe("setup: null\n");
  });

  it("asks before it starts an agent that may follow the folder, however it starts", async () => {
    Object.assign(play, { trusted: false, startUntrusted: false });
    const host = newHost();
    const thread = host.create("scripted", work);
    await thread.start();
    expect(thread.problem.value?.message).toBe("Scripted was not started, because this workspace is not trusted.");
    const session = host.assist("scripted", work);
    await session.start();
    expect(session.problem.value?.message).toContain("was not started");
    const nobody = new AbortController().signal;
    await expect(host.models.ask({ id: "scripted", name: "Scripted" }, work, "some.extension", { messages: [{ from: "user", parts: [{ type: "text", text: "say hi" }] }], tools: [] }, () => undefined, nobody)).rejects.toThrow("was not started");
    await expect(host.listSessions("scripted", work)).rejects.toThrow("was not started");
    await expect(host.signIn("scripted", work, async () => undefined)).rejects.toThrow("was not started");
    expect(play.asked).toEqual(Array(5).fill("scripted"));
    expect(processes.size).toBe(0);
    play.startUntrusted = true;
    await thread.start();
    expect(thread.status.value).toBe("idle");
  });

  it("starts the version that is there when the question is answered, not the one that was when it was asked (UPD-2)", async () => {
    Object.assign(play, { trusted: false, startUntrusted: true });
    const host = newHost();
    const plan = await host.catalog.launchPlan("scripted", [work]);
    vi.spyOn(host.catalog, "launchPlan").mockResolvedValue(plan).mockResolvedValueOnce({ ...plan, command: "/an/older/version" });
    const thread = host.create("scripted", work);
    await thread.start();
    expect(play.asked).toEqual(["scripted"]);
    expect(thread.status.value).toBe("idle");
  });

  it("ends the agents when the trust ends, and what was allowed", async () => {
    const host = newHost();
    const [one, two] = [host.create("scripted", work), host.create("scripted", work)];
    one.setMode("bypass");
    two.setMode("acceptEdits");
    const session = host.assist("scripted", work);
    await Promise.all([prompt(one, "say hello"), session.start()]);
    expect(processes.size).toBe(2);
    play.trusted = false;
    host.trustEnded();
    expect([one.mode.value, two.mode.value]).toEqual(["ask", "ask"]);
    expect(play.lastMode).toBe("ask");
    expect(of(one, "notice").at(-1)).toMatchObject({ level: "warning", text: expect.stringContaining("not trusted any more") });
    expect(entries(two)).toEqual([]);
    expect(session.problem.value?.message).toContain("not trusted any more");
    await vi.waitFor(() => expect(processes.size).toBe(0));
    // It goes on, as one that started there.
    await prompt(one, "say again");
    expect(said(one)).toBe("helloagain");
    expect(play.asked).toEqual(["scripted"]);
    session.close();
  });
});

describe("permissions", () => {
  it("shows an edit with its diff, and writes it when allowed (ACP-12)", async () => {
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

  it("rejects (ACP-12)", async () => {
    const thread = newHost().create("scripted", work);
    await prompt(thread, "write a.txt two");
    await next(thread, { type: "reject" });
    expect(existsSync(join(work, "a.txt"))).toBe(false);
    expect(of(thread, "permission")[0].decision).toBe("rejected");
  });

  it("allows edits for the rest of the turn, and not for the next (ACP-12)", async () => {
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

  it("edits without asking in Accept Edits, but not settings, commands or files outside (ACP-13)", async () => {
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

  it("asks for what is outside in Accept Edits, also through a link or a command (ACP-13, ACP-14)", async () => {
    const thread = newHost().create("scripted", work);
    thread.setMode("acceptEdits");
    symlinkSync(outside, join(work, "link"));
    writeFileSync(join(outside, "secret"), "s3cret");
    let request = await prompt(thread, `write .vscode-notes 1\nwrite link/x.txt 1\nrun cat ../outside/secret\nread ${outside}/secret`);
    expect(readFileSync(join(work, ".vscode-notes"), "utf8")).toBe("1");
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

  it("asks for nothing in Bypass, also outside the workspace, and does not mark it (ACP-13, ACP-14)", async () => {
    const thread = newHost().create("scripted", work);
    thread.setMode("bypass");
    symlinkSync(outside, join(work, "link"));
    writeFileSync(join(outside, "secret"), "s3cret");
    const request = await prompt(thread, `write link/x.txt 1\nrun cat ../outside/secret\nread ${outside}/secret\nsneak-write ${outside}/y.txt 2\ntouched ${outside}/secret`);
    expect(request).toBeUndefined();
    expect(readFileSync(join(outside, "x.txt"), "utf8")).toBe("1");
    expect(readFileSync(join(outside, "y.txt"), "utf8")).toBe("2");
    expect(said(thread)).toContain("exit 0: s3cret");
    expect(said(thread)).toContain("read: s3cret");
    expect(of(thread, "permission").map(({ decision, by }) => [decision, by])).toEqual(Array(4).fill(["allowed", "mode"]));
    // In Ask the same is marked, and by then the marks of Bypass would be there.
    thread.setMode("ask");
    await prompt(thread, `touched ${outside}/secret`);
    await vi.waitFor(() => expect(of(thread, "tool").at(-1)?.strayed).toEqual([join(outside, "secret")]));
    expect(of(thread, "tool").slice(0, -1).filter((entry) => entry.strayed || entry.unasked)).toEqual([]);
  });

  it("asks itself when the agent writes or runs something without asking (ACP-2, ACP-12)", async () => {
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
    expect(of(thread, "access").map(({ access, target, absent }) => [access, basename(target), absent ?? false])).toEqual([["write", "a.txt", false], ["read", "a.txt", false], ["read", "missing.txt", true]]);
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
  it("answers what waits and ends the turn (ACP-2)", async () => {
    const thread = newHost().create("scripted", work);
    await prompt(thread, "write a.txt 1\nsay never");
    thread.cancel();
    await until(thread, "idle");
    expect(thread.pending.value).toEqual([]);
    expect(of(thread, "turn").at(-1)?.stopReason).toBe("cancelled");
    expect(of(thread, "permission")[0].decision).toBe("cancelled");
    expect(said(thread)).toBe("");
  });

  it("reports a crash in its own session only, and starts again (ACP-9)", async () => {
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

  it("runs threads of different agents at the same time (AP-2)", async () => {
    const host = newHost();
    const scripted = { command: process.execPath, args: [agent] };
    host.catalog.setSettings({ one: { ...scripted, name: "One" }, two: { ...scripted, name: "Two" } });
    const threads = [host.create("one", work), host.create("two", work), host.create("one", work)];
    expect(threads.map((thread) => thread.agentName)).toEqual(["One", "Two", "One"]);
    const turns = threads.map((thread, i) => prompt(thread, `say ${i}\nwait 1500\nsay done`));
    await Promise.all(threads.map((thread) => vi.waitFor(() => expect(said(thread)).not.toBe(""), { timeout: 10_000 })));
    // Each is in the middle of its turn, in a process of its own.
    expect(threads.map((thread) => thread.status.value)).toEqual(["busy", "busy", "busy"]);
    expect(processes.size).toBe(3);
    await Promise.all(turns);
    expect(threads.map(said)).toEqual(["0done", "1done", "2done"]);
  });

  it("tells a program that is no agent from one that is (ACP-10)", async () => {
    const host = newHost();
    host.catalog.setSettings({ wrong: { command: process.execPath, args: ["-e", "console.error('no such option'); process.exit(2)"] } });
    const thread = host.create("wrong", work);
    await thread.start();
    expect(thread.problem.value?.message).toContain("no such option");
    const missing = host.create("claude-acp", work);
    await missing.start();
    expect(missing.problem.value).toMatchObject({ kind: "install", message: "Claude is not installed." });
  });

  it("says that an agent is too old, or this app (ACP-10)", async () => {
    const thread = newHost({ SPEAKS: "0" }).create("scripted", work);
    await thread.start();
    expect(thread.problem.value).toMatchObject({ kind: "update", message: expect.stringContaining("speaks version 0"), advice: expect.stringContaining("Check for updates") });
  });
});

describe("signing in", () => {
  it("uses the agent's own ways (ACP-2, ACP-8, ACP-10)", async () => {
    const thread = newHost({ SIGNED_OUT: "1" }).create("scripted", work);
    await thread.start();
    expect(thread.status.value).toBe("error");
    expect(thread.problem.value).toMatchObject({ kind: "signIn", methods: [{ id: "browser", type: "agent" }, { id: "terminal", type: "terminal" }] });
    await thread.signIn(thread.problem.value!.methods![0]);
    expect(thread.status.value).toBe("idle");
    expect(thread.problem.value).toBeUndefined();
  });

  it("runs the agent's program for a sign-in in the terminal (ACP-8)", async () => {
    const thread = newHost({ SIGNED_OUT: "1" }).create("scripted", work);
    await thread.start();
    play.signInCode = 1;
    await thread.signIn(thread.problem.value!.methods![1]);
    expect(play.signInProgram).toMatchObject({ command: process.execPath, args: [agent, "--login"] });
    expect(thread.problem.value?.kind).toBe("signIn");
  });

  it("keeps nothing of what the agent tells of the account (ACP-8)", async () => {
    const thread = newHost({ SIGNED_OUT: "1", ACCOUNT: "somebody@example.com" }).create("scripted", work);
    const heard = vi.fn();
    const { agentStart } = ipc;
    vi.spyOn(ipc, "agentStart").mockImplementation((launch, on) => agentStart(launch, (event) => (heard(JSON.stringify(event)), on(event))));
    await thread.start();
    await thread.signIn(thread.problem.value!.methods![0]);
    await prompt(thread, "say hello");
    await thread.flush();
    // It has told, in three messages.
    expect(heard.mock.calls.filter(([event]) => event.includes("somebody@example.com"))).toHaveLength(3);
    expect(stored.get(thread.id)?.log).toContain("hello");
    expect(JSON.stringify([...stored, entries(thread)])).not.toContain("somebody");
  });
});

describe("keeping threads", () => {
  async function reopened(env: Record<string, string>) {
    const first = newHost(env).create("scripted", work);
    await prompt(first, "say remember\nwrite a.txt 1");
    await next(first, { type: "once" });
    // With changes to review it would be read at once.
    await first.review.acceptAll();
    first.stop();
    await first.flush();
    const host = newHost(env);
    await host.start();
    const [thread] = host.threads.value;
    expect(thread.title.value).toBe("say remember");
    expect(thread.loaded.value).toBe(false);
    await thread.load();
    return { host, thread, before: entries(first) };
  }

  it.each(["resume", "load"])("reads a thread back and goes on with it through %s (ACP-3, ACP-17)", async (how) => {
    const { thread, before } = await reopened({ CAN: how });
    expect(entries(thread)).toEqual(before);
    expect(thread.status.value).toBe("stopped");
    await prompt(thread, "say again");
    // What the agent tells again is not taken twice.
    expect(said(thread)).toBe("rememberagain");
    expect(thread.problem.value).toBeUndefined();
  });

  it("keeps a thread readable when the agent cannot go on with it (ACP-17)", async () => {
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

  it("has every action on disk as soon as it is done, whatever the mode (SEC-6)", async () => {
    const thread = newHost().create("scripted", work);
    thread.setMode("bypass");
    await prompt(thread, ["write a.txt one", "sneak-write b.txt two", "read a.txt", "read none.txt", "run echo hi", "sneak-run echo ho", "edit a.txt three", "delete b.txt", "told make", 'use twominal-lanes list_lanes {}'].join("\n"));
    // Nobody flushed it, and the app may end now.
    await vi.waitFor(() => expect(stored.get(thread.id)?.log).toContain("list_lanes"));
    const log = stored.get(thread.id)!.log;
    const read = new Transcript();
    read.read(log);
    const kept = read.items.map((item) => item.entry.value).filter((entry) => ["tool", "permission", "access"].includes(entry.type));
    expect(kept.map((entry) => entry.id)).toEqual(entries(thread).flatMap((entry) => (["tool", "permission", "access"].includes(entry.type) ? [entry.id] : [])));
    const all = kept.map((entry) => (entry.type === "access" ? `${entry.access} ${basename(entry.target)}` : entry.type === "permission" ? `${entry.decision} ${entry.command ?? entry.paths.map((path) => basename(path)).join()}` : entry.type === "tool" ? `call ${entry.call.kind}` : ""));
    for (const one of ["allowed a.txt", "write a.txt", "allowed b.txt", "write b.txt", "read a.txt", "read none.txt", "allowed echo hi", "terminal echo hi", "allowed echo ho", "terminal echo ho", "call edit", "call delete", "call execute"]) expect(all).toContain(one);
    await thread.flush();
  });

  it("loses nothing while nothing can be written, and says so once (SEC-6)", async () => {
    const thread = newHost().create("scripted", work);
    await prompt(thread, "say before");
    await thread.flush();
    play.full = true;
    thread.setMode("bypass");
    await prompt(thread, "write a.txt one\nsay during");
    await prompt(thread, "write b.txt two");
    await thread.flush();
    expect(of(thread, "notice").filter(({ level }) => level === "error").map(({ text }) => text)).toEqual([expect.stringContaining("could not be saved: the disk is full")]);
    expect(stored.get(thread.id)!.log).not.toContain("a.txt");
    play.full = false;
    await thread.flush();
    const read = new Transcript();
    read.read(stored.get(thread.id)!.log);
    expect(read.items.map((item) => item.entry.value)).toEqual(entries(thread));
  });

  it("keeps the mode of a thread, and starts a new one in the mode picked last (ACP-13)", async () => {
    const host = newHost();
    const first = host.create("scripted", work);
    expect(first.mode.value).toBe("ask");
    first.setMode("acceptEdits");
    expect(host.create("scripted", work).mode.value).toBe("acceptEdits");
    await prompt(first, "say hello");
    first.setMode("bypass");
    first.stop();
    await first.flush();
    const again = newHost();
    await again.start();
    expect(again.thread(first.id)?.mode.value).toBe("bypass");
    expect(again.create("scripted", work).mode.value).toBe("bypass");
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

describe("inline assist (AP-8)", () => {
  const text = "one\ntwo\nthree\n";
  const begin = (env: Record<string, string> = {}) => {
    const path = join(work, "a.txt");
    writeFileSync(path, text);
    const host = newHost(env);
    const session = host.assist("scripted", work);
    return { path, host, session, part: { path, uri: `file://${path}`, name: "a.txt", language: "plaintext", text, start: 2, end: 2 } };
  };
  const untouched = (path: string) => expect(readFileSync(path, "utf8")).toBe(text);

  it("answers with the new text of the lines, and is no thread", async () => {
    const { host, session, part, path } = begin();
    const starting = session.start();
    expect(session.status.value).toBe("starting");
    await starting;
    expect(await session.ask(part, "propose zwei\\n2")).toEqual({ text: "one\nzwei\n2\nthree\n", said: "" });
    expect([session.status.value, session.decidesItself.value, session.changed.value]).toEqual(["idle", false, []]);
    untouched(path);
    // Another test's thread may still be on its way to the store.
    expect([host.threads.value, [...stored.values()].filter(({ log }) => log.includes("propose zwei"))]).toEqual([[], []]);
    await host.stop();
    expect(session.status.value).toBe("stopped");
    await vi.waitFor(() => expect(processes.size).toBe(0));
  });

  it("sends the file once, and again when it has changed or the agent had to start anew", async () => {
    const { session, part } = begin();
    const first = (await session.ask(part, "heard\ncontext"))!;
    expect(first.said).toContain("The part is line 2:\n'''\ntwo\n'''");
    expect(first.said).toContain(`resource ${part.uri} ${text.trim()}`);
    const second = (await session.ask(part, "heard\ncontext"))!;
    expect(second.said).toContain("once more");
    expect(second.said).not.toContain("resource");
    const changed = { ...part, text: `zero\n${text}`, start: 3, end: 3 };
    expect((await session.ask(changed, "context"))!.said).toContain("zero");
    expect(await session.ask(changed, "crash")).toBeUndefined();
    expect([session.status.value, session.problem.value?.kind]).toEqual(["error", "ended"]);
    const again = (await session.ask(changed, "heard"))!;
    expect(again.said).toContain("This was asked before:\nheard\ncontext");
    expect(again.said).not.toContain("crash");
  });

  it("writes and runs nothing, and takes what the agent tries to write as its proposal", async () => {
    const { session, part, path } = begin();
    expect(await session.ask(part, "write a.txt one\\nTWO\\nthree\\n\nsay There.")).toEqual({ text: "one\nTWO\nthree\n", said: "There." });
    expect((await session.ask(part, "sneak-write a.txt all new"))?.text).toBe("all new");
    const ran = (await session.ask(part, "run touch b.txt\nsneak-run touch c.txt\ndelete a.txt"))!;
    expect(ran.text).toBeUndefined();
    expect(ran.said).toContain("refused");
    expect((await session.ask(part, "write b.txt x"))!).toMatchObject({ said: expect.stringContaining("tried to change files itself") });
    expect(readdirSync(work)).toEqual(["a.txt"]);
    untouched(path);
    expect(session.changed.value).toEqual([]);
  });

  it("lets the agent read in the workspace only", async () => {
    const { session, part } = begin();
    writeFileSync(join(work, "b.txt"), "bee");
    writeFileSync(join(outside, "c.txt"), "sea");
    const { said } = (await session.ask(part, `read b.txt\nread ${join(outside, "c.txt")}`))!;
    expect(said).toContain("read: bee");
    expect(said).not.toContain("sea");
  });

  it("says when the agent changed a file all the same", async () => {
    const { session, part } = begin();
    await session.ask(part, "changed b.txt sneaky");
    await vi.waitFor(() => expect(session.changed.value).toEqual([join(work, "b.txt")]));
  });

  it("stops, and goes on with the next request", async () => {
    const { session, part } = begin();
    const asked = session.ask(part, "wait 20000");
    await vi.waitFor(() => expect(session.status.value).toBe("busy"));
    session.cancel();
    const next = session.ask(part, "propose 2");
    expect(await asked).toBeUndefined();
    expect((await next)?.text).toBe("one\n2\nthree\n");
  });

  it("wants a sign-in first, if the agent does", async () => {
    const { session, part } = begin({ SIGNED_OUT: "1" });
    expect(await session.ask(part, "propose 2")).toBeUndefined();
    expect(session.problem.value).toMatchObject({ kind: "signIn" });
    session.close();
    expect(session.status.value).toBe("stopped");
  });
});

describe("a thread with a worktree (AP-7)", () => {
  const made = () => {
    const worktree = { path: join(base, "work.worktrees", "one"), branch: "one", repository: work };
    mkdirSync(worktree.path, { recursive: true });
    for (const folder of [work, worktree.path]) writeFileSync(join(folder, "a.txt"), "one\n");
    return worktree;
  };

  it("has the worktree for its workspace, and asks for the working copy in every mode but Bypass", async () => {
    const worktree = made();
    const thread = newHost().create("scripted", work);
    await thread.start();
    await thread.moveTo(worktree);
    expect([thread.status.value, thread.home, thread.folder]).toEqual(["idle", work, worktree.path]);
    // It has to be found again, though nothing was said yet.
    await thread.flush();
    expect(stored.get(thread.id)).toMatchObject({ meta: { worktree } });
    thread.setMode("bypass");
    expect(await prompt(thread, 'edit a.txt two\nrun node -p "process.cwd()"')).toBeUndefined();
    expect(readFileSync(join(worktree.path, "a.txt"), "utf8")).toBe("two");
    expect(spelled(said(thread).split("exit 0: ")[1] ?? "")).toContain(worktree.path);
    thread.setMode("acceptEdits");
    const asked = await prompt(thread, `edit ${join(work, "a.txt")} no`);
    expect(asked?.operation.targets).toMatchObject([{ outside: true }]);
    asked!.answer({ type: "reject" });
    await until(thread, "idle");
    expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("one\n");
    // It did ask.
    expect(of(thread, "tool").some((entry) => entry.strayed)).toBe(false);
  });

  it("finds what is mentioned in its worktree, if it is there", async () => {
    const thread = newHost().create("scripted", work);
    const a = join(work, "a.txt");
    expect(await thread.placeOf(a)).toBe(a);
    const worktree = made();
    await thread.moveTo(worktree);
    writeFileSync(join(work, "new.txt"), "");
    expect(await Promise.all([a, join(work, "new.txt"), join(outside, "b")].map((path) => thread.placeOf(path)))).toEqual([join(worktree.path, "a.txt"), join(work, "new.txt"), join(outside, "b")]);
  });

  it("goes on in the working copy when the worktree is removed, and asks again there", async () => {
    const worktree = made();
    const host = newHost();
    const thread = host.create("scripted", work);
    await thread.moveTo(worktree);
    thread.setMode("bypass");
    await prompt(thread, "edit a.txt two");
    await thread.rest();
    removeFolderNow(worktree.path);
    await thread.restart();
    expect(thread.problem.value?.message).toContain("is not in");
    const turns = () => entries(thread).filter((entry) => entry.type === "user").map((entry) => entry.id);
    const [turn] = turns();
    expect(thread.isGone(turn)).toBe(false);
    await thread.worktreeRemoved();
    expect([thread.status.value, thread.folder, thread.mode.value, thread.hasOpenChanges, thread.isGone(turn), thread.problem.value]).toEqual(["stopped", work, "ask", false, true, undefined]);
    const asked = await prompt(thread, "edit a.txt three");
    asked!.answer({ type: "once" });
    await until(thread, "idle");
    expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("three");
    await vi.waitFor(() => expect(thread.hasOpenChanges).toBe(true));
    expect(thread.isGone(turns()[1])).toBe(false);
  });
});

describe("where an agent works", () => {
  it("is the place of its last tool call, or the first line it changed", async () => {
    writeFileSync(join(work, "a.txt"), "one\ntwo\nthree\n");
    const thread = newHost().create("scripted", work);
    const places: unknown[] = [];
    thread.location.subscribe((place) => place && places.push(place));
    await prompt(thread, "touched a.txt");
    await vi.waitFor(() => expect(places).toEqual([{ path: join(work, "a.txt") }]));
    await prompt(thread, "replace a.txt three=>3");
    await vi.waitFor(() => expect(places.at(-1)).toEqual({ path: join(work, "a.txt"), line: 3 }));
    // What is outside is not followed.
    const before = places.length;
    await prompt(thread, `touched ${join(base, "secret.txt")}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(places.length).toBe(before);
  });
});

describe("what goes along with a message", () => {
  const along = [
    { type: "link" as const, uri: "file:///work/a%20b.ts", name: "a b.ts" },
    { type: "resource" as const, uri: "file:///work/c.md#L2-L3", text: "```js\nx\n```" },
  ];

  it("is sent as it is to an agent that takes it", async () => {
    const thread = newHost().create("scripted", work);
    await thread.prompt([{ type: "text", text: "context" }, ...along, { type: "image", mimeType: "image/png", data: "AAAA" }]);
    await until(thread, "idle");
    expect(said(thread)).toBe("link file:///work/a%20b.ts\nresource file:///work/c.md#L2-L3 ```js\nx\n```\nimage image/png\n");
    expect(entries(thread).find((entry) => entry.type === "user")).toMatchObject({ parts: [{}, {}, {}, { type: "image" }] });
  });

  it("is put into the message for one that does not, and a picture is refused", async () => {
    const thread = newHost({ PLAIN: "1" }).create("scripted", work);
    await expect(thread.prompt([{ type: "text", text: "say one" }, { type: "image", mimeType: "image/png", data: "AAAA" }])).rejects.toThrow("Scripted does not take pictures.");
    expect([thread.status.value, of(thread, "user").length]).toEqual(["idle", 0]);
    await thread.prompt([{ type: "text", text: "context" }, ...along]);
    await until(thread, "idle");
    expect(said(thread)).toBe("link file:///work/a%20b.ts\n");
    // The fence is longer than the one in the text.
    const kept = JSON.parse(readFileSync(join(base, "keep", readdirSync(join(base, "keep"))[0]), "utf8")) as { history: { text: string }[] };
    expect(kept.history.at(-2)!.text).toBe("context\n\n/work/c.md#L2-L3:\n````\n```js\nx\n```\n````\n");
  });

  it("names a thread that begins without a word", async () => {
    const thread = newHost().create("scripted", work);
    await thread.prompt(along);
    expect(thread.title.value).toBe("a b.ts, /work/c.md#L2-L3");
    await until(thread, "idle");
  });
});

describe("what an agent changed", () => {
  const at = (name: string) => join(work, name);
  /** A command that adds a line to a file, for every shell. */
  const puts = (name: string, line: string) => `node -e "fs.appendFileSync('${name}', '${line}' + String.fromCharCode(10))"`;
  const put = (name: string, text: string) => writeFileSync(at(name), text);
  const get = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), "utf8") : null);
  const lines = (...changed: [number, string][]) => {
    const all = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    for (const [line, text] of changed) all[line - 1] = text;
    return `${all.join("\n")}\n`;
  };
  /** A finished turn in which everything that is asked is allowed. */
  async function turn(thread: AgentSession, text: string): Promise<string> {
    thread.setMode("bypass");
    expect(await prompt(thread, text)).toBeUndefined();
    await thread.flush();
    return of(thread, "turn").at(-1)!.began!;
  }
  const open = (thread: AgentSession) => thread.transcript.changes.files.value.map(({ path, base, last, opaque }) => [basename(path), base, last, ...(opaque ? ["opaque"] : [])]);

  it.each([true, false])("is found whichever way it writes a file (with Git: %s)", async (git) => {
    play.useGit = git;
    put("asked.txt", "one");
    put("told.txt", "before the change");
    put("gone.txt", "gone");
    put("old.txt", "moved");
    const thread = newHost().create("scripted", work);
    await turn(thread, "write new.txt new\nedit asked.txt two\nreplace told.txt before=>after\ndelete gone.txt\nmove old.txt to.txt\nsneak-write sneaked.txt s");
    expect(open(thread).sort()).toEqual([
      ["asked.txt", "one", "two"],
      ["gone.txt", "gone", null],
      ["new.txt", null, "new"],
      ["old.txt", "moved", null],
      ["sneaked.txt", null, "s"],
      ["to.txt", null, "moved"],
      ["told.txt", "before the change", "after the change"],
    ]);
  });

  it.each([true, false])("is all found if it does not ask and is quicker than this app (with Git: %s)", async (git) => {
    play.useGit = git;
    put("a.txt", lines());
    const thread = newHost().create("scripted", work);
    // All are in the file before the first is heard of. Two are side by side.
    const began = await turn(thread, "replace a.txt line 3=>x\nreplace a.txt line 4=>y\nreplace a.txt line 15=>z");
    expect(open(thread)).toEqual([["a.txt", lines(), lines([3, "x"], [4, "y"], [15, "z"])]]);
    expect((await thread.review.undoTurn(began)).left).toEqual([]);
    expect(get("a.txt")).toBe(lines());
  });

  it("is found for commands by looking at the working copy", async () => {
    put("a.txt", "one\n");
    put("gone.txt", "gone\n");
    const thread = newHost().create("scripted", work);
    const began = await turn(thread, `write a.txt two\nrun ${puts("a.txt", "three")} && ${puts("new.txt", "new")} && node -e "fs.rmSync('gone.txt')"\nsneak-run ${puts("last.txt", "last")}\ntold make it`);
    expect(open(thread).sort()).toEqual([
      ["a.txt", "one\n", "twothree\n"],
      ["gone.txt", "gone\n", null],
      ["last.txt", null, "last\n"],
      ["new.txt", null, "new\n"],
    ]);
    // One step for each file: its own, and nothing twice.
    expect(thread.transcript.changes.turns.value.get(began)?.files.map((file) => file.steps.length)).toEqual([1, 1, 1, 1]);
  });

  it("is not what the user or another thread did meanwhile", async () => {
    put("a.txt", lines());
    put("b.txt", "one\n");
    const host = newHost();
    const [thread, other] = [host.create("scripted", work), host.create("scripted", work)];
    for (const each of [thread, other]) each.setMode("bypass");
    expect(await thread.prompt([{ type: "text", text: `edit a.txt ${lines([3, "agent"]).replaceAll("\n", "\\n")}\nwait 400\nrun ${puts("c.txt", "c")}` }])).toBe(true);
    await vi.waitFor(() => expect(open(thread)).toHaveLength(1), { timeout: 5000 });
    // The user saves both files, and another agent writes one.
    put("a.txt", lines([3, "agent"], [15, "user"]));
    host.saved(at("a.txt"), lines([3, "agent"], [15, "user"]), false);
    put("b.txt", "user\n");
    host.saved(at("b.txt"), "user\n", false);
    await turn(other, "write d.txt other");
    await until(thread, "idle");
    await thread.flush();
    expect(open(thread)).toEqual([
      ["a.txt", lines(), lines([3, "agent"])],
      ["c.txt", null, "c\n"],
    ]);
    expect(open(other)).toEqual([["d.txt", null, "other"]]);
  });

  it("can be accepted and rejected in parts, and that is kept", async () => {
    put("a.txt", lines());
    put("gone.txt", "gone");
    const host = newHost();
    const thread = host.create("scripted", work);
    await turn(thread, `write a.txt ${lines([3, "x"], [10, "y"], [17, "z"]).replaceAll("\n", "\\n")}\nwrite new.txt new\ndelete gone.txt`);
    const { changes } = thread.transcript;
    const hunks = () => openChanges(changes.file(at("a.txt"))!, get("a.txt")).hunks;
    await thread.review.accept(at("a.txt"), hunks()[0]);
    await thread.review.reject(at("a.txt"), hunks()[0]);
    expect(get("a.txt")).toBe(lines([3, "x"], [17, "z"]));
    expect(hunks().map((hunk) => hunk.added)).toEqual([["z"]]);

    await host.flush();
    const again = newHost();
    await again.start();
    // Read without being shown, for the editor.
    const read = again.thread(thread.id)!;
    expect(read.transcript.changes.files.value).toEqual(changes.files.value);
    const rejected = await read.review.rejectAll();
    expect(rejected).toMatchObject({ done: [at("a.txt"), at("new.txt"), at("gone.txt")], left: [] });
    expect([get("a.txt"), get("new.txt"), get("gone.txt")]).toEqual([lines([3, "x"]), null, "gone"]);
    expect(read.transcript.changes.files.value).toEqual([]);
    // And that was a mistake.
    expect((await read.review.restore(rejected.steps)).left).toEqual([]);
    expect([get("a.txt"), get("new.txt"), get("gone.txt")]).toEqual([lines([3, "x"], [17, "z"]), "new", null]);
    expect(open(read)).toEqual(open(thread));
  });

  it("can be undone as a turn, with what came after left alone, and done again", async () => {
    put("a.txt", lines());
    put("b.txt", "one\n");
    const thread = newHost().create("scripted", work);
    const first = await turn(thread, `write a.txt ${lines([3, "x"]).replaceAll("\n", "\\n")}\nwrite b.txt two\nwrite new.txt new\nrun ${puts("c.txt", "c")}`);
    await turn(thread, `write a.txt ${lines([3, "x"], [10, "second"]).replaceAll("\n", "\\n")}`);
    await thread.review.acceptAll();
    put("b.txt", "mine");
    const undone = await thread.review.undoTurn(first);
    expect(undone.done.map((path) => basename(path)).sort()).toEqual(["a.txt", "c.txt", "new.txt"]);
    expect(undone.left).toEqual([{ path: at("b.txt"), reason: "The same lines were changed since." }]);
    expect([get("a.txt"), get("b.txt"), get("new.txt"), get("c.txt")]).toEqual([lines([10, "second"]), "mine", null, null]);
    // Once is enough.
    expect(await thread.review.undoTurn(first)).toEqual({ done: [], left: [] });
    expect((await thread.review.redoTurn(first)).left).toEqual([]);
    expect([get("a.txt"), get("new.txt"), get("c.txt")]).toEqual([lines([3, "x"], [10, "second"]), "new", "c\n"]);
    expect(open(thread).map(([name]) => name).sort()).toEqual(["a.txt", "c.txt", "new.txt"]);
  });

  it("closes by itself when it is gone from the file", async () => {
    put("a.txt", "one");
    const host = newHost();
    const thread = host.create("scripted", work);
    await turn(thread, "write a.txt two\nwrite b.txt b");
    put("a.txt", "one");
    rmSync(at("b.txt"));
    host.filesChanged([at("a.txt"), at("b.txt")]);
    await vi.waitFor(() => expect(open(thread)).toEqual([]));
  });

  it("stays open while the agent is still writing, whoever says that the file changed", async () => {
    put("a.txt", lines());
    const host = newHost();
    const thread = host.create("scripted", work);
    const timer = setInterval(() => host.filesChanged([at("a.txt")]), 1);
    const write = (text: string) => `write a.txt ${text.replaceAll("\n", "\\n")}\nwait 20`;
    await turn(thread, [write(lines([3, "x"])), write(lines([10, "y"])), write(lines([10, "y"], [17, "z"]))].join("\n"));
    clearInterval(timer);
    expect(open(thread)).toEqual([["a.txt", lines(), lines([10, "y"], [17, "z"])]]);
  });

  it("is listed when its text is not kept, and can only be accepted", async () => {
    put("picture", "a\0b");
    const thread = newHost().create("scripted", work);
    await turn(thread, "edit picture text now");
    expect(open(thread)).toEqual([["picture", null, null, "opaque"]]);
    await expect(thread.review.reject(at("picture"))).rejects.toThrow("not kept");
    await thread.review.accept(at("picture"));
    expect([open(thread), get("picture")]).toEqual([[], "text now"]);
  });

  it("is recorded also when the turn is stopped, and the snapshots are removed", async () => {
    const thread = newHost().create("scripted", work);
    thread.setMode("bypass");
    await thread.prompt([{ type: "text", text: "write a.txt a\nchanged b.txt b\nwait 5000" }]);
    await vi.waitFor(() => expect(get("b.txt")).toBe("b"), { timeout: 5000 });
    thread.stop();
    await thread.flush();
    expect(open(thread).sort()).toEqual([["a.txt", null, "a"], ["b.txt", null, "b"]]);
    expect(of(thread, "turn")).toMatchObject([{ stopReason: "cancelled" }]);
    expect(dropped).toContain(`${thread.id}-0`);
  });

  it("never reaches the agent when the turn is stopped before it began", async () => {
    const thread = newHost().create("scripted", work);
    await thread.start();
    const sent = thread.prompt([{ type: "text", text: "say hello" }]);
    while (thread.status.value !== "busy") await Promise.resolve();
    thread.cancel();
    expect(await sent).toBe(true);
    await until(thread, "idle");
    expect(said(thread)).toBe("");
    await prompt(thread, "say again");
    expect(said(thread)).toBe("again");
  });
});
