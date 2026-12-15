import { describe, expect, it } from "vitest";
import { BreakpointModel } from "./breakpoints";
import type { DapTransport } from "./dapClient";
import { DebugSession, type SessionHost, type ThreadModel } from "./debugSession";
import type { OutputEventBody, StoppedEventBody } from "./protocol";

type Request = { seq: number; command: string; arguments?: Record<string, unknown> };

/** An adapter in memory, like debugpy: `launch` answers only after configurationDone. */
function fakeAdapter() {
  const requests: Request[] = [];
  let toClient: (m: string) => void = () => {};
  let closeClient: (code: number | null) => void = () => {};
  let seq = 1;
  let launchSeq = 0;
  const send = (m: object) => queueMicrotask(() => toClient(JSON.stringify({ seq: seq++, ...m })));
  const respond = (r: Request, body?: unknown, success = true, message?: string) => send({ type: "response", request_seq: r.seq, command: r.command, success, body, message });
  const event = (name: string, body?: unknown) => send({ type: "event", event: name, body });
  let line = 5;
  const handle = (r: Request) => {
    switch (r.command) {
      case "initialize":
        return respond(r, { supportsConfigurationDoneRequest: true, supportsConditionalBreakpoints: true, supportsFunctionBreakpoints: false, exceptionBreakpointFilters: [{ filter: "uncaught", label: "Uncaught Exceptions", default: true }] });
      case "launch":
        launchSeq = r.seq;
        return event("initialized");
      case "setBreakpoints": {
        const bps = (r.arguments!.breakpoints as { line: number }[]).map((b, i) => ({ id: i + 1, verified: b.line !== 99, line: b.line, message: b.line === 99 ? "No code" : undefined }));
        return respond(r, { breakpoints: bps });
      }
      case "setExceptionBreakpoints":
        return respond(r);
      case "configurationDone":
        respond(r);
        send({ type: "response", request_seq: launchSeq, command: "launch", success: true });
        event("output", { category: "stdout", output: "hello\n" });
        return event("stopped", { reason: "breakpoint", threadId: 1, allThreadsStopped: true });
      case "threads":
        return respond(r, { threads: [{ id: 1, name: "MainThread" }, { id: 2, name: "worker" }] });
      case "stackTrace":
        return respond(r, { stackFrames: [{ id: 10, name: "main", line, column: 1, source: { path: "/w/app.py" } }, { id: 11, name: "<module>", line: 20, column: 1, source: { path: "/w/app.py" } }], totalFrames: 2 });
      case "scopes":
        return respond(r, { scopes: [{ name: "Locals", variablesReference: 100, expensive: false }] });
      case "variables":
        return respond(r, { variables: r.arguments!.variablesReference === 100 ? [{ name: "x", value: "41", type: "int", variablesReference: 0 }, { name: "items", value: "[1, 2]", variablesReference: 101 }] : [{ name: "0", value: "1", variablesReference: 0 }] });
      case "evaluate":
        return r.arguments!.expression === "x + 1" ? respond(r, { result: "42", variablesReference: 0 }) : respond(r, undefined, false, "name 'y' is not defined");
      case "next":
        respond(r);
        line = 6;
        return event("stopped", { reason: "step", threadId: 1, allThreadsStopped: true });
      case "disconnect":
        respond(r);
        return queueMicrotask(() => closeClient(0));
    }
  };
  const transport: DapTransport = {
    send: (text) => {
      const m = JSON.parse(text);
      if (m.type === "request") {
        requests.push(m);
        handle(m);
      }
    },
    onMessage: (l) => (toClient = l),
    onClose: (l) => (closeClient = l),
    close: () => closeClient(null),
  };
  return { transport, requests };
}

function host(breakpoints: BreakpointModel) {
  const events: string[] = [];
  const stops: { thread?: ThreadModel; details: StoppedEventBody }[] = [];
  const output: OutputEventBody[] = [];
  const h: SessionHost = {
    breakpoints,
    output: (_s, body) => output.push(body),
    runInTerminal: async () => ({ processId: 1 }),
    startDebugging: async () => {},
    stopped: (_s, thread, details) => stops.push({ thread, details }),
    continued: () => events.push("continued"),
    restartRequested: () => events.push("restart"),
    ended: () => events.push("ended"),
    log: (_s, text) => events.push(`log: ${text}`),
  };
  return { h, events, stops, output };
}

