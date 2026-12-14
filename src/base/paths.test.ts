import { describe, expect, it } from "vitest";
import { basename, dirname, endsIn, extname, isEqualOrParent, join, relative, relativePath, resolvePath, samePath, spelled } from "./paths";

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

  it("spells a Windows path in one way, and leaves others alone", () => {
    expect(spelled("C:/Work\\a b/c.ts")).toBe("c:\\Work\\a b\\c.ts");
    expect(spelled("//server/share/a")).toBe("//server/share/a");
    expect(spelled("\\\\server/share\\a")).toBe("\\\\server\\share\\a");
    expect(spelled("/C:/a\\b")).toBe("/C:/a\\b");
  });

  it("knows a path that somebody else has written", () => {
    expect(samePath("c:\\work\\a.ts", "C:/Work/A.ts")).toBe(true);
    expect(samePath("/work/a.ts", "/work/A.ts")).toBe(false);
    expect(samePath("/work/a", "/work/a/")).toBe(true);
    expect(samePath("/a\\b", "/a/b")).toBe(false);
  });

  it("finds a file by the end of its path", () => {
    expect(endsIn("c:\\a\\.vscode\\launch.json", ".vscode/launch.json")).toBe(true);
    expect(endsIn("/a/.vscode/launch.json", ".vscode/launch.json")).toBe(true);
    expect(endsIn("/a/x.vscode/launch.json", ".vscode/launch.json")).toBe(false);
  });

  it("takes a backslash on Unix for a part of a name", () => {
    expect(basename("/a/b\\c.txt")).toBe("b\\c.txt");
    expect(dirname("/a/b\\c.txt")).toBe("/a");
    expect(relative("/a", "/a/b\\c")).toBe("b\\c");
  });

  it("joins and relativizes", () => {
    expect(join("c:\\a", "b/c", "d")).toBe("c:\\a\\b\\c\\d");
    expect(join("/a/", "b", "/c")).toBe("/a/b/c");
    expect(join("C:\\a", "b")).toBe("C:\\a\\b");
    expect(relative("/a", "/a/b/c")).toBe("b/c");
    expect(relative("C:\\a", "C:\\a\\b\\c")).toBe("b/c");
    expect(relative("/a", "/b")).toBeUndefined();
  });
});

describe("resolvePath and relativePath", () => {
  it("resolves dots against a base", () => {
    expect(resolvePath("/work/ws", "../app")).toBe("/work/app");
    expect(resolvePath("/work/ws", "./src/./x")).toBe("/work/ws/src/x");
    expect(resolvePath("/work/ws", "/abs/../other")).toBe("/other");
    expect(resolvePath("/work", ".")).toBe("/work");
    expect(resolvePath("C:\\work\\ws", "..\\app")).toBe("c:\\work\\app");
    expect(resolvePath("C:\\work", "D:/data/./x")).toBe("d:\\data\\x");
    expect(resolvePath("\\\\server\\share\\a", "../b/c")).toBe("\\\\server\\share\\b\\c");
    expect(resolvePath("/work", "a\\b")).toBe("/work/a\\b");
  });

  it("finds relative paths, going up where needed", () => {
    expect(relativePath("/work/ws", "/work/ws/app")).toBe("app");
    expect(relativePath("/work/ws", "/work/app")).toBe("../app");
    expect(relativePath("/work/ws", "/work/ws")).toBe("");
    expect(relativePath("/a/b/c", "/x")).toBe("../../../x");
    expect(relativePath("C:\\work\\ws", "c:\\work\\app")).toBe("../app");
    expect(relativePath("C:\\work", "D:\\app")).toBeUndefined();
  });
});
