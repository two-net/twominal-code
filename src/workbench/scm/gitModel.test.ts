import { describe, expect, it } from "vitest";
import { branchLabel, decorations, diffLines, dirtyChanges, isIgnored, resourceGroups, statusLetter } from "./gitModel";

const files = [
  { path: "src/a.ts", xy: ".M" },
  { path: "src/new.ts", xy: "A." },
  { path: "both.ts", xy: "MM" },
  { path: "moved.md", origPath: "old.md", xy: "R." },
  { path: "gone.txt", xy: ".D" },
  { path: "conflict.txt", xy: "UU" },
  { path: "docs/untracked.md", xy: "??" },
];

describe("resource groups", () => {
  it("sorts entries into VS Code's groups", () => {
    const groups = resourceGroups(files);
    const show = (id: keyof typeof groups) => groups[id].map((r) => `${statusLetter(r.type)} ${r.rel}`);
    expect(show("merge")).toEqual(["! conflict.txt"]);
    expect(show("index")).toEqual(["M both.ts", "R moved.md", "A src/new.ts"]);
    expect(show("workingTree")).toEqual(["M both.ts", "U docs/untracked.md", "D gone.txt", "M src/a.ts"]);
    expect(groups.index.find((r) => r.rel === "moved.md")?.origRel).toBe("old.md");
  });

  it("honours git.untrackedChanges", () => {
    expect(resourceGroups(files, "separate").untracked.map((r) => r.rel)).toEqual(["docs/untracked.md"]);
    expect(resourceGroups(files, "hidden").workingTree.some((r) => r.type === "UNTRACKED")).toBe(false);
  });
});

describe("decorations", () => {
  it("lets Changes override Staged, and colours folders", () => {
    const d = decorations(resourceGroups(files), ["node_modules/", "debug.log"]);
    expect(d.files.get("both.ts")).toMatchObject({ letter: "M", color: "modified" });
    expect(d.files.get("src/new.ts")).toMatchObject({ letter: "A", color: "added" });
    expect(d.files.get("gone.txt")).toMatchObject({ letter: "D", strikethrough: true });
    expect(d.folders.get("src")).toBe("modified");
    expect(d.folders.get("docs")).toBe("untracked");
    // The root takes the strongest colour: the conflict.
    expect(d.folders.get("")).toBe("conflicting");
  });

  it("knows ignored paths", () => {
    expect(isIgnored("node_modules/x/y.js", ["node_modules/"])).toBe(true);
    expect(isIgnored("node_modules", ["node_modules/"])).toBe(true);
    expect(isIgnored("debug.log", ["debug.log"])).toBe(true);
    expect(isIgnored("src/debug.log", ["debug.log"])).toBe(false);
  });

  it("labels the branch", () => {
    const head = { branch: "main", commit: "abcdef1234", upstream: null, ahead: 0, behind: 0 };
    expect(branchLabel(head, resourceGroups(files))).toBe("main*+!");
    expect(branchLabel(head, resourceGroups([]))).toBe("main");
    expect(branchLabel({ ...head, branch: null }, resourceGroups([]))).toBe("abcdef12");
  });
});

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

  it("makes gutter changes", () => {
    expect(dirtyChanges("a\nb\nc\n", "a\nb2\nc\nd\n")).toEqual([
      { kind: "modified", startLine: 2, endLine: 2 },
      { kind: "added", startLine: 4, endLine: 4 },
    ]);
    expect(dirtyChanges("a\nb\nc", "b\nc")).toEqual([{ kind: "deleted", startLine: 0, endLine: 0 }]);
    expect(dirtyChanges("a\nb\nc", "a\nc")).toEqual([{ kind: "deleted", startLine: 1, endLine: 1 }]);
  });
});
