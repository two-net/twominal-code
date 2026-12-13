import { describe, expect, it } from "vitest";
import { branchLabel, decorations, dirtyChanges, isIgnored, linesOf, withIgnored, resourceGroups, statusLetter } from "./gitModel";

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
    expect(isIgnored("node_modules2", ["node_modules/"])).toBe(false);
    expect(isIgnored("a/b/c/d", ["a/b/"])).toBe(true);
    expect(isIgnored("a", ["a/b/"])).toBe(false);
    expect(isIgnored("", ["a/"])).toBe(false);
  });

  it("adds files to a .gitignore", () => {
    expect(withIgnored("", ["a.log"])).toBe("a.log\n");
    expect(withIgnored("dist/\n", ["a.log", "b/c"])).toBe("dist/\na.log\nb/c\n");
    // Without an end of line, the last rule would go on.
    expect(withIgnored("dist/", ["a.log"])).toBe("dist/\na.log\n");
    expect(withIgnored("", ["app/[id].ts", "#draft", "!now", "a#b"])).toBe("app/\\[id].ts\n\\#draft\n\\!now\na#b\n");
  });

  it("labels the branch", () => {
    const head = { branch: "main", commit: "abcdef1234", upstream: null, ahead: 0, behind: 0 };
    expect(branchLabel(head, resourceGroups(files))).toBe("main*+!");
    expect(branchLabel(head, resourceGroups([]))).toBe("main");
    expect(branchLabel({ ...head, branch: null }, resourceGroups([]))).toBe("abcdef12");
  });
});

describe("the change bars", () => {
  it("makes gutter changes", () => {
    expect(dirtyChanges(linesOf("a\nb\nc\n"), linesOf("a\nb2\nc\nd\n"))).toEqual([
      { kind: "modified", startLine: 2, endLine: 2 },
      { kind: "added", startLine: 4, endLine: 4 },
    ]);
    expect(dirtyChanges(linesOf("a\nb\nc"), linesOf("b\nc"))).toEqual([{ kind: "deleted", startLine: 0, endLine: 0 }]);
    expect(dirtyChanges(linesOf("a\nb\nc"), linesOf("a\nc"))).toEqual([{ kind: "deleted", startLine: 1, endLine: 1 }]);
  });
});
