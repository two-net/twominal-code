import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../platform/ipc", async () => (await import("./testing/platform.node")).ipc);
vi.mock("../editor-core/workspaceEdit", async () => (await import("./testing/platform.node")).workspaceEdit);

import { handoffText } from "./handoffs";
import type { AgentSession } from "./session";
import { newHost, of, prompt, said, until } from "./testing/host.node";
import { committed, eachTestAnew, handoffs, play, work } from "./testing/platform.node";

eachTestAnew();

function withLanes(count: number, each: string) {
  const host = newHost({ EACH: each });
  const threads = Array.from({ length: count }, () => host.create("scripted", work));
  for (const thread of threads) {
    thread.setMode("bypass");
    host.harness.add(thread);
  }
  return { host, threads };
}
const file = (name: string, text: string, before?: string) => {
  writeFileSync(join(work, name), text);
  if (before !== undefined) committed.set(name, before);
};
const last = (thread: AgentSession) => of(thread, "user").at(-1)!;

describe("a review by another lane (HAR-9)", () => {
  it("is of what the lane changed and did not commit, and comes back to it", async () => {
    const { host, threads } = withLanes(2, "heard\\ncontext");
    const [one, two] = threads;
    file("a.txt", "one\ntwo\n", "one\ntwo\n");
    file("gone.txt", "bye\n", "bye\n");
    file("mine.txt", "the user's\n", "before\n");
    await prompt(one, "write a.txt one\\n2\\n\nwrite new.txt hi\ndelete gone.txt");
    host.review(one, two, await host.openChanges(one));
    expect(one.status.value).toBe("waiting");
    await until(one, "idle");

    const asked = last(two);
    expect(asked.from).toMatchObject({ lane: "Scripted-1", review: true, mode: "ask" });
    expect(asked.parts).toMatchObject([{ type: "text", text: "Review the uncommitted changes of Scripted-1, in 3 files." }, { type: "resource", uri: "attachment:///changes.diff" }]);
    const heard = said(two);
    expect(heard).toContain("The user wants you to review what Scripted-1, another agent on this project, has changed");
    expect(heard).toContain("--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n one\n-two\n+2\n");
    expect(heard).toContain("--- a/gone.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-bye\n");
    expect(heard).toContain("--- /dev/null\n+++ b/new.txt\n");
    // What others changed is not its work.
    expect(heard).not.toContain("mine.txt");

    const found = last(one);
    expect(found.from).toMatchObject({ lane: "Scripted-2", kind: "answer", review: true, mode: "ask" });
    expect(found.parts).toEqual([{ type: "text", text: heard.trim() }]);
    expect(said(one)).toContain("The user asked Scripted-2, another agent, to review your uncommitted changes. These are its findings.");
    expect(said(one)).toContain("Change nothing until the user says so.");
  });

  it("goes to an agent that does not run, and to one that does not take texts that go along", async () => {
    const host = newHost({ EACH: "heard", PLAIN: "1" });
    const [one, two] = [host.create("scripted", work), host.create("scripted", work)];
    for (const thread of [one, two]) host.harness.add(thread);
    one.setMode("bypass");
    file("a.txt", "one\n", "one\n");
    await prompt(one, "write a.txt 1\\n");
    one.stop();
    host.review(one, two, await host.openChanges(one));
    // It starts again with what was found.
    expect(one.status.value).toBe("waiting");
    await until(one, "idle");
    expect(said(two)).toContain("-one\n+1\n");
    expect(last(one).from?.kind).toBe("answer");
  });

  it("names what is too large or is not text", async () => {
    const { host, threads } = withLanes(2, "say done");
    const [one, two] = threads;
    file("big.txt", "", "");
    file("odd.bin", "a", "\0");
    await prompt(one, "changed big.txt x\nchanged odd.bin y\nwrite a.txt fine");
    file("big.txt", "long\n".repeat(20_000));
    host.review(one, two, await host.openChanges(one));
    await until(one, "idle");
    const [text, diff] = last(two).parts;
    expect(text).toEqual({ type: "text", text: "Review the uncommitted changes of Scripted-1, in 1 file.\nThese changed too, but are too large or are not text, so they are not in the diff: big.txt, odd.bin" });
    expect(diff).toMatchObject({ text: expect.stringContaining("+++ b/a.txt") });
  });

  it("is refused in words when there is nothing to review, no repository, or only one lane", async () => {
    const { host, threads } = withLanes(2, "say done");
    const [one, two] = threads;
    file("mine.txt", "the user's\n", "before\n");
    await expect(host.openChanges(one)).rejects.toThrow("Scripted-1 has no uncommitted changes to review.");
    await prompt(one, "write a.txt x");
    const changes = await host.openChanges(one);
    expect(() => host.review(one, one, changes)).toThrow("A review needs two lanes.");
    host.harness.remove(two);
    expect(() => host.review(one, two, changes)).toThrow("A review needs two lanes.");
    rmSync(join(work, "a.txt"));
    await expect(host.openChanges(one)).rejects.toThrow("Scripted-1 has no uncommitted changes to review.");
    play.useGit = false;
    await expect(host.openChanges(one)).rejects.toThrow("A review needs a Git repository");
    expect(one.status.value).toBe("idle");
  });

  it("is not for a lane that waits for this one", async () => {
    const { host, threads } = withLanes(2, "say done");
    const [one, two] = threads;
    await prompt(one, "write a.txt x");
    await two.prompt([{ type: "text", text: "tell Scripted-1 wait 300" }]);
    await until(two, "waiting");
    const changes = await host.openChanges(one);
    expect(() => host.review(one, two, changes)).toThrow("Scripted-2 waits for Scripted-1, so it cannot review anything now.");
    await until(two, "idle");
  });
});

