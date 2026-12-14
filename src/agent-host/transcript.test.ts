import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlainOutput } from "./terminals";
import { Transcript, TranscriptWriter, type Record_ } from "./transcript";

describe("a transcript", () => {
  const text = (body: string) => ({ type: "text", text: body }) as const;

  function filled(): { transcript: Transcript; log: string } {
    const records: Record_[] = [];
    const transcript = new Transcript();
    transcript.onRecord = (record) => records.push(record);
    transcript.add({ type: "user", parts: [text("do it")] });
    transcript.message({ type: "message", role: "agent", part: text("On ") });
    transcript.message({ type: "message", role: "agent", part: text("it") });
    transcript.message({ type: "message", role: "agent", part: { type: "link", uri: "file:///a", name: "a" } });
    transcript.message({ type: "message", role: "agent", part: text(".") });
    transcript.tool({ id: "t1", title: "Read", kind: "read", locations: [{ path: "/a" }] });
    transcript.message({ type: "message", role: "agent", messageId: "m1", part: text("one") });
    transcript.tool({ id: "t1", status: "completed", content: [{ type: "content", part: text("A") }] });
    transcript.tool({ id: "t2", title: "Run", kind: "execute", status: "in_progress" });
    transcript.message({ type: "message", role: "agent", messageId: "m1", part: text(" two") });
    transcript.strayed("t1", ["/a"]);
    transcript.setPlan([{ content: "x", status: "pending" }]);
    transcript.keepTerminal({ id: "term", output: "hi", truncated: false, exit: { code: 0, signal: null } });
    return { transcript, log: records.map((r) => JSON.stringify(r)).join("\n") };
  }
  const entries = (transcript: Transcript) => transcript.items.map((item) => item.entry.value);

  it("joins chunks, and changes what is named by id", () => {
    const { transcript } = filled();
    expect(entries(transcript)).toMatchObject([
      { type: "user" },
      { type: "agent", parts: [text("On it"), { type: "link" }, text(".")] },
      { type: "tool", call: { id: "t1", title: "Read", kind: "read", status: "completed", locations: [{ path: "/a" }], content: [{}] }, strayed: ["/a"] },
      { type: "agent", parts: [text("one two")] },
      { type: "tool", call: { id: "t2", status: "in_progress" } },
    ]);
    expect(transcript.openCalls().map((c) => c.id)).toEqual(["t2"]);
  });

  it("reads back what it wrote; what was running then is cancelled", () => {
    const { transcript, log } = filled();
    const read = new Transcript();
    read.read(log);
    const expected = entries(transcript).map((e) => (e.type === "tool" && e.call.id === "t2" ? { ...e, call: { ...e.call, status: "cancelled" } } : e));
    expect(entries(read)).toEqual(expected);
    expect(read.plan.value).toEqual(transcript.plan.value);
    expect(read.terminal("term")?.output).toBe("hi");
    // New entries do not reuse an id.
    expect(read.add({ type: "notice", level: "info", text: "x" })).toBe("e6");
  });

  it("loses only the line that a crash cut short", () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { log } = filled();
    const lines = log.split("\n");
    const read = new Transcript();
    read.read([...lines.slice(0, 5), lines[5].slice(0, 20), '{"entry":{"type":"notice","level":"info","text":"after","id":"e9","time":1}}', '{"id":"e77","text":"lost"}', "null"].join("\n"));
    expect(entries(read).map((e) => e.type)).toEqual(["user", "agent", "notice"]);
  });

  it("keeps the tool calls of two processes apart", () => {
    const transcript = new Transcript();
    transcript.tool({ id: "1", title: "First", status: "completed" });
    transcript.startProcess();
    transcript.tool({ id: "1", title: "Second" });
    expect(entries(transcript)).toMatchObject([{ call: { title: "First", status: "completed" } }, { call: { title: "Second", status: "pending" } }]);
  });
});

describe("writing a transcript", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("joins the text that streams in and writes once a second", () => {
    const written: string[] = [];
    const writer = new TranscriptWriter((lines) => written.push(lines));
    for (const text of ["a", "b", "c"]) writer.add({ id: "e1", text });
    writer.add({ id: "e2", text: "d" });
    expect(written).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(written).toEqual(['{"id":"e1","text":"abc"}\n{"id":"e2","text":"d"}']);
    writer.add({ id: "e2", text: "e" });
    writer.clear();
    vi.advanceTimersByTime(5000);
    expect(written.length).toBe(1);
  });

  it("does not wait with what the agent does, nor change the order (SEC-6)", () => {
    const written: string[] = [];
    const transcript = new Transcript();
    const writer = new TranscriptWriter((lines) => written.push(...lines.split("\n").map((line) => Object.entries(JSON.parse(line) as { entry?: { type: string } }).map(([key, value]) => (key === "entry" ? value!.type : key)).join())));
    transcript.onRecord = (record) => writer.add(record);
    transcript.message({ type: "message", role: "agent", part: { type: "text", text: "I" } });
    expect(written).toEqual([]);
    transcript.tool({ id: "t", title: "Write", kind: "edit" });
    expect(written).toEqual(["agent", "tool"]);
    transcript.add({ type: "permission", title: "Write", kind: "edit", paths: [], outside: [], decision: "allowed", by: "mode", mode: "bypass" });
    transcript.add({ type: "access", access: "write", target: "/a" });
    transcript.unasked("t");
    expect(written.slice(2)).toEqual(["permission", "access", "id,unasked"]);
    // What comes in piece by piece waits.
    transcript.tool({ id: "t", content: [] });
    expect(written).toHaveLength(5);
    vi.advanceTimersByTime(1000);
    expect(written).toHaveLength(6);
  });
});

describe("the output of a command", () => {
  const plain = (...chunks: string[]) => {
    const output = new PlainOutput();
    for (const chunk of chunks) output.push(chunk);
    return output.text;
  };

  it("is text without colours, titles and cursor movements", () => {
    expect(plain("\x1b[1;32mok\x1b[0m done\r\n", "\x1b]0;title\x07next\x1b(B")).toBe("ok done\nnext");
    expect(plain("a\x1b", "[3", "1mred\x1b]8;;http://x", "\x1b\\link\r", "\nb")).toBe("aredlink\nb");
  });

  it("keeps the last state of a line that is drawn over", () => {
    expect(plain("start\n10%\r50%", "\r100%\r\n", "end")).toBe("start\n100%\nend");
    expect(plain("abc\b\bX")).toBe("aX");
  });

  it("keeps the end, cut between characters", () => {
    const output = new PlainOutput(5);
    output.push("aé€");
    expect([output.text, output.truncated]).toEqual(["é€", true]);
    const large = new PlainOutput(1000);
    for (let i = 0; i < 1000; i++) large.push("0123456789");
    expect(large.text.length).toBe(1000);
    expect(large.truncated).toBe(true);
    const none = new PlainOutput(0);
    none.push("x");
    expect(none.text).toBe("");
  });
});
