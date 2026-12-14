import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../platform/ipc", async () => (await import("./testing/platform.node")).ipc);
vi.mock("../editor-core/workspaceEdit", async () => (await import("./testing/platform.node")).workspaceEdit);

import { MESSAGE_LIMIT } from "./laneMessages";
import type { AgentSession } from "./session";
import { newHost, next, of, prompt, said, until } from "./testing/host.node";
import { eachTestAnew, openLaneTokens, work } from "./testing/platform.node";
import type { PermissionMode } from "./transcript";

eachTestAnew();

function withLanes(...modes: PermissionMode[]) {
  const host = newHost();
  const threads = modes.map((mode) => {
    const thread = host.create("scripted", work);
    thread.setMode(mode);
    host.harness.add(thread);
    return thread;
  });
  return { host, threads };
}
/** What other lanes told it. */
const told = (thread: AgentSession) =>
  of(thread, "user").flatMap(({ from, parts }) => (from ? [`${from.kind ?? "question"} ${from.lane}: ${parts.map((part) => (part.type === "text" ? part.text : "")).join("")}`] : []));
const notices = (thread: AgentSession) => of(thread, "notice").map((notice) => notice.text);
const turns = (thread: AgentSession) => of(thread, "turn").length;
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 5 });

describe("messages between lanes (HAR-8)", () => {
  it("go to the other lane, and its answer comes back by itself", async () => {
    const { threads } = withLanes("ask", "ask");
    const [one, two] = threads;
    const asked = await prompt(one, "say Let me ask.\ntell Scripted-2 think hm\\nheard\\nsay forty-two");
    // The user sees what is sent, and to whom.
    expect(asked?.operation).toMatchObject({ kind: "other", targets: [], input: { lane: "Scripted-2", message: "think hm\nheard\nsay forty-two" } });
    await next(one, { type: "once" });
    await eventually(() => expect(told(one)).toHaveLength(1));
    await until(one, "idle");
    expect(told(two)).toEqual(["question Scripted-1: think hm\nheard\nsay forty-two"]);
    const heard = said(two);
    expect(heard).toMatch(/This message is from Scripted-1, another agent.*It is not from the user.*goes back to Scripted-1 by itself/s);
    // What is kept and shown is the message alone, and all that the other lane said is the answer.
    expect(told(one)[0]).toBe(`answer Scripted-2: ${heard.trim()}`);
    expect(told(one)[0]).toMatch(/forty-two$/);
    expect([one.waitsFor.value, turns(one), turns(two)]).toEqual([[], 2, 1]);
  });

  it("are the user's to allow, also if the agent does not ask (SEC-1)", async () => {
    const { threads } = withLanes("ask", "ask");
    const [one, two] = threads;
    const sneak = (text: string) => `sneak-use twominal-lanes send_message {"lane":"Scripted-2","message":"${text}"}`;
    const asked = await prompt(one, `${sneak("say no")}\n${sneak("say yes")}`);
    expect(asked).toMatchObject({ operation: { kind: "other", title: "Send a message to Scripted-2" }, content: [{ type: "content", part: { type: "text", text: "say no" } }] });
    await next(one, { type: "reject" });
    expect(of(two, "user")).toEqual([]);
    expect(said(one)).toContain("failed: The user rejected this.");
    await next(one, { type: "once" });
    await eventually(() => expect(told(one)).toEqual(["answer Scripted-2: yes"]));
    expect(of(one, "permission").map(({ decision, by }) => `${decision} ${by}`)).toEqual(["rejected user", "allowed user"]);
    // What cannot be sent is no question, and looking who is there is none either.
    expect(await prompt(one, 'sneak-use twominal-lanes send_message {"lane":"Nobody","message":"hi"}\nsneak-use twominal-lanes list_lanes {}')).toBeUndefined();
    expect(said(one)).toContain("failed: There is no lane “Nobody”.");
    expect(said(one)).toContain("used: You are Scripted-1.");
    expect(of(one, "access")).toMatchObject([{ access: "tool", target: "send_message", input: { lane: "Scripted-2", message: "say yes" } }, { access: "tool", target: "list_lanes" }]);
  });

  it("are asked about once, and are in the transcript where nothing is asked", async () => {
    const { threads } = withLanes("bypass", "ask");
    const [one, two] = threads;
    await prompt(one, 'sneak-use twominal-lanes send_message {"lane":"Scripted-2","message":"say hi"}');
    await eventually(() => expect(told(one)).toEqual(["answer Scripted-2: hi"]));
    expect(of(one, "permission")).toMatchObject([{ title: "Send a message to Scripted-2", decision: "allowed", by: "mode" }]);
    expect(told(two)).toEqual(["question Scripted-1: say hi"]);
  });

  it("leave a lane waiting, and say for whom", async () => {
    const { host, threads } = withLanes("bypass", "bypass");
    const [one, two] = threads;
    await one.prompt([{ type: "text", text: "tell Scripted-2 wait 300\\nsay done" }]);
    await until(one, "waiting");
    expect(host.messages.waitsOf(one)).toMatchObject([{ lane: "Scripted-2" }]);
    await until(two, "busy");
    await until(one, "idle");
    await eventually(() => expect(told(one)).toEqual(["answer Scripted-2: done"]));
    expect(host.messages.waitsOf(one)).toEqual([]);
  });

  it("go on to a third lane, whose answer comes first", async () => {
    const { threads } = withLanes("bypass", "bypass", "bypass");
    const [one, two, three] = threads;
    await one.prompt([{ type: "text", text: "tell Scripted-2 tell Scripted-3 say say found" }]);
    await eventually(() => expect(told(one)).toEqual(["answer Scripted-2: found"]));
    expect(told(three)).toEqual(["question Scripted-2: say say found"]);
    expect(told(two)).toEqual(["question Scripted-1: tell Scripted-3 say say found", "answer Scripted-3: say found"]);
  });

  it("are not taken by a lane that waits itself before it has gone on", async () => {
    const { threads } = withLanes("bypass", "bypass", "bypass", "bypass");
    const [one, two, , four] = threads;
    writeFileSync(join(work, "late"), "wait 300\nsay say late\n");
    await one.prompt([{ type: "text", text: "tell Scripted-2 tell Scripted-3 play late" }]);
    await until(two, "waiting");
    await four.prompt([{ type: "text", text: "tell Scripted-2 say and you" }]);
    await until(four, "waiting");
    expect(two.queue.items.value.map((item) => item.from?.lane)).toEqual(["Scripted-4"]);
    expect(two.goesOn).toBe(false);
    await eventually(() => expect(told(four)).toEqual(["answer Scripted-2: and you"]));
    // Each got the answer to its own message.
    expect(told(one)).toEqual(["answer Scripted-2: late"]);
    expect(told(two).map((text) => text.split(":")[0])).toEqual(["question Scripted-1", "answer Scripted-3", "question Scripted-4"]);
  });

  it("do not go in a circle", async () => {
    const { threads } = withLanes("bypass", "bypass", "bypass");
    const [one, two, three] = threads;
    await one.prompt([{ type: "text", text: "tell Scripted-2 tell Scripted-1 hi\\ntell Scripted-3 tell Scripted-1 hi" }]);
    await eventually(() => expect(told(one)).toHaveLength(1));
    expect(said(two)).toContain("refused: Scripted-1 waits for your answer");
    // Also not through others.
    expect(said(three)).toContain("refused: Scripted-1 waits for your answer");
    // The turn with the answer is the last one.
    await eventually(() => expect(turns(one)).toBe(1 + 1));
    await until(one, "idle");
    expect([told(one).length, turns(one)]).toEqual([1, 1 + 1]);
  });

  it("end at a limit, if two lanes go on and on", async () => {
    const { threads } = withLanes("bypass", "bypass");
    const [one, two] = threads;
    writeFileSync(join(work, "ping"), "tell Scripted-2 say play ping\n");
    await one.prompt([{ type: "text", text: "play ping" }]);
    await eventually(() => expect(said(one)).toContain(`refused: Lanes may send each other ${MESSAGE_LIMIT} messages`));
    await until(one, "idle");
    expect(told(two)).toHaveLength(MESSAGE_LIMIT);
    // The user's next prompt may send some again.
    await one.prompt([{ type: "text", text: "tell Scripted-2 say fine" }]);
    await eventually(() => expect(told(one).at(-1)).toBe("answer Scripted-2: fine"));
  }, 30_000);

  it("say what is wrong with them", async () => {
    const { host, threads } = withLanes("bypass", "bypass");
    const [one] = threads;
    await prompt(one, "tell Claude-9 hi\ntell Scripted-1 hi\ntell Scripted-2 \nlanes");
    const text = said(one);
    expect(text).toContain("refused: There is no lane “Claude-9”. The others are Scripted-2.");
    expect(text).toContain("refused: That is your own lane.");
    expect(text).toContain("refused: The message is empty.");
    expect(text).toContain("You are Scripted-1. The other lanes are:\n- Scripted-2 (Scripted): not running, and starts with a message; works in the same files as you; its permission mode is Bypass");
    expect(host.messages.waitsOf(one)).toEqual([]);
  });
});

