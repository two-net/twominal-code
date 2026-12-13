import { describe, expect, it } from "vitest";
import { comparer } from "./comparing";
import { dirtyChanges, linesOf } from "./gitModel";

const bytes = (text: string) => new TextEncoder().encode(text);

describe("the worker that compares files (PERF-2)", () => {
  it("finds what a comparison in the window finds", () => {
    const ask = comparer();
    const before = Array.from({ length: 400 }, (_, i) => `line ${i % 7} ü 😀`).join("\n");
    const after = before
      .split("\n")
      .flatMap((line, i) => (i % 11 === 0 ? [] : i % 5 === 0 ? [line, "new"] : i % 3 === 0 ? [`${line}!`] : [line]))
      .join("\r\n");
    expect(ask({ file: 1, original: before })).toBeUndefined();
    expect(ask({ file: 1, id: 7, text: bytes(after) })).toEqual({ id: 7, changes: dirtyChanges(linesOf(before), linesOf(after)) });
    expect(ask({ file: 1, id: 8, text: bytes(before) })).toEqual({ id: 8, changes: [] });
    expect(ask({ file: 1, id: 9, text: bytes("") })!.changes).toEqual([{ kind: "modified", startLine: 1, endLine: 1 }]);
  });

  it("knows several files, until they are closed", () => {
    const ask = comparer();
    ask({ file: 1, original: "a\nb" });
    ask({ file: 2, original: "" });
    expect(ask({ file: 1, id: 1, text: bytes("a\nc") })!.changes).toEqual([{ kind: "modified", startLine: 2, endLine: 2 }]);
    expect(ask({ file: 2, id: 2, text: bytes("\nx") })!.changes).toEqual([{ kind: "added", startLine: 2, endLine: 2 }]);
    ask({ file: 1, original: undefined });
    expect(ask({ file: 1, id: 3, text: bytes("z") })).toEqual({ id: 3, changes: [] });
  });
});
