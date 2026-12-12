import { describe, expect, it } from "vitest";
import { applyHunk, diffLines, hunksOf, linesOf, merge3, revertHunk, type FileText } from "./lines";

describe("line diff", () => {
  it("finds inserted, deleted and changed runs", () => {
    expect(diffLines(["a", "b", "c"], ["a", "b", "c"])).toEqual([]);
    expect(diffLines(["a", "c"], ["a", "b", "c"])).toEqual([{ originalStart: 1, originalLength: 0, modifiedStart: 1, modifiedLength: 1 }]);
    expect(diffLines(["a", "b", "c"], ["a", "c"])).toEqual([{ originalStart: 1, originalLength: 1, modifiedStart: 1, modifiedLength: 0 }]);
    expect(diffLines(["a", "b", "c", "d"], ["a", "x", "y", "d"])).toEqual([{ originalStart: 1, originalLength: 2, modifiedStart: 1, modifiedLength: 2 }]);
  });

  it("handles separate changes in one text", () => {
    const original = ["1", "2", "3", "4", "5", "6", "7", "8"];
    const modified = ["1", "new", "2", "3", "4", "6", "7", "eight"];
    expect(diffLines(original, modified)).toEqual([
      { originalStart: 1, originalLength: 0, modifiedStart: 1, modifiedLength: 1 },
      { originalStart: 4, originalLength: 1, modifiedStart: 5, modifiedLength: 0 },
      { originalStart: 7, originalLength: 1, modifiedStart: 7, modifiedLength: 1 },
    ]);
  });

  it("gives up gracefully past the cost limit", () => {
    const a = Array.from({ length: 50 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 50 }, (_, i) => `b${i}`);
    expect(diffLines(a, b, 10)).toEqual([{ originalStart: 0, originalLength: 50, modifiedStart: 0, modifiedLength: 50 }]);
  });
});

/** The same numbers every time, so that a failure can be looked at. */
function randomNumbers(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >> 8) % below;
  };
}

/** A text of few different lines, so that they repeat as braces and blank lines do. */
function randomText(random: (below: number) => number): FileText {
  if (random(20) === 0) return null;
  return Array.from({ length: random(14) }, () => "abc{} "[random(6)].trim()).join("\n");
}

describe("hunks", () => {
  it("has the lines that go and come", () => {
    expect(hunksOf("a\nb\nc\n", "a\nx\ny\nc\n")).toEqual([{ originalStart: 1, originalLength: 1, modifiedStart: 1, modifiedLength: 2, removed: ["b"], added: ["x", "y"] }]);
  });

  it("tells a file that is not there from an empty one", () => {
    expect(hunksOf(null, "")).toMatchObject([{ removed: [], added: [""] }]);
    expect(hunksOf("a\nb", null)).toMatchObject([{ removed: ["a", "b"], added: [] }]);
    expect(hunksOf(null, null)).toEqual([]);
    expect(revertHunk(null, "a\nb", hunksOf(null, "a\nb")[0])).toBeNull();
    expect(applyHunk("a\nb", null, hunksOf("a\nb", null)[0])).toBeNull();
    // Not "", which has a line.
    expect(linesOf(null)).toEqual([]);
  });

  it("gets from one text to the other, one hunk after the other, in both directions and any order", () => {
    const random = randomNumbers(7);
    for (let round = 0; round < 3000; round++) {
      const before = randomText(random);
      const after = randomText(random);
      let base = before;
      for (let hunks = hunksOf(base, after); hunks.length; hunks = hunksOf(base, after)) base = applyHunk(base, after, hunks[random(hunks.length)]);
      expect(base).toBe(after);
      let current = after;
      for (let hunks = hunksOf(before, current); hunks.length; hunks = hunksOf(before, current)) current = revertHunk(before, current, hunks[random(hunks.length)]);
      expect(current).toBe(before);
    }
  });
});

describe("merging", () => {
  const base = "1\n2\n3\n4\n5\n6\n";

  it("joins changes in different places", () => {
    expect(merge3(base, "1\nours\n3\n4\n5\n6\n", "1\n2\n3\n4\nx\ny\n6\n7\n")).toEqual({ text: "1\nours\n3\n4\nx\ny\n6\n7\n", conflicts: 0 });
    expect(merge3(base, "0\n1\n2\n4\n5\n6\n", "1\n2\n3\n4\n6\n")).toEqual({ text: "0\n1\n2\n4\n6\n", conflicts: 0 });
  });

  it("joins changes next to each other", () => {
    expect(merge3(base, "1\nours\n3\n4\n5\n6\n", "1\n2\ntheirs\n4\n5\n6\n")).toEqual({ text: "1\nours\ntheirs\n4\n5\n6\n", conflicts: 0 });
    expect(merge3(base, "1\nours\n3\n4\n5\n6\n", "1\n2\nnew\n3\n4\n5\n6\n")).toEqual({ text: "1\nours\nnew\n3\n4\n5\n6\n", conflicts: 0 });
    expect(merge3(base, "1\nours\n3\n4\n5\n6\n", "1\nnew\n2\n3\n4\n5\n6\n")).toEqual({ text: "1\nnew\nours\n3\n4\n5\n6\n", conflicts: 0 });
  });

  it("keeps ours where both changed the same, and counts it", () => {
    expect(merge3(base, "1\nours\n3\n4\n5\n6\n", "1\ntheirs\n3\n4\n5\nsix\n")).toEqual({ text: "1\nours\n3\n4\n5\nsix\n", conflicts: 1 });
    // Lines put in the same place, and into what the other took out.
    expect(merge3(base, "1\nours\n2\n3\n4\n5\n6\n", "1\ntheirs\n2\n3\n4\n5\n6\n").conflicts).toBe(1);
    expect(merge3(base, "1\n5\n6\n", "1\n2\n3\nnew\n4\n5\n6\n")).toEqual({ text: "1\n5\n6\n", conflicts: 1 });
  });

  it("takes the same change by both for one", () => {
    expect(merge3(base, "1\nsame\n3\n4\n5\n6\n", "1\nsame\n3\n4\n5\n6 and\n")).toEqual({ text: "1\nsame\n3\n4\n5\n6 and\n", conflicts: 0 });
  });

  it("knows files that come and go", () => {
    expect(merge3(null, null, "a")).toEqual({ text: "a", conflicts: 0 });
    expect(merge3("a", "a", null)).toEqual({ text: null, conflicts: 0 });
    expect(merge3("a", "b", null)).toEqual({ text: "b", conflicts: 1 });
    expect(merge3(null, "ours", "theirs")).toEqual({ text: "ours", conflicts: 1 });
  });

  it("changes nothing when only one side did, and loses nothing of ours", () => {
    const random = randomNumbers(3);
    for (let round = 0; round < 3000; round++) {
      const [from, ours, theirs] = [randomText(random), randomText(random), randomText(random)];
      expect(merge3(from, from, theirs)).toEqual({ text: theirs, conflicts: 0 });
      expect(merge3(from, ours, from)).toEqual({ text: ours, conflicts: 0 });
      const merged = merge3(from, ours, theirs);
      // Without a conflict, it does not matter whose change came first.
      if (!merged.conflicts) expect(merge3(from, theirs, ours)).toEqual(merged);
    }
  });
});
