import { describe, expect, it } from "vitest";
import { openChanges } from "./changes";
import { Transcript, type Record_ } from "./transcript";

/** A transcript that keeps its log, as a session does. */
function newLog() {
  const transcript = new Transcript();
  const lines: string[] = [];
  transcript.onRecord = (record: Record_) => void lines.push(JSON.stringify(record));
  const reread = (skip?: number) => {
    const again = new Transcript();
    again.read(lines.filter((_, index) => index !== skip).join("\n"));
    return again.changes;
  };
  return { changes: transcript.changes, lines, reread };
}

const numbered = (count: number) => Array.from({ length: count }, (_, i) => `line ${i + 1}`);
const text = (...edits: [number, string][]) => {
  const lines = numbered(200);
  for (const [line, value] of edits) lines[line - 1] = value;
  return lines.join("\n");
};

describe("what is open", () => {
  it("is what the agent changed since the last review, over several writes", () => {
    const { changes } = newLog();
    changes.record("e1", [{ path: "/a", before: text(), after: text([10, "x"]) }]);
    changes.record("e1", [{ path: "/a", before: text([10, "x"]), after: text([10, "y"], [50, "z"]) }]);
    const [file] = changes.files.value;
    expect(openChanges(file, text([10, "y"], [50, "z"])).hunks.map(({ removed, added }) => [removed, added])).toEqual([
      [["line 10"], ["y"]],
      [["line 50"], ["z"]],
    ]);
  });

  it("leaves out what the user did meanwhile", () => {
    const { changes } = newLog();
    changes.record("e1", [{ path: "/a", before: text(), after: text([10, "x"]) }]);
    // Line 100 is the user's, before the agent writes again and after.
    changes.record("e1", [{ path: "/a", before: text([10, "x"], [100, "mine"]), after: text([10, "x"], [50, "z"], [100, "mine"]) }]);
    const now = text([10, "x"], [50, "z"], [100, "mine"], [150, "mine too"]);
    const { base, hunks } = openChanges(changes.files.value[0], now);
    expect(hunks.map((hunk) => hunk.modifiedStart + 1)).toEqual([10, 50]);
    expect(base).toBe(text([100, "mine"], [150, "mine too"]));
  });

  it("stays open where the user edited the agent's line", () => {
    const { changes } = newLog();
    changes.record("e1", [{ path: "/a", before: text(), after: text([10, "x"]) }]);
    expect(openChanges(changes.files.value[0], text([10, "x, better"])).hunks).toMatchObject([{ removed: ["line 10"], added: ["x, better"] }]);
  });

  it("is nothing once the agent puts everything back", () => {
    const { changes } = newLog();
    changes.record("e1", [{ path: "/a", before: text(), after: text([10, "x"]) }, { path: "/new", before: null, after: "new" }]);
    changes.record("e1", [{ path: "/a", before: text([10, "x"]), after: text() }, { path: "/new", before: "new", after: null }]);
    expect(changes.files.value).toEqual([]);
    expect(changes.turns.value.get("e1")?.files).toEqual([]);
  });

  it("knows files that come, go and cannot be read", () => {
    const { changes } = newLog();
    changes.record("e1", [
      { path: "/new", before: null, after: "new\n" },
      { path: "/gone", before: "gone\n", after: null, crlf: true },
      { path: "/picture", before: null, after: null, opaque: true },
    ]);
    expect(changes.files.value.map(({ path, base, last, crlf, opaque }) => [path, base, last, crlf, opaque])).toEqual([
      ["/new", null, "new\n", false, false],
      ["/gone", "gone\n", null, true, false],
      ["/picture", null, null, false, true],
    ]);
    changes.accepted("/picture");
    changes.accepted("/not/there");
    expect(changes.files.value.map((file) => file.path)).toEqual(["/new", "/gone"]);
  });
});

describe("a turn", () => {
  it("has a file's steps as one, unless someone else was in between", () => {
    const { changes } = newLog();
    changes.record("e1", [{ path: "/a", before: "1", after: "2" }]);
    changes.record("e1", [{ path: "/a", before: "2", after: "3" }]);
    changes.record("e1", [{ path: "/a", before: "3 and mine", after: "4 and mine" }]);
    changes.record("e5", [{ path: "/a", before: "4 and mine", after: "5" }]);
    expect(changes.turns.value.get("e1")?.files).toMatchObject([
      { path: "/a", steps: [{ before: "1", after: "3" }, { before: "3 and mine", after: "4 and mine" }] },
    ]);
    expect(changes.turns.value.get("e5")?.files[0].steps).toEqual([{ before: "4 and mine", after: "5" }]);
  });

  it("closes what it opened when it is undone, and opens it again", () => {
    const { changes, reread } = newLog();
    changes.record("e1", [{ path: "/a", before: text(), after: text([10, "x"]) }]);
    changes.record("e5", [{ path: "/a", before: text([10, "x"]), after: text([10, "x"], [50, "z"]) }]);
    changes.undone("e1", [{ path: "/a", before: text([10, "x"], [50, "z"]), after: text([50, "z"]) }]);
    expect(openChanges(changes.files.value[0], text([50, "z"])).hunks).toMatchObject([{ added: ["z"] }]);
    expect(changes.turns.value.get("e1")?.undone).toHaveLength(1);
    changes.redone("e1", [{ path: "/a", before: text([50, "z"]), after: text([10, "x"], [50, "z"]) }]);
    expect(openChanges(changes.files.value[0], text([10, "x"], [50, "z"])).hunks.map((hunk) => hunk.added)).toEqual([["x"], ["z"]]);
    expect(changes.turns.value.get("e1")?.undone).toBeUndefined();
    expect(changes.turns.value.get("e1")?.files[0].steps).toHaveLength(1);
    expect(reread().files.value).toEqual(changes.files.value);
    expect(reread().turns.value).toEqual(changes.turns.value);
  });
});

describe("the log", () => {
  it("is read back as it was, and does not repeat what is known", () => {
    const { changes, lines, reread } = newLog();
    changes.record("e1", [{ path: "/a", before: text(), after: text([10, "x"], [50, "z"]) }, { path: "/b", before: null, after: "b" }]);
    const size = lines[0].length;
    changes.record("e1", [{ path: "/a", before: text([10, "x"], [50, "z"]), after: text([10, "x"], [50, "zz"]) }]);
    changes.reviewed("/a", text([10, "x"]), text([10, "x"], [50, "zz"]));
    changes.reviewed("/b", "b", "b");
    expect(lines.slice(1).join("").length).toBeLessThan(size / 2);
    expect(changes.files.value).toMatchObject([{ path: "/a", base: text([10, "x"]), last: text([10, "x"], [50, "zz"]) }]);
    expect(reread().files.value).toEqual(changes.files.value);
    expect(reread().turns.value).toEqual(changes.turns.value);
  });

  it("never makes up a text when a line of it is lost", () => {
    const { changes, reread } = newLog();
    changes.record("e1", [{ path: "/a", before: text(), after: text([10, "x"]) }]);
    changes.record("e1", [{ path: "/a", before: text([10, "x"]), after: text([10, "x"], [50, "z"]) }]);
    changes.record("e1", [{ path: "/a", before: text([10, "x"], [50, "z"]), after: text([10, "x"], [50, "z"], [90, "w"]) }]);
    for (const lost of [0, 1]) expect(reread(lost).files.value).toMatchObject([{ path: "/a", opaque: true }]);
  });
});
