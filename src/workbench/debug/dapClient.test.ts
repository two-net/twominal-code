import { describe, expect, it } from "vitest";
import { DapClient, DapError, type DapTransport } from "./dapClient";

/** An adapter in memory: answers what `handle` returns. */
function fakeAdapter(handle: (request: { seq: number; command: string; arguments?: unknown }, send: (m: object) => void) => void) {
  let toClient: (m: string) => void = () => {};
  let closeClient: (code: number | null) => void = () => {};
  const sent: { [key: string]: unknown }[] = [];
  const send = (m: object) => queueMicrotask(() => toClient(JSON.stringify(m)));
  const transport: DapTransport = {
    send: (text) => {
      const message = JSON.parse(text);
      sent.push(message);
      if (message.type === "request") handle(message, send);
    },
    onMessage: (l) => (toClient = l),
    onClose: (l) => (closeClient = l),
    close: () => closeClient(0),
  };
  return { transport, sent, send, end: (code: number | null) => closeClient(code) };
}

describe("DAP client", () => {
  it("pairs responses with requests, in any order", async () => {
    const adapter = fakeAdapter((r, send) => {
      const delay = r.command === "threads" ? 5 : 0;
      setTimeout(() => send({ seq: 100, type: "response", request_seq: r.seq, command: r.command, success: true, body: { command: r.command } }), delay);
    });
    const client = new DapClient(adapter.transport);
    const [threads, stack] = await Promise.all([client.request("threads"), client.request("stackTrace", { threadId: 1 })]);
    expect(threads).toEqual({ command: "threads" });
    expect(stack).toEqual({ command: "stackTrace" });
    expect(adapter.sent.map((m) => [m.seq, m.command, m.arguments])).toEqual([
      [1, "threads", undefined],
      [2, "stackTrace", { threadId: 1 }],
    ]);
  });

  it("reports failures with the adapter's message", async () => {
    const adapter = fakeAdapter((r, send) =>
      send({ seq: 1, type: "response", request_seq: r.seq, command: r.command, success: false, message: "x", body: { error: { id: 1, format: "Cannot find program '{path}'", variables: { path: "/a.out" }, showUser: true } } }),
    );
    const client = new DapClient(adapter.transport);
    const error = await client.request("launch").catch((e: DapError) => e);
    expect(error).toBeInstanceOf(DapError);
    expect((error as DapError).message).toBe("Cannot find program '/a.out'");
    expect((error as DapError).showUser).toBe(true);
  });

  it("delivers events and answers the adapter's requests", async () => {
    const adapter = fakeAdapter(() => {});
    const client = new DapClient(adapter.transport);
    const events: [string, unknown][] = [];
    client.onEvent((event, body) => events.push([event, body]));
    client.reverseRequests = async (command, args) => {
      if (command === "runInTerminal") return { processId: 42, args };
      throw new Error("no");
    };
    adapter.send({ seq: 7, type: "event", event: "stopped", body: { reason: "breakpoint", threadId: 1 } });
    adapter.send({ seq: 8, type: "request", command: "runInTerminal", arguments: { args: ["a.out"] } });
    adapter.send({ seq: 9, type: "request", command: "unknown" });
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual([["stopped", { reason: "breakpoint", threadId: 1 }]]);
    const responses = adapter.sent.filter((m) => m.type === "response");
    expect(responses).toEqual([
      { seq: 1, type: "response", request_seq: 8, command: "runInTerminal", success: true, body: { processId: 42, args: { args: ["a.out"] } } },
      { seq: 2, type: "response", request_seq: 9, command: "unknown", success: false, message: "no" },
    ]);
  });

  it("fails what is pending when the adapter ends", async () => {
    const adapter = fakeAdapter(() => {});
    const client = new DapClient(adapter.transport);
    let code: number | null | undefined;
    client.onClose((c) => (code = c));
    const pending = client.request("launch");
    adapter.end(3);
    await expect(pending).rejects.toThrow("The debug adapter has ended.");
    expect(code).toBe(3);
    await expect(client.request("threads")).rejects.toThrow("has ended");
  });
});