describe("a lane that does not answer (HAR-8)", () => {
  it("has crashed: the one that waits hears of it and goes on", async () => {
    const { threads } = withLanes("bypass", "bypass");
    const [one, two] = threads;
    await one.prompt([{ type: "text", text: "tell Scripted-2 crash" }]);
    await eventually(() => expect(told(one)).toHaveLength(1));
    expect(told(one)[0]).toMatch(/^failure Scripted-2: Scripted ended unexpectedly/);
    await until(one, "idle");
    expect(two.status.value).toBe("error");
  });

  it.each(["starting", "busy"] as const)("was stopped by the user while %s: nobody is made to go on", async (when) => {
    const { threads } = withLanes("bypass", "bypass");
    const [one, two] = threads;
    await one.prompt([{ type: "text", text: "tell Scripted-2 wait 5000" }]);
    await until(two, when);
    two.cancel();
    await until(one, "idle");
    await until(two, "idle", "stopped");
    expect([told(one), turns(one)]).toEqual([[], 1]);
    expect(notices(one)).toContain("Scripted-2 was stopped, so there is no answer from it.");
  });

  it("never got the message, as the user took it out of the queue", async () => {
    const { threads } = withLanes("bypass", "bypass");
    const [one, two] = threads;
    // Busy for longer than the test takes, so that the message has to wait.
    await two.prompt([{ type: "text", text: "wait 5000" }]);
    await one.prompt([{ type: "text", text: "tell Scripted-2 say hi" }]);
    await until(one, "waiting");
    const [item] = two.queue.items.value;
    expect([item.from?.lane, item.steer]).toEqual(["Scripted-1", false]);
    two.queue.remove(item.id);
    expect(one.status.value).toBe("idle");
    expect(notices(one)).toContain("The message to Scripted-2 was removed, so there is no answer to it.");
    two.cancel();
    await until(two, "idle", "stopped");
    expect(told(two)).toEqual([]);
  });

  it("is not waited for any more, when the user ends the wait", async () => {
    const { host, threads } = withLanes("bypass", "bypass");
    const [one, two] = threads;
    await one.prompt([{ type: "text", text: "tell Scripted-2 wait 200\\nsay too late" }]);
    await until(one, "waiting");
    host.halt(one);
    expect(one.status.value).toBe("idle");
    expect(notices(one)).toContain("You ended the wait for Scripted-2.");
    await until(two, "idle");
    expect(said(two)).toContain("too late");
    expect([told(one), turns(one), one.queue.items.value]).toEqual([[], 1, []]);
  });

  it("is not waited for by a thread that is no lane any more", async () => {
    const { host, threads } = withLanes("bypass", "bypass");
    const [one, two] = threads;
    await one.prompt([{ type: "text", text: "tell Scripted-2 wait 100" }]);
    await until(one, "waiting");
    host.harness.remove(one);
    expect(one.status.value).toBe("idle");
    await until(two, "idle");
    expect(told(one)).toEqual([]);
  });

  it("was deleted", async () => {
    const { host, threads } = withLanes("bypass", "bypass");
    const [one, two] = threads;
    await one.prompt([{ type: "text", text: "tell Scripted-2 wait 5000" }]);
    await until(one, "waiting");
    await host.delete(two);
    expect(one.status.value).toBe("idle");
    expect(notices(one)).toContain("Scripted-2 was deleted, so there is no answer from it.");
  });
});

