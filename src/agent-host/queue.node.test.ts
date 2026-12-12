import { describe, expect, it, vi } from "vitest";

vi.mock("../platform/ipc", async () => (await import("./testing/platform.node")).ipc);
vi.mock("../editor-core/workspaceEdit", async () => (await import("./testing/platform.node")).workspaceEdit);

import type { AgentSession } from "./session";
import { newHost, of, prompt, until } from "./testing/host.node";
import { eachTestAnew, work } from "./testing/platform.node";

eachTestAnew();

const text = (value: string) => [{ type: "text" as const, text: value }];
const waiting = (thread: AgentSession) => thread.queue.items.value.map((item) => `${item.state === "waiting" ? "" : `${item.state} `}${item.parts.map((part) => (part.type === "text" ? part.text : part.type)).join("+")}`);
/** What was said to the agent, in order. */
const heard = (thread: AgentSession) => of(thread, "user").map((entry) => `${entry.steered ? "+" : ""}${entry.parts.map((part) => (part.type === "text" ? part.text : part.type)).join("+")}`);
/** What the agent said, message by message. */
const said = (thread: AgentSession) => of(thread, "agent").map((entry) => entry.parts.map((part) => (part.type === "text" ? part.text : part.type)).join(""));
const turns = (thread: AgentSession, count: number) => vi.waitFor(() => expect(of(thread, "turn").length).toBe(count), { timeout: 5000 });
const create = (env?: Record<string, string>) => newHost(env).create("scripted", work);

describe("a prompt while the agent works (HAR-6)", () => {
  it("waits in the queue, and goes out in order", async () => {
    const thread = create();
    expect(await thread.submit(text("wait 50\nsay one"))).toBe("sent");
    expect(await thread.submit(text("say two"))).toBe("queued");
    expect(await thread.submit(text("say three"))).toBe("queued");
    expect(waiting(thread)).toEqual(["say two", "say three"]);
    expect(thread.goesOn).toBe(true);
    await turns(thread, 3);
    expect(said(thread)).toEqual(["one", "two", "three"]);
    expect([waiting(thread), thread.goesOn, thread.status.value]).toEqual([[], false, "idle"]);
  });

  it("waits also while the agent starts", async () => {
    const thread = create();
    const first = thread.submit(text("say one"));
    expect(await thread.submit(text("say two"))).toBe("queued");
    expect(await first).toBe("sent");
    await turns(thread, 2);
    expect(said(thread)).toEqual(["one", "two"]);
  });

  it("can be changed, moved and removed until it goes out", async () => {
    const thread = create();
    await thread.submit(text("wait 100"));
    for (const letter of ["a", "b", "c", "d"]) await thread.submit([...text(`say ${letter}`), { type: "link", uri: "file:///x", name: "x" }]);
    const [a, b, c, d] = thread.queue.items.value;
    thread.queue.move(c.id, -1);
    thread.queue.move(a.id, -1);
    thread.queue.remove(b.id);
    expect(thread.queue.hold(d.id)).toBe(true);
    thread.queue.release(d.id, "say changed");
    expect(waiting(thread)).toEqual(["say a+link", "say c+link", "say changed+link"]);
    await turns(thread, 4);
    expect(said(thread)).toEqual(["a", "c", "changed"]);
  });

  it("stays while the user changes it, also when the turn ends meanwhile, and holds up those after it", async () => {
    const thread = create();
    await thread.submit(text("wait 30"));
    await thread.submit(text("say old"));
    await thread.submit(text("say last"));
    const [item] = thread.queue.items.value;
    thread.queue.hold(item.id);
    await turns(thread, 1);
    await new Promise((done) => setTimeout(done, 50));
    expect(waiting(thread)).toEqual(["held say old", "say last"]);
    thread.queue.release(item.id, "say new");
    await turns(thread, 3);
    expect(said(thread)).toEqual(["new", "last"]);
  });

  it("goes when all its words are taken away", async () => {
    const thread = create();
    await thread.submit(text("wait 50"));
    await thread.submit(text("say a"));
    const [item] = thread.queue.items.value;
    thread.queue.hold(item.id);
    thread.queue.release(item.id, "  ");
    expect(waiting(thread)).toEqual([]);
  });

  it("is kept but does not go out after a stop, until the user says so", async () => {
    const thread = create();
    await thread.submit(text("wait 5000"));
    await thread.submit(text("say later"));
    thread.cancel();
    await until(thread, "idle");
    await new Promise((done) => setTimeout(done, 50));
    expect([waiting(thread), thread.queue.paused.value, thread.goesOn]).toEqual([["say later"], true, false]);
    thread.resumeQueue();
    await turns(thread, 2);
    expect([said(thread), thread.queue.paused.value]).toEqual([["later"], false]);
  });

  it("goes out before the queue when the user says it after a stop", async () => {
    const thread = create();
    await thread.submit(text("wait 5000"));
    await thread.submit(text("say second"));
    thread.cancel();
    // The agent has not stopped yet.
    expect(await thread.submit(text("say first"))).toBe("queued");
    await turns(thread, 3);
    expect(said(thread)).toEqual(["first", "second"]);
    await thread.submit(text("wait 5000"));
    await thread.submit(text("say fourth"));
    thread.stop();
    expect(waiting(thread)).toEqual(["say fourth"]);
    expect(await thread.submit(text("say third"))).toBe("sent");
    await turns(thread, 6);
    expect(said(thread)).toEqual(["first", "second", "third", "fourth"]);
  });

  it("is kept when the agent crashes, and when it cannot be sent", async () => {
    const thread = create({ PLAIN: "1" });
    await thread.submit(text("wait 30\ncrash"));
    await thread.submit(text("say after"));
    await until(thread, "error");
    expect([waiting(thread), thread.queue.paused.value]).toEqual([["say after"], true]);
    thread.resumeQueue();
    await turns(thread, 2);
    expect(said(thread)).toEqual(["after"]);
    // It takes no pictures, and says so at once if it runs.
    await expect(thread.submit([{ type: "image", mimeType: "image/png", data: "" }])).rejects.toThrow("does not take pictures");
    const other = create({ PLAIN: "1" });
    void other.submit(text("say hi"));
    await other.submit([{ type: "image", mimeType: "image/png", data: "" }]);
    await vi.waitFor(() => expect(of(other, "notice").at(-1)?.text).toContain("does not take pictures"), { timeout: 5000 });
    expect([waiting(other), other.queue.paused.value]).toEqual([["image"], true]);
  });
});

