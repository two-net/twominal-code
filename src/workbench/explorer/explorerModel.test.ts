import { describe, expect, it } from "vitest";
import { ExplorerModel, incrementName, validateName, type ExplorerSource } from "./explorerModel";
import type { DirEntry } from "../../platform/ipc";

function fakeSource(tree: Record<string, DirEntry[]>, hidden: string[] = []): ExplorerSource {
  return {
    list: async (path) => {
      const entries = tree[path];
      if (!entries) throw new Error("ENOENT");
      return entries;
    },
    excluded: (rel) => hidden.includes(rel),
    sortOrder: () => "default",
  };
}

const dir = (name: string): DirEntry => ({ name, kind: "directory", symlink: false });
const file = (name: string): DirEntry => ({ name, kind: "file", symlink: false });

describe("explorer model", () => {
  it("sorts folders first with natural order and hides excluded entries", async () => {
    const model = new ExplorerModel("/w", fakeSource({ "/w": [file("b10.txt"), file("b2.txt"), dir("src"), dir(".git"), file("A.md")] }, [".git"]));
    await model.load(model.root);
    expect(model.rows().map((r) => r.name)).toEqual(["src", "A.md", "b2.txt", "b10.txt"]);
  });

  it("reveals nested paths and keeps expansion across refreshes", async () => {
    const tree: Record<string, DirEntry[]> = {
      "/w": [dir("src")],
      "/w/src": [dir("lib"), file("main.ts")],
      "/w/src/lib": [file("a.ts")],
    };
    const model = new ExplorerModel("/w", fakeSource(tree));
    const item = await model.reveal("/w/src/lib/a.ts");
    expect(item?.path).toBe("/w/src/lib/a.ts");
    expect(model.rows().map((r) => r.path)).toEqual(["/w/src", "/w/src/lib", "/w/src/lib/a.ts", "/w/src/main.ts"]);
    tree["/w/src"] = [dir("lib"), file("main.ts"), file("new.ts")];
    await model.applyChanges([{ kind: "added", path: "/w/src/new.ts" }]);
    expect(model.rows().map((r) => r.name)).toEqual(["src", "lib", "a.ts", "main.ts", "new.ts"]);
    tree["/w/src"] = [file("main.ts"), file("new.ts")];
    await model.applyChanges([{ kind: "deleted", path: "/w/src/lib" }]);
    expect(model.rows().map((r) => r.name)).toEqual(["src", "main.ts", "new.ts"]);
    expect(model.find("/w/src/lib")).toBeUndefined();
  });

  it("names copies like VS Code", () => {
    const taken = new Set(["a.txt", "a copy.txt"]);
    expect(incrementName("a.txt", false, (n) => taken.has(n))).toBe("a copy 2.txt");
    expect(incrementName("a copy.txt", false, (n) => taken.has(n))).toBe("a copy 2.txt");
    expect(incrementName("src", true, () => false)).toBe("src copy");
  });

  it("validates names", () => {
    const f = (name: string) => ({ name, isDirectory: false });
    const d = (name: string) => ({ name, isDirectory: true });
    expect(validateName("", [])).toBeDefined();
    expect(validateName("a.ts", [f("A.ts")])).toBeDefined();
    expect(validateName("a.ts", [f("a.ts")], "a.ts")).toBeUndefined();
    expect(validateName("A.ts", [f("a.ts")], "a.ts")).toBeUndefined();
    expect(validateName("x/y.ts", [d("x")])).toBeUndefined();
    expect(validateName("x/y.ts", [f("x")])).toBeDefined();
    expect(validateName("x", [d("x")])).toBeDefined();
    expect(validateName("../y", [])).toBeDefined();
    expect(validateName("a//b", [])).toBeDefined();
  });
});