describe("what a turn for another lane may do (HAR-8)", () => {
  it("is no more than the lane that asked may", async () => {
    const { threads } = withLanes("ask", "bypass");
    const [one, two] = threads;
    (await prompt(one, "tell Scripted-2 write a.txt hello"))!.answer({ type: "once" });
    await until(two, "permission");
    expect([two.rights.value, two.mode.value]).toEqual(["ask", "bypass"]);
    two.pending.value[0].answer({ type: "reject" });
    await eventually(() => expect(told(one)).toHaveLength(1));
    expect(existsSync(join(work, "a.txt"))).toBe(false);
    // The user's own words to it are another matter.
    expect(await prompt(two, "write a.txt hello")).toBeUndefined();
    expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("hello");
  });

  it("stays so when the lane goes on with an answer", async () => {
    const { threads } = withLanes("acceptEdits", "bypass", "bypass");
    const [one, two, three] = threads;
    (await prompt(one, "tell Scripted-2 tell Scripted-3 say run echo hi"))!.answer({ type: "once" });
    // It may not ask the third one without a question either.
    await until(two, "permission");
    two.pending.value[0].answer({ type: "once" });
    await eventually(() => expect(told(two)).toContain("answer Scripted-3: run echo hi"));
    await until(two, "permission");
    expect([two.pending.value[0].operation.command, two.rights.value]).toEqual(["echo hi", "acceptEdits"]);
    two.pending.value[0].answer({ type: "once" });
    await until(one, "idle");
    expect(three.rights.value).toBe("bypass");
  });

  it("is its own when its own question is answered", async () => {
    const { threads } = withLanes("bypass", "ask");
    const [one] = threads;
    await one.prompt([{ type: "text", text: "tell Scripted-2 say run echo hi" }]);
    await eventually(() => expect(said(one)).toContain("exit 0: hi"));
    expect(of(one, "permission").map((entry) => entry.by)).toEqual(["mode", "mode"]);
  });
});

describe("the tools for lanes (HAR-8)", () => {
  it("are there only while the thread is a lane", async () => {
    const host = newHost();
    const thread = host.create("scripted", work);
    await prompt(thread, "tools");
    expect(said(thread)).toBe("tools: none; told of changes: 0\n");
    host.harness.add(thread);
    await prompt(thread, "tools");
    expect(said(thread)).toContain("tools: list_lanes, send_message; told of changes: 1\n");
    host.harness.remove(thread);
    await prompt(thread, "tools");
    expect(said(thread)).toMatch(/tools: none; told of changes: 2\n$/);
  });

  it("end with the agent, also one that is told again what was said before", async () => {
    const { threads } = withLanes("bypass", "bypass");
    const [one] = threads;
    await prompt(one, "lanes");
    expect(openLaneTokens()).toBe(1);
    one.stop();
    expect(openLaneTokens()).toBe(0);
    await prompt(one, "tell Scripted-2 say back");
    await eventually(() => expect(told(one)).toEqual(["answer Scripted-2: back"]));
    expect(openLaneTokens()).toBe(2);
  });
});
