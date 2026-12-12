import { describe, expect, it, vi } from "vitest";

vi.mock("../editor-core/workspaceEdit", () => ({ NotComparableError: Error, NotAFileError: Error }));
const { textBefore } = await import("./recorder");

describe("the text before a change, from what is told of it", () => {
  it("is all of it, or the parts that were replaced", () => {
    expect(textBefore("new", [{ oldText: "old", newText: "new" }])).toBe("old");
    expect(textBefore("new", [{ oldText: null, newText: "new" }])).toBeNull();
    expect(textBefore("a\nx\nc\ny\n", [{ oldText: "b", newText: "x" }, { oldText: "d\r\ne", newText: "y" }])).toBe("a\nb\nc\nd\ne\n");
    // The second part changed what the first had put there.
    expect(textBefore("a z", [{ oldText: "b", newText: "x" }, { oldText: "x", newText: "z" }])).toBe("a b");
  });

  it("is not guessed", () => {
    expect(textBefore("x and x", [{ oldText: "a", newText: "x" }])).toBeUndefined();
    expect(textBefore("nothing of it", [{ oldText: "a", newText: "x" }])).toBeUndefined();
    expect(textBefore("where was it?", [{ oldText: "a", newText: "" }])).toBeUndefined();
    expect(textBefore(null, [{ oldText: "a", newText: "b" }])).toBeUndefined();
  });
});