describe("a handoff (HAR-10)", () => {
  it("is what the agent writes when asked, kept in a file that the user can change", async () => {
    const { host, threads } = withLanes(1, "say Goal: a loop that ends");
    const [one] = threads;
    await prompt(one, "say hello");
    one.setTitle("Fix the “endless” loop");
    const handoff = (await host.handoffs.save(one))!;
    expect(handoff).toMatchObject({ title: "Fix the “endless” loop", by: "Scripted-1 (Scripted)", text: "Goal: a loop that ends" });
    expect(handoff.id).toMatch(/^fix-the-endless-loop-\d{14}$/);
    expect(last(one)).toMatchObject({ from: { kind: "handoff", mode: "ask" }, parts: [{ text: expect.stringContaining("Write a handoff") }] });
    const [[id, text]] = handoffs;
    expect(text).toMatch(/^---\ntitle: "Fix the “endless” loop"\nby: "Scripted-1 \(Scripted\)"\ncreated: "[^"]+Z"\nfolder: "[^"]+"\nbranch: "main"\ncommit: "0123456789"\n---\n\nGoal: a loop that ends\n$/);
    expect(handoffText(handoff)).toMatch(/^This is a handoff from another session.* by Scripted-1 \(Scripted\) on \w+ \d+, \d{4} at .*\. Things may have changed since then, so check what you rely on\.\n\nGoal: a loop that ends\n$/);

    // Another at the same moment has a name of its own.
    const again = (await host.handoffs.save(one))!;
    expect(again.id).not.toBe(id);
    // What the user makes of it counts.
    handoffs.set(id, "Only this.");
    handoffs.set(again.id, text.replace(/^title: .*$/m, "title: oops").replace("a loop that ends", "changed"));
    const list = await host.handoffs.list();
    expect(list.map(({ title, by, text: words }) => [title, by, words])).toEqual([
      [again.id, "Scripted-1 (Scripted)", "Goal: changed"],
      [id, "", "Only this."],
    ]);
    expect(handoffText(list[1])).toMatch(/It was written\. Things/);
    await host.handoffs.delete(list[0]);
    expect((await host.handoffs.list()).map((one) => one.id)).toEqual([id]);
  });

  it("waits for the turn that runs, and is not made if the user takes it back", async () => {
    const { host, threads } = withLanes(1, "say fine");
    const [one] = threads;
    await one.prompt([{ type: "text", text: "wait 200" }]);
    const first = host.handoffs.save(one);
    const second = host.handoffs.save(one);
    await vi.waitFor(() => expect(one.queue.items.value.map((item) => item.from?.kind)).toEqual(["handoff", "handoff"]));
    one.queue.remove(one.queue.items.value[1].id);
    expect(await second).toBeUndefined();
    expect((await first)?.text).toBe("fine");
    expect(handoffs.size).toBe(1);
  });

  it("is not made if the turn is stopped or goes wrong", async () => {
    const slow = withLanes(1, "wait 5000");
    const stopped = slow.host.handoffs.save(slow.threads[0]);
    await until(slow.threads[0], "busy");
    slow.threads[0].cancel();
    expect(await stopped).toBeUndefined();
    const silent = withLanes(1, "think hm");
    await expect(silent.host.handoffs.save(silent.threads[0])).rejects.toThrow("Scripted-1 wrote nothing.");
    const broken = withLanes(1, "crash");
    await expect(broken.host.handoffs.save(broken.threads[0])).rejects.toThrow("ended unexpectedly");
    expect(handoffs.size).toBe(0);
  });
});
