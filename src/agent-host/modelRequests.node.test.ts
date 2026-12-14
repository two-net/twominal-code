import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("../platform/ipc", async () => (await import("./testing/platform.node")).ipc);
vi.mock("../editor-core/workspaceEdit", async () => (await import("./testing/platform.node")).workspaceEdit);

import { asksFirst } from "./catalog";
import { RequestStopped } from "./modelRequests";
import type { ModelMessage, ModelPiece, ModelTool } from "./modelText";
import { newHost } from "./testing/host.node";
import { eachTestAnew, openLaneTokens, outside, processes, work } from "./testing/platform.node";

eachTestAnew();

const scripted = { id: "scripted", name: "Scripted" };
const user = (text: string): ModelMessage => ({ from: "user", parts: [{ type: "text", text }] });
const COUNT: ModelTool = { name: "count", description: "Counts", schema: { type: "object", properties: { of: { type: "string" } } } };

async function ask(host: ReturnType<typeof newHost>, messages: ModelMessage[], tools: ModelTool[] = [], signal = new AbortController().signal): Promise<ModelPiece[]> {
  const pieces: ModelPiece[] = [];
  await host.models.ask(scripted, work, "some.extension", { messages, tools }, (piece) => pieces.push(piece), signal);
  return pieces;
}
const textOf = (pieces: readonly ModelPiece[]) => pieces.map((piece) => (piece.type === "text" ? piece.text : `[${piece.type}]`)).join("");

describe("an agent as a language model", () => {
  it("answers, piece by piece, and stays for the next request", async () => {
    const host = newHost();
    const pieces = await ask(host, [user("think hm\nsay one two")]);
    expect(pieces).toEqual([{ type: "text", text: "one " }, { type: "text", text: "two" }]);
    expect(textOf(await ask(host, [user("say again")]))).toBe("again");
    expect(processes.size).toBe(1);
    // It is no thread.
    expect(host.threads.value).toEqual([]);
    host.models.stop();
    await vi.waitFor(() => expect(processes.size).toBe(0));
  });

  it("may read in the workspace, and nothing else", async () => {
    writeFileSync(join(work, "a.txt"), "inside");
    writeFileSync(join(outside, "b.txt"), "secret");
    const host = newHost();
    const text = textOf(await ask(host, [user(`read a.txt\nread ${join(outside, "b.txt")}\nwrite new.txt no\nsneak-write new.txt no\nrun touch new.txt\nsneak-run touch new.txt\nedit new.txt no`)]));
    expect(text).toContain("read: inside");
    expect(text).not.toContain("secret");
    expect(text.match(/refused/g)).toHaveLength(3);
    expect(existsSync(join(work, "new.txt"))).toBe(false);
    host.models.stop();
  });

  it("uses the tools of the extension, which answers with its next request", async () => {
    const host = newHost();
    const first = [user('say Let me see.\nuse twominal-request count {"of":"a"}\nsay So that is it.')];
    const pieces = await ask(host, first, [COUNT]);
    expect(textOf(pieces)).toBe("Let me see.[call]");
    const call = pieces.at(-1) as ModelPiece & { type: "call" };
    expect(call).toMatchObject({ name: "count", input: { of: "a" } });
    expect(openLaneTokens()).toBe(1);

    const then: ModelMessage[] = [...first, { from: "model", parts: [call] }, { from: "user", parts: [{ type: "result", id: call.id, parts: [{ type: "text", text: "42" }] }] }, user("Be short.")];
    const answer = textOf(await ask(host, then, [COUNT]));
    expect(answer).toContain("used: 42|\n\nThe program adds:\n|Be short.");
    expect(answer).toContain("So that is it.");
    // It went on with the same conversation, which is over now.
    expect(openLaneTokens()).toBe(0);
    host.models.stop();
  });

  it("is told all of it again if the conversation is gone", async () => {
    const host = newHost();
    const messages: ModelMessage[] = [user("Count"), { from: "model", parts: [{ type: "call", id: "gone", name: "count", input: {} }] }, { from: "user", parts: [{ type: "result", id: "gone", parts: [{ type: "text", text: "\nsay found 42\n" }] }] }];
    expect(textOf(await ask(host, messages, [COUNT]))).toBe("found 42");
    host.models.stop();
  });

  it("can be stopped, also while it starts", async () => {
    const host = newHost();
    const early = new AbortController();
    const asked = ask(host, [user("say never")], [], early.signal);
    early.abort();
    await expect(asked).rejects.toBeInstanceOf(RequestStopped);

    const late = new AbortController();
    const pieces: ModelPiece[] = [];
    const running = host.models.ask(scripted, work, "some.extension", { messages: [user("say begun\nwait 5000\nsay never")], tools: [] }, (piece) => (pieces.push(piece), late.abort()), late.signal);
    await expect(running).rejects.toBeInstanceOf(RequestStopped);
    expect(textOf(pieces)).toBe("begun");
    expect(textOf(await ask(host, [user("say still here")]))).toBe("still here");
    host.models.stop();
  });

  it("says why it cannot answer, and starts anew the next time", async () => {
    const host = newHost();
    await expect(ask(host, [user("say a\ncrash")])).rejects.toThrow(/Scripted ended unexpectedly \(exit code 7\)/);
    expect(textOf(await ask(host, [user("say back")]))).toBe("back");
    host.models.stop();
    const signedOut = newHost({ SIGNED_OUT: "1" });
    await expect(ask(signedOut, [user("say a")])).rejects.toThrow("Scripted is not signed in.");
    await vi.waitFor(() => expect(processes.size).toBe(0));
  });

  it("is not used if it cannot be made to ask", async () => {
    const host = newHost({}, null);
    expect(asksFirst(host.catalog.entry("scripted")!)).toBe(false);
    expect(asksFirst(newHost().catalog.entry("scripted")!)).toBe(true);
    await expect(ask(host, [user("say a")])).rejects.toThrow("cannot be made to ask");
  });

  it("is put back when it leaves the mode in which it asks", async () => {
    const host = newHost();
    expect(textOf(await ask(host, [user("mode auto\nwait 100\nsay on")]))).toBe("on");
    host.models.stop();
  });
});
