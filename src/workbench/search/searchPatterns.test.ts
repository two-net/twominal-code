import { describe, expect, it } from "vitest";
import { buildReplacement, expandFolderPatterns, expandSearchPatterns, previewParts, resultsMessage, splitGlobList } from "./searchPatterns";

describe("search patterns", () => {
  it("splits lists outside braces", () => {
    expect(splitGlobList("src, *.{ts,tsx} ,, docs")).toEqual(["src", "*.{ts,tsx}", "docs"]);
  });

  it("reads patterns as VS Code does", () => {
    expect(expandSearchPatterns("src")).toEqual(["**/src", "**/src/**"]);
    expect(expandSearchPatterns("*.ts")).toEqual(["**/*.ts", "**/*.ts/**"]);
    expect(expandSearchPatterns("./src/")).toEqual(["src", "src/**"]);
    expect(expandSearchPatterns("**/gen")).toEqual(["**/gen", "**/gen/**"]);
    expect(expandSearchPatterns("/work/app/lib", "/work/app")).toEqual(["lib", "lib/**"]);
    expect(expandSearchPatterns("src\\deep")).toEqual(["**/src/deep", "**/src/deep/**"]);
    expect(expandSearchPatterns("")).toEqual([]);
  });

  it("shortens the text before a match", () => {
    const line = "        const value = computeSomethingRatherLong(needle, other);";
    const at = line.indexOf("needle");
    const parts = previewParts({ line: 3, column: at, endLine: 3, endColumn: at + 6, preview: line, previewColumn: 0 });
    expect(parts.match).toBe("needle");
    expect(parts.after).toBe(", other);");
    expect(parts.before.startsWith("…")).toBe(true);
    expect(parts.before.length).toBeLessThanOrEqual(27);
    const short = previewParts({ line: 0, column: 4, endLine: 0, endColumn: 7, preview: "    foo()", previewColumn: 0 });
    expect(short).toEqual({ before: "", match: "foo", after: "()" });
    const multi = previewParts({ line: 0, column: 0, endLine: 1, endColumn: 2, preview: "ab", previewColumn: 0 });
    expect(multi).toEqual({ before: "", match: "ab", after: " ⏎" });
  });

  it("builds replacements (WB-7)", () => {
    // Literal: the text as it is, $1 included.
    expect(buildReplacement("x$1", "foo", null, false, false)).toBe("x$1");
    expect(buildReplacement("bar", "Foo", null, false, true)).toBe("Bar");
    expect(buildReplacement("bar", "FOO", null, false, true)).toBe("BAR");
    // Regular expressions: groups, the whole match, escapes and case changes.
    expect(buildReplacement("$2-$1", "a=b", ["a=b", "a", "b"], true, false)).toBe("b-a");
    expect(buildReplacement("[$&]", "abc", ["abc"], true, false)).toBe("[abc]");
    expect(buildReplacement("a\\nb", "x", ["x"], true, false)).toBe("a\nb");
    expect(buildReplacement("\\u$1", "x", ["x", "word"], true, false)).toBe("Word");
    expect(buildReplacement("\\U$1", "x", ["x", "word"], true, false)).toBe("WORD");
  });

  it("counts results", () => {
    expect(resultsMessage(1, 1)).toBe("1 result in 1 file");
    expect(resultsMessage(12, 3)).toBe("12 results in 3 files");
  });
});

describe("patterns in a multi-root workspace", () => {
  const folders = [
    { path: "/w/app", name: "app" },
    { path: "/w/lib", name: "lib" },
  ];

  it("applies plain patterns in every folder", () => {
    const { folders: result, error } = expandFolderPatterns("*.ts", "dist", folders);
    expect(error).toBeUndefined();
    expect(result.map((f) => f.path)).toEqual(["/w/app", "/w/lib"]);
    expect(result[1]).toEqual({ path: "/w/lib", includes: ["**/*.ts", "**/*.ts/**"], excludes: ["**/dist", "**/dist/**"] });
  });

  it("limits ./name patterns to that folder", () => {
    const { folders: result } = expandFolderPatterns("./app/src, *.md", "./lib/test", folders);
    expect(result.map((f) => f.path)).toEqual(["/w/app"]);
    expect(result[0]!.includes).toEqual(["src", "src/**", "**/*.md", "**/*.md/**"]);
    expect(result[0]!.excludes).toEqual([]);
    const lib = expandFolderPatterns("", "./lib/test", folders).folders.find((f) => f.path === "/w/lib");
    expect(lib?.excludes).toEqual(["test", "test/**"]);
    // The whole folder.
    expect(expandFolderPatterns("./lib", "", folders).folders).toEqual([{ path: "/w/lib", includes: [], excludes: [] }]);
    // An absolute path inside a folder.
    expect(expandFolderPatterns("/w/app/src", "", folders).folders).toEqual([{ path: "/w/app", includes: ["src", "src/**"], excludes: [] }]);
  });

  it("reports a folder name that does not exist", () => {
    const { folders: result, error } = expandFolderPatterns("./nope/src", "", folders);
    expect(error).toBe("Workspace folder does not exist: nope");
    expect(result).toEqual([]);
  });

  it("is the single-folder rule with one folder", () => {
    expect(expandFolderPatterns("./src", "", [folders[0]!]).folders[0]!.includes).toEqual(expandSearchPatterns("./src", "/w/app"));
  });
});