describe("an agent that can be steered", () => {
  it("is told in the turn that runs, and the rest waits", async () => {
    const thread = create({ STEER: "1" });
    await thread.submit(text("wait 80\nsay one"));
    expect(thread.steers.value).toBe(true);
    await thread.submit(text("say three"), { queue: true });
    await thread.submit(text("say two"));
    await vi.waitFor(() => expect(heard(thread)).toContain("+say two"));
    expect(waiting(thread)).toEqual(["say three"]);
    await turns(thread, 2);
    // One answer: it was the same turn.
    expect(said(thread)).toEqual(["onetwo", "three"]);
    expect(heard(thread)).toEqual(["wait 80\nsay one", "+say two", "say three"]);
  });

  it("is told as soon as it has the prompt", async () => {
    const thread = create({ STEER: "1" });
    const first = thread.submit(text("wait 80\nsay one"));
    await thread.submit(text("say two"));
    await first;
    await turns(thread, 1);
    expect([said(thread), waiting(thread)]).toEqual([["onetwo"], []]);
  });

  it("gets it as the next prompt if it did not take it, before what waits", async () => {
    const thread = create({ STEER: "miss" });
    await thread.submit(text("wait 80"));
    await thread.submit(text("say two"), { queue: true });
    await thread.submit(text("say one"));
    await vi.waitFor(() => expect(waiting(thread)).toEqual(["say one", "say two"]));
    await turns(thread, 3);
    expect(heard(thread)).toEqual(["wait 80", "say one", "say two"]);
  });

  it("is told again if it never says whether it took it", async () => {
    const thread = create({ STEER: "silent" });
    await thread.submit(text("wait 30"));
    await thread.submit(text("say hello"));
    expect(waiting(thread)).toEqual(["offered say hello"]);
    // It may be in the turn already, so it cannot be changed.
    expect(thread.queue.hold(thread.queue.items.value[0].id)).toBe(false);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      while (thread.status.value !== "idle") await new Promise((done) => setImmediate(done));
      await new Promise((done) => setImmediate(done));
      vi.advanceTimersByTime(6000);
    } finally {
      vi.useRealTimers();
    }
    await turns(thread, 2);
    expect(said(thread)).toEqual(["hello"]);
  });

  it("is not told any more once the turn is stopped", async () => {
    const thread = create({ STEER: "1" });
    await thread.submit(text("wait 5000"));
    thread.cancel();
    await thread.submit(text("say next"));
    await turns(thread, 2);
    expect(heard(thread)).toEqual(["wait 5000", "say next"]);
  });
});

describe("the answer of a turn", () => {
  it("is what the agent said after the last thing it did", async () => {
    const thread = create();
    await prompt(thread, "say before\ntouched a.txt\nsay the answer");
    expect(thread.transcript.answerOf(of(thread, "user")[0].id)).toBe("the answer");
    await prompt(thread, "say only words\ntouched a.txt");
    expect(thread.transcript.answerOf(of(thread, "user")[1].id)).toBe("only words");
    expect(thread.transcript.answerOf(of(thread, "user")[0].id)).toBe("the answer");
  });
});
