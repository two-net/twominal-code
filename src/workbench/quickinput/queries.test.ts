import { describe, expect, it } from "vitest";
import { excludeSpecs, parseFileQuery, parseLine, splitRanges } from "./queries";

describe("quick open queries", () => {
  it("reads a line and column after a file name", () => {
    expect(parseFileQuery("main.ts")).toEqual({ query: "main.ts" });
    expect(parseFileQuery("main.ts:12")).toEqual({ query: "main.ts", line: 12, column: undefined });
    expect(parseFileQuery("main.ts:12:4")).toEqual({ query: "main.ts", line: 12, column: 4 });
    expect(parseFileQuery("main.ts(12,4)")).toEqual({ query: "main.ts", line: 12, column: 4 });
    // A colon alone is part of the name.
    expect(parseFileQuery("a:b")).toEqual({ query: "a:b" });
  });

  it("splits highlights between the name and the folder", () => {
    // "src/lib/main.ts": the folder is "src/lib", the name "main.ts".
    expect(splitRanges("src/lib/main.ts", [[0, 3], [8, 12]])).toEqual({ label: [[0, 4]], description: [[0, 3]] });
    // A range across the last slash is cut in two.
    expect(splitRanges("src/lib/main.ts", [[6, 10]])).toEqual({ label: [[0, 2]], description: [[6, 7]] });
    expect(splitRanges("main.ts", [[0, 4]])).toEqual({ label: [[0, 4]], description: [] });
  });

  it("reads go-to-line input", () => {
    expect(parseLine("", 100)).toBeUndefined();
    expect(parseLine("abc", 100)).toBeUndefined();
    expect(parseLine("12", 100)).toEqual({ line: 12, column: undefined });
    expect(parseLine("12:5", 100)).toEqual({ line: 12, column: 5 });
    expect(parseLine("12,5", 100)).toEqual({ line: 12, column: 5 });
    expect(parseLine("500", 100)).toEqual({ line: 100, column: undefined });
    expect(parseLine("-1", 100)).toEqual({ line: 100, column: undefined });
    expect(parseLine("0", 100)).toEqual({ line: 1, column: undefined });
  });

  it("merges files.exclude and search.exclude", () => {
    const specs = excludeSpecs(
      { "**/.git": true, "**/*.js": { when: "$(basename).ts" }, "**/dist": true },
      { "**/node_modules": true, "**/dist": false },
    );
    expect(specs).toEqual([{ pattern: "**/.git" }, { pattern: "**/*.js", when: "$(basename).ts" }, { pattern: "**/node_modules" }]);
  });
});