const settle = () => new Promise((r) => setTimeout(r, 20));

describe("debug session", () => {
  it("starts, sends breakpoints, stops with a stack and variables, steps and ends (WB-13)", async () => {
    const breakpoints = new BreakpointModel();
    const a = breakpoints.add("/w/app.py", 5, { condition: "x > 40" });
    const b = breakpoints.add("/w/app.py", 99);
    const adapter = fakeAdapter();
    const { h, events, stops, output } = host(breakpoints);
    const session = new DebugSession({ type: "debugpy", request: "launch", name: "Python", program: "/w/app.py" }, adapter.transport, h);
    expect(session.state.value).toBe("initializing");
    await session.start();
    await settle();

    expect(adapter.requests.map((r) => r.command).slice(0, 5)).toEqual(["initialize", "launch", "setBreakpoints", "setExceptionBreakpoints", "configurationDone"]);
    expect(adapter.requests[1]!.arguments).toMatchObject({ type: "debugpy", program: "/w/app.py", __sessionId: session.id });
    expect(adapter.requests[2]!.arguments).toMatchObject({ source: { path: "/w/app.py", name: "app.py" }, lines: [5, 99], breakpoints: [{ line: 5, condition: "x > 40" }, { line: 99 }] });
    expect(adapter.requests[3]!.arguments).toEqual({ filters: ["uncaught"] });
    expect(breakpoints.status.value.get(a.id)).toMatchObject({ verified: true });
    expect(breakpoints.status.value.get(b.id)).toMatchObject({ verified: false, message: "No code" });
    expect(output).toEqual([{ category: "stdout", output: "hello\n" }]);

    expect(session.state.value).toBe("stopped");
    expect(stops[0]!.details.reason).toBe("breakpoint");
    const thread = stops[0]!.thread!;
    expect(thread.id).toBe(1);
    expect(session.threads.value.map((t) => [t.name, !!t.stopped.value])).toEqual([["MainThread", true], ["worker", true]]);
    expect(thread.frames.value.map((f) => `${f.name}:${f.line}`)).toEqual(["main:5", "<module>:20"]);
    expect(thread.canLoadMore).toBe(false);

    const [locals] = await session.scopes(10);
    const variables = await session.variables(locals!.variablesReference);
    expect(variables.map((v) => `${v.name}=${v.value}`)).toEqual(["x=41", "items=[1, 2]"]);
    expect((await session.variables(101)).map((v) => v.value)).toEqual(["1"]);
    expect((await session.evaluate("x + 1", 10, "repl")).result).toBe("42");
    await expect(session.evaluate("y", 10, "repl")).rejects.toThrow("name 'y' is not defined");

    session.focusedThreadId.value = 1;
    await session.next(1);
    expect(events).toContain("continued");
    await settle();
    expect(stops[1]!.details.reason).toBe("step");
    expect(stops[1]!.thread!.frames.value[0]!.line).toBe(6);
    expect(session.state.value).toBe("stopped");

    // Breakpoints change while it runs: only that file is sent again.
    breakpoints.toggle("/w/app.py", 99);
    await session.sendBreakpoints("/w/app.py");
    expect(adapter.requests.at(-1)!.arguments).toMatchObject({ lines: [5] });

    await session.disconnect();
    await settle();
    expect(adapter.requests.at(-1)!.command).toBe("disconnect");
    expect(events).toContain("ended");
    expect(session.state.value).toBe("inactive");
    expect(thread.stopped.value).toBeUndefined();
  });

  it("disconnects when the debuggee terminates", async () => {
    const adapter = fakeAdapter();
    const breakpoints = new BreakpointModel();
    const { h, events } = host(breakpoints);
    const session = new DebugSession({ type: "debugpy", request: "launch", name: "Python" }, adapter.transport, h);
    await session.start();
    await settle();
    // The adapter says the program ended.
    await (session as unknown as { onEvent(e: string, b: unknown): Promise<void> }).onEvent("terminated", {});
    await settle();
    expect(adapter.requests.at(-1)!.arguments).toEqual({ restart: false, terminateDebuggee: false });
    expect(events).toContain("ended");
  });
});
