import { describe, expect, it } from "vitest";
import { basename, dirname, extname, isEqualOrParent, join, relative } from "./paths";

describe("paths", () => {
  it("knows parents on POSIX", () => {
    expect(isEqualOrParent("/a/b/c.txt", "/a/b")).toBe(true);
    expect(isEqualOrParent("/a/b", "/a/b/")).toBe(true);
    expect(isEqualOrParent("/a/bc", "/a/b")).toBe(false);
    expect(isEqualOrParent("/anything", "/")).toBe(true);
  });

  it("knows parents on Windows, ignoring case and separator style", () => {
    expect(isEqualOrParent("C:\\Work\\src\\a.ts", "c:/work")).toBe(true);
    expect(isEqualOrParent("C:\\Workshop", "C:\\Work")).toBe(false);
  });

  it("splits names", () => {
    expect(basename("/a/b/c.txt")).toBe("c.txt");
    expect(basename("/a/b/")).toBe("b");
    expect(dirname("/a/b/c.txt")).toBe("/a/b");
    expect(dirname("/a")).toBe("/");
    expect(dirname("C:\\a")).toBe("C:\\");
    expect(extname("/a/b.test.ts")).toBe(".ts");
    expect(extname("/a/.gitignore")).toBe("");
  });

  it("joins and relativizes", () => {
    expect(join("/a/", "b", "/c")).toBe("/a/b/c");
    expect(join("C:\\a", "b")).toBe("C:\\a\\b");
    expect(relative("/a", "/a/b/c")).toBe("b/c");
    expect(relative("C:\\a", "C:\\a\\b\\c")).toBe("b/c");
    expect(relative("/a", "/b")).toBeUndefined();
  });
});
