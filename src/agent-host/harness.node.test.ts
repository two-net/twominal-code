import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../platform/ipc", async () => (await import("./testing/platform.node")).ipc);
vi.mock("../editor-core/workspaceEdit", async () => (await import("./testing/platform.node")).workspaceEdit);

import type { AgentHost } from "./agentHost";
import type { AgentSession } from "./session";
import { newHost, next, prompt, until } from "./testing/host.node";
import { eachTestAnew, work } from "./testing/platform.node";

eachTestAnew();

const names = (host: AgentHost) => host.harness.lanes.value.map((lane) => `${lane.name}${lane === host.harness.active.value ? "*" : ""}`);
/** A host with this many lanes. */
function withLanes(count: number, env?: Record<string, string>): { host: AgentHost; threads: AgentSession[] } {
  const host = newHost(env);
  const threads = Array.from({ length: count }, () => host.create("scripted", work));
  for (const thread of threads) host.harness.add(thread);
  return { host, threads };
}

describe("lanes", () => {
  it("are threads with names of their own, and the last one added is active (HAR-2, HAR-3)", () => {
    const { host, threads } = withLanes(3);
    expect(names(host)).toEqual(["Scripted-1", "Scripted-2", "Scripted-3*"]);
    expect(host.harness.lanes.value.map((lane) => lane.thread)).toEqual(threads);
    // Nothing is added twice.
    host.harness.add(threads[0]);
    expect(names(host)).toEqual(["Scripted-1*", "Scripted-2", "Scripted-3"]);
    expect([host.harness.find(" scripted-2 ")?.thread, host.harness.find("Scripted")]).toEqual([threads[1], undefined]);
  });

  it("leave without their thread, and keep their names", async () => {
    const { host, threads } = withLanes(3);
    host.harness.activate(threads[1]);
    host.harness.remove(threads[1]);
    expect(names(host)).toEqual(["Scripted-1", "Scripted-3*"]);
    expect(host.threads.value).toContain(threads[1]);
    // Nobody else is called Scripted-2 now: others may have spoken of it.
    host.harness.add(host.create("scripted", work));
    host.harness.add(threads[1]);
    expect(names(host)).toEqual(["Scripted-1", "Scripted-3", "Scripted-4", "Scripted-2*"]);
    // A thread that is deleted is no lane.
    await host.delete(threads[1]);
    expect(names(host)).toEqual(["Scripted-1*", "Scripted-3", "Scripted-4"]);
  });

  it("change places", () => {
    const { host, threads } = withLanes(3);
    host.harness.move(threads[2], -1);
    host.harness.move(threads[0], -1);
    expect(names(host)).toEqual(["Scripted-1", "Scripted-3*", "Scripted-2"]);
  });

  it("come back under the names that they had, unless a name is taken", () => {
    const host = newHost();
    const [one, two, three, four] = Array.from({ length: 4 }, () => host.create("scripted", work));
    host.harness.add(one, "Scripted-4");
    host.harness.add(two, "Scripted-4");
    host.harness.add(three, "not a name");
    host.harness.add(four, "Other-2");
    expect(names(host)).toEqual(["Scripted-4", "Scripted-5", "Scripted-6", "Other-2*"]);
    expect(host.harness.kept()).toEqual([one, two, three, four].map((thread, i) => ({ thread: thread.id, name: ["Scripted-4", "Scripted-5", "Scripted-6", "Other-2"][i] })));
  });
});

describe("what a lane tells of itself (HAR-4, HAR-12)", () => {
  it("is how long the turn took and how many tools it used", async () => {
    const { threads } = withLanes(1);
    const [thread] = threads;
    expect(thread.transcript.figures.value).toBeUndefined();
    await prompt(thread, "touched a\nwait 30\ntouched b");
    const { start, end, calls } = thread.transcript.figures.value!;
    expect(calls).toBe(2);
    expect(end! - start).toBeGreaterThanOrEqual(25);
    // A turn counts from its beginning.
    const second = prompt(thread, "wait 300");
    await vi.waitFor(() => expect(thread.transcript.figures.value).toMatchObject({ calls: 0 }));
    expect(thread.transcript.figures.value!.end).toBeUndefined();
    await second;
  });

  it("is that it waits for another one, unless it works or asks", async () => {
    const { threads } = withLanes(1);
    const [thread] = threads;
    await prompt(thread, "say hello");
    thread.waitsFor.value = ["Scripted-2"];
    expect(thread.status.value).toBe("waiting");
    await prompt(thread, "write a.txt a");
    expect(thread.status.value).toBe("permission");
    thread.pending.value[0].answer({ type: "reject" });
    await until(thread, "waiting");
    thread.waitsFor.value = [];
    expect(thread.status.value).toBe("idle");
  });
});

describe("lanes in the same files (HAR-11)", () => {
  it("are known, unless they have a worktree of their own", () => {
    const { host, threads } = withLanes(2);
    expect(host.harness.sharing.value.map((lane) => lane.name)).toEqual(["Scripted-1", "Scripted-2"]);
    // One alone is in nobody's way.
    threads[0].worktree.value = { path: "/trees/one", repository: work, branch: "one", base: "0" } as never;
    expect(host.harness.sharing.value).toEqual([]);
  });

  it("know who changed a file last", async () => {
    const { host, threads } = withLanes(3);
    const [one, two, three] = threads;
    const file = join(work, "a.txt");
    writeFileSync(file, "0\n");
    expect(host.harness.changedBy(one, [file])).toBeUndefined();
    const write = async (thread: AgentSession, text: string) => {
      await prompt(thread, `write a.txt ${text}\nwait 60`);
      await next(thread, { type: "once" });
    };
    await write(one, "1");
    // Its own changes are no conflict.
    expect(host.harness.changedBy(one, [file])).toBeUndefined();
    expect(host.harness.changedBy(two, [file])).toEqual({ lane: "Scripted-1", time: one.transcript.figures.value!.end });
    await write(two, "2");
    expect(host.harness.changedBy(three, [join(work, "b.txt"), file])).toMatchObject({ lane: "Scripted-2" });
    expect(host.harness.changedBy(three, [join(work, "b.txt")])).toBeUndefined();
    // While the turn runs there is no time yet.
    await prompt(one, "write a.txt 3\nwait 400");
    one.pending.value[0].answer({ type: "once" });
    await vi.waitFor(() => expect(host.harness.changedBy(three, [file])).toEqual({ lane: "Scripted-1" }));
    await until(one, "idle");
    // A change that was taken back is none, so the one before it counts.
    const [, last] = [...one.transcript.changes.turns.value.keys()];
    await one.review.undoTurn(last);
    expect(host.harness.changedBy(three, [file])).toMatchObject({ lane: "Scripted-2" });
    // A lane that is closed is in nobody's way either.
    host.harness.remove(two);
    host.harness.remove(one);
    expect(host.harness.changedBy(three, [file])).toBeUndefined();
  });
});
