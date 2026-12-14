import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../platform/ipc", async () => (await import("./testing/platform.node")).ipc);
vi.mock("../editor-core/workspaceEdit", async () => (await import("./testing/platform.node")).workspaceEdit);

import type { ModelTool } from "./modelText";
import { SIDE_RECORD } from "./sideRecord";
import { newHost } from "./testing/host.node";
import { eachTestAnew, outside, play, stored, work } from "./testing/platform.node";

eachTestAnew();

type Line = { time: string; agent: string; for: string; action: string; target: string[]; outcome: string };
const lines = () => (stored.get(SIDE_RECORD)?.log ?? "").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Line);
const short = () => lines().map(({ action, target, outcome }) => `${action} ${target.map((one) => one.replace(join(work, "/"), "").replace(join(outside, "/"), "OUT/")).join(" ")}: ${outcome}`);

function assist(host = newHost()) {
  const path = join(work, "a.txt");
  writeFileSync(path, "secret words\n");
  return { host, session: host.assist("scripted", work), part: { path, uri: `file://${path}`, name: "a.txt", language: "plaintext", text: "secret words\n", start: 1, end: 1 } };
}
const model = (host: ReturnType<typeof newHost>, text: string, tools: ModelTool[] = [], onPiece: () => void = () => undefined) =>
  host.models.ask({ id: "scripted", name: "Scripted" }, work, "some.extension", { messages: [{ from: "user", parts: [{ type: "text", text }] }], tools }, onPiece, new AbortController().signal);

describe("what agents do where there is no thread (SEC-6)", () => {
  it("is recorded for inline assist, without what was said", async () => {
    const { host, session, part } = assist();
    await session.ask(part, ["say a secret", "read a.txt", "read none.txt", `read ${join(outside, "b.txt")}`, "write a.txt more secret", "sneak-write b.txt x", "run touch c.txt", "sneak-run touch d.txt", "delete a.txt", "changed e.txt x", "told make it"].join("\n"));
    await session.ask(part, "changed f.txt x");
    await host.flush();
    expect(short()).toEqual([
      "read a.txt: done",
      "read none.txt: failed",
      "read OUT/b.txt: refused",
      "edit a.txt: refused",
      "edit b.txt: refused",
      "execute touch c.txt: refused",
      "execute touch d.txt: refused",
      "delete a.txt: refused",
      "edit e.txt: done without asking",
      "execute make it: done without asking",
      "edit f.txt: done without asking",
    ]);
    expect(lines()[0]).toEqual({ time: expect.stringMatching(/^\d{4}-.*Z$/), agent: "Scripted", for: "inline assist", action: "read", target: [join(work, "a.txt")], outcome: "done" });
    expect(stored.get(SIDE_RECORD)!.log).not.toContain("secret");
    // It is no thread, and none after the next start either.
    const next = newHost();
    await next.start();
    expect(next.threads.value).toEqual([]);
  });

  it("is recorded for extensions that ask agents as language models, with the extension", async () => {
    writeFileSync(join(work, "a.txt"), "inside");
    const host = newHost();
    await model(host, `say a secret\nread a.txt\nread ${join(outside, "b.txt")}\nwrite new.txt no\nsneak-run touch new.txt\nedit new.txt no\nchanged other.txt x`);
    await model(host, 'use twominal-request count {"of":"a"}', [{ name: "count", description: "Counts" }]);
    await host.stop();
    expect(short()).toEqual(["read a.txt: done", "read OUT/b.txt: refused", "edit new.txt: refused", "execute touch new.txt: refused", "edit new.txt: refused", "edit other.txt: done without asking", "other count: allowed"]);
    expect(new Set(lines().map((line) => line.for))).toEqual(new Set(["some.extension"]));
    expect(existsSync(join(work, "new.txt"))).toBe(false);
    expect(stored.get(SIDE_RECORD)!.log).not.toContain("secret");
  });

  it("is not lost while nothing can be written, and the user is told", async () => {
    const { host, session, part } = assist();
    play.full = true;
    await session.ask(part, "read a.txt");
    await session.ask(part, "read none.txt");
    await host.services.sideRecord.flush();
    expect(play.warned).toEqual([expect.stringContaining("could not be recorded: the disk is full")]);
    expect(lines()).toEqual([]);
    play.full = false;
    await host.flush();
    expect(short()).toEqual(["read a.txt: done", "read none.txt: failed"]);
  });
});
