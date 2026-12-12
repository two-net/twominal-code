import { describe, expect, it } from "vitest";
import { answerIn, blocksIn, linesAround, promptFor, withDiff, withPart, type Part } from "./assistText";

const part = (text: string, start: number, end = start): Part => ({ uri: "file:///a.md", name: "a.md", language: "markdown", text, start, end });
const told = (content: ReturnType<typeof promptFor>) => content.map((piece) => (piece.type === "text" || piece.type === "resource" ? piece.text : "")).join("\n");

describe("what inline assist asks (AP-8)", () => {
  it("has the file, the part and the request", () => {
    const asked = promptFor(part("a\nb\nc\n", 2, 3), ["Make it loud"], false);
    expect(asked[1]).toEqual({ type: "resource", uri: "file:///a.md", text: "a\nb\nc\n" });
    expect(told(asked)).toContain("The part is lines 2 to 3:\n```\nb\nc\n```");
    expect(told(asked)).toContain("This is asked:\nMake it loud");
    expect(told(asked)).toContain("opens with ```replacement.");
    expect(told(promptFor(part("a\n\nc", 2), ["x"], false))).toContain("where the cursor is");
  });

  it("fences a part that has fences in it", () => {
    const asked = told(promptFor(part("````md\n```js\n", 1, 2), ["x"], false));
    expect(asked).toContain("`````\n````md\n```js\n`````");
    expect(asked).toContain("opens with `````replacement.");
  });

  it("sends only what is around the part of a long file", () => {
    const lines = Array.from({ length: 100 }, () => "x".repeat(9));
    expect(linesAround(lines, 50, 50, 100)).toEqual({ from: 45, to: 55 });
    expect(linesAround(lines, 2, 2, 100)).toEqual({ from: 1, to: 11 });
    const long = Array.from({ length: 40_000 }, (_, i) => `line ${i + 1}`).join("\n");
    const [intro, resource] = promptFor(part(long, 20_000), ["x"], false);
    expect(intro).toMatchObject({ text: expect.stringContaining("of its 40000 lines") });
    expect((resource as { text: string }).text.length).toBeLessThan(121_000);
    expect((resource as { text: string }).text).toContain("line 20000\n");
  });
});

describe("how the answer is read", () => {
  it("takes the block that is marked, or the longest", () => {
    expect(answerIn("Here:\n```replacement\n  a\n\n  b\n```\nDone.")).toEqual({ mark: "replacement", lines: ["  a", "", "  b"], closed: true, beside: "Here:\nDone." });
    expect(answerIn("```replacement\na\n```\nRun it:\n```sh\nnpm\ntest\n```")!.lines).toEqual(["a"]);
    expect(answerIn("```ts\na\nb\n```\n~~~\nc\n~~~")!.lines).toEqual(["a", "b"]);
    expect(answerIn("```replacement\r\na\r\n```")!.lines).toEqual(["a"]);
    expect(answerIn("```replacement\n```")!.lines).toEqual([]);
    expect(answerIn("I cannot use `a` here.")).toBeUndefined();
  });

  it("keeps blocks within the block", () => {
    expect(answerIn("```replacement\nText\n```js\na()\n```\nMore\n```")!.lines).toEqual(["Text", "```js", "a()", "```", "More"]);
    expect(answerIn("````replacement\n```\na\n```\n````")!.lines).toEqual(["```", "a", "```"]);
    // Only the beginning of one was to change.
    expect(answerIn("```replacement\n```ts\na()\n```\n")!).toMatchObject({ lines: ["```ts", "a()"], closed: true });
  });

  it("notices an answer that was cut off", () => {
    expect(blocksIn("```replacement\na\nb")).toMatchObject([{ lines: ["a", "b"], closed: false }]);
  });

  it("puts the lines into the file", () => {
    expect(withPart(part("a\nb\nc\n", 2), ["B", "B2"])).toBe("a\nB\nB2\nc\n");
    expect(withPart(part("a\nb\nc\n", 2), [])).toBe("a\nc\n");
    // At the empty end of a file there is still a line end after it.
    expect(withPart(part("a\n", 2), ["b"])).toBe("a\nb\n");
    expect(withPart(part("", 1), ["b"])).toBe("b\n");
    expect(withPart(part("a\nb", 2), ["B"])).toBe("a\nB");
    expect(withPart(part("a\nb\n", 1, 3), ["x", ""])).toBe("x\n");
  });

  it("works out what an edit would have made", () => {
    expect(withDiff("a\nb\n", { oldText: "b", newText: "c" })).toBe("a\nc\n");
    expect(withDiff("a\nb\n", { oldText: null, newText: "new\r\n" })).toBe("new\n");
    expect(withDiff("a\na\n", { oldText: "a", newText: "c" })).toBeUndefined();
    expect(withDiff("a\n", { oldText: "x", newText: "c" })).toBeUndefined();
  });
});
