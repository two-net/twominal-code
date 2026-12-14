import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { signal } from "@preact/signals";
import { describe, expect, it, vi } from "vitest";

vi.mock("../platform/ipc", async () => (await import("./testing/platform.node")).ipc);
vi.mock("../editor-core/workspaceEdit", async () => (await import("./testing/platform.node")).workspaceEdit);

import type { ExtensionTool, ExtensionTools } from "./extensionTools";
import { entries, newHost, next, of, prompt, said, until } from "./testing/host.node";
import { committed, eachTestAnew, openLaneTokens, work } from "./testing/platform.node";

eachTestAnew();

const tool = (name: string): ExtensionTool => ({ name, title: `Title of ${name}`, description: `What ${name} does`, schema: { type: "object", properties: { path: { type: "string" } } }, from: "Toys" });

function toys(names = ["count", "fail"]) {
  const used: [string, object][] = [];
  const tools: ExtensionTools & { tools: ReturnType<typeof signal<readonly ExtensionTool[]>> } = {
    tools: signal<readonly ExtensionTool[]>(names.map(tool)) as never,
    preview: async (name) => (name === "fail" ? { confirm: { title: "Fail now?", message: "It will." } } : { message: "Counting" }),
    use: async (name, input) => {
      used.push([name, input]);
      if (name === "fail") throw new Error("It failed.");
      return [{ type: "text", text: "42" }, { type: "image", mimeType: "image/png", data: "AAAA" }];
    },
  };
  return { tools, used };
}

const start = (tools?: ExtensionTools) => newHost({}, "ask", tools).create("scripted", work);

describe("tools of extensions in a thread", () => {
  it("are offered to the agent, and used once the user allowed it", async () => {
    const { tools, used } = toys();
    const thread = start(tools);
    expect(await prompt(thread, "offered twominal-extensions")).toBeUndefined();
    expect(said(thread)).toContain("count (What count does), fail (What fail does)");

    // The agent asks. It is not asked about a second time when the tool is used.
    const request = await prompt(thread, 'use twominal-extensions count {"path":"a"}');
    expect(request?.operation.title).toBe("mcp__twominal-extensions__count");
    expect(used).toEqual([]);
    expect(await next(thread, { type: "once" })).toBeUndefined();
    expect(used).toEqual([["count", { path: "a" }]]);
    expect(said(thread)).toContain("used: 42|[image/png]");
  });

  it("are not used if the user rejects it", async () => {
    const { tools, used } = toys();
    const thread = start(tools);
    await prompt(thread, "use twominal-extensions count {}");
    await next(thread, { type: "reject" });
    expect(used).toEqual([]);
  });

  it("are asked about by this app if the agent does not ask", async () => {
    const { tools, used } = toys();
    const thread = start(tools);
    const request = await prompt(thread, 'sneak-use twominal-extensions fail {"path":"/etc/passwd"}');
    expect(request?.operation).toMatchObject({ kind: "other", title: "Title of fail (Toys)", input: { path: "/etc/passwd" }, targets: [{ path: "/etc/passwd", outside: true }] });
    expect(request?.content).toEqual([{ type: "content", part: { type: "text", text: "Fail now?\n\nIt will." } }]);
    expect(used).toEqual([]);
    await next(thread, { type: "once" });
    expect(said(thread)).toContain("failed: It failed.");

    // Allowed once is not allowed again.
    await prompt(thread, "sneak-use twominal-extensions count {}");
    expect(thread.status.value).toBe("permission");
    await next(thread, { type: "reject" });
    expect(said(thread)).toContain("failed: The user rejected this.");
    expect(used).toHaveLength(1);
    expect(of(thread, "permission").map(({ decision }) => decision)).toEqual(["allowed", "rejected"]);
  });

  it("that the agent asked for with other input are asked about again", async () => {
    const { tools, used } = toys();
    const thread = start(tools);
    await prompt(thread, 'use twominal-extensions count {"path":"a"}\nsneak-use twominal-extensions count {"path":"b"}');
    await next(thread, { type: "once" });
    expect(thread.status.value).toBe("permission");
    expect(thread.pending.value[0].operation.input).toEqual({ path: "b" });
    expect(used).toHaveLength(1);
    await next(thread, { type: "once" });
    expect(used).toHaveLength(2);
  });

  it("change files as the agent does: each change is found once, also in a repository (ARC-4)", async () => {
    const { tools } = toys();
    const at = (name: string) => join(work, name);
    for (const name of ["a", "b"]) {
      writeFileSync(at(name), "one\n");
      committed.set(at(name), "one\n");
    }
    tools.use = async (_name, _input, _signal, edits) => {
      // As it tells of the first and not of the second.
      await edits([at("a"), at("made"), work], async () => {
        writeFileSync(at("a"), "two\n");
        writeFileSync(at("made"), "new\n");
      });
      writeFileSync(at("b"), "two\n");
      return [];
    };
    const thread = start(tools);
    await prompt(thread, "sneak-use twominal-extensions count {}");
    await next(thread, { type: "once" });
    await thread.review.look(at("a"));
    const [turn] = thread.transcript.changes.turns.value.values();
    expect(turn!.files.map(({ path, steps }) => [path, steps])).toEqual([
      [at("a"), [{ before: "one\n", after: "two\n" }]],
      [at("made"), [{ before: null, after: "new\n" }]],
      [at("b"), [{ before: "one\n", after: "two\n" }]],
    ]);
  });

  it("have what they changed recorded when they fail, too", async () => {
    const { tools } = toys();
    tools.use = (_name, _input, _signal, edits) =>
      edits([join(work, "a")], async () => {
        writeFileSync(join(work, "a"), "half\n");
        throw new Error("It failed.");
      });
    const thread = start(tools);
    await prompt(thread, "sneak-use twominal-extensions count {}");
    await next(thread, { type: "once" });
    expect(said(thread)).toContain("failed: It failed.");
    expect(thread.transcript.changes.files.value.map(({ path, base, last }) => [path, base, last])).toEqual([[join(work, "a"), null, "half\n"]]);
  });

  it("stop with the turn", async () => {
    const { tools } = toys();
    let stopped = false;
    tools.use = (_name, _input, signal) => new Promise((_, reject) => signal.addEventListener("abort", () => ((stopped = true), reject(new Error("Stopped")))));
    const thread = start(tools);
    thread.setMode("bypass");
    void thread.prompt([{ type: "text", text: "sneak-use twominal-extensions count {}" }]);
    await vi.waitFor(() => expect(entries(thread).some((entry) => entry.type === "permission")).toBe(true), { timeout: 10_000 });
    thread.cancel();
    await until(thread, "idle");
    expect(stopped).toBe(true);
  });

  it("come and go while the agent runs, and need no server if there are none", async () => {
    const { tools } = toys(["count"]);
    const thread = start(tools);
    await thread.start();
    expect(openLaneTokens()).toBe(2);
    tools.tools.value = [tool("other")];
    await prompt(thread, "offered twominal-extensions");
    expect(said(thread)).toContain("offered: other (What other does)");
    thread.stop();
    expect(openLaneTokens()).toBe(0);

    const without = start(toys([]).tools);
    await without.start();
    expect(openLaneTokens()).toBe(1);
  });
});
