import { describe, expect, it } from "vitest";
import { contributeMatcher, contributePattern, LineSplitter, NAMED_MATCHERS, parseMatcher, ProblemCollector, Severity, stripAnsi, type MarkerData, type MarkerSink, type ProblemMatcher } from "./problemMatcher";

/** A marker store like the app's: markers by owner and file. */
function sink(existing: Record<string, Record<string, MarkerData[]>> = {}, open: string[] = [], files: string[] = []) {
  const store = new Map<string, Map<string, MarkerData[]>>(Object.entries(existing).map(([o, f]) => [o, new Map(Object.entries(f))]));
  const s: MarkerSink & { store: typeof store; get(owner: string): Record<string, MarkerData[]> } = {
    store,
    markedPaths: (owner) => [...(store.get(owner)?.keys() ?? [])],
    set(owner, path, markers) {
      const m = store.get(owner) ?? new Map();
      store.set(owner, m);
      if (markers.length) m.set(path, markers);
      else m.delete(path);
    },
    isOpen: (path) => open.includes(path),
    exists: async (path) => files.includes(path),
    get: (owner) => Object.fromEntries(store.get(owner) ?? []),
  };
  return s;
}

const withPrefix = (m: ProblemMatcher, prefix: string): ProblemMatcher => ({ ...m, filePrefix: prefix });

async function run(matcher: ProblemMatcher, lines: string[], s = sink()) {
  const c = new ProblemCollector([matcher], s);
  for (const l of lines) c.processLine(l);
  await c.done();
  return s;
}

describe("problem matchers (WB-14)", () => {
  it("$tsc reads tsc's two formats, relative to the cwd", async () => {
    const s = await run(withPrefix(NAMED_MATCHERS.tsc!, "/w/app"), [
      "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      "src/b.ts:10:2 - warning TS6133: 'x' is declared but its value is never read.",
      "Found 2 errors.",
    ]);
    const all = s.get("typescript");
    expect(Object.keys(all)).toEqual(["/w/app/src/a.ts", "/w/app/src/b.ts"]);
    expect(all["/w/app/src/a.ts"]).toEqual([
      { severity: Severity.Error, message: "Type 'string' is not assignable to type 'number'.", code: "2322", source: "ts", startLineNumber: 3, startColumn: 7, endLineNumber: 3, endColumn: 7 },
    ]);
    expect(all["/w/app/src/b.ts"]![0]!.severity).toBe(Severity.Warning);
  });

  it("a new run replaces the last one's problems and clears fixed files", async () => {
    const s = sink({ typescript: { "/w/old.ts": [{ severity: 8, message: "old", startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }] } });
    await run(withPrefix(NAMED_MATCHERS.tsc!, "/w"), ["new.ts(1,1): error TS1: broken"], s);
    expect(Object.keys(s.get("typescript"))).toEqual(["/w/new.ts"]);
  });

  it("multi-line patterns with a loop (eslint-stylish)", async () => {
    const s = await run(NAMED_MATCHERS["eslint-stylish"]!, ["/w/src/a.js", "  1:10  error  'x' is not defined  no-undef", "  4:1   warning  Unexpected console statement  no-console", "", "✖ 2 problems"]);
    const markers = s.get("eslint")["/w/src/a.js"]!;
    expect(markers.map((m) => [m.startLineNumber, m.startColumn, m.severity, m.message, m.code])).toEqual([
      [1, 10, Severity.Error, "'x' is not defined", "no-undef"],
      [4, 1, Severity.Warning, "Unexpected console statement", "no-console"],
    ]);
  });

  it("custom matchers from tasks.json, with defaults and a base", async () => {
    const reports: string[] = [];
    const custom = parseMatcher(
      {
        owner: "cc",
        fileLocation: ["relative", "/w/c"],
        pattern: { regexp: "^(.*):(\\d+):(\\d+):\\s+(warning|error):\\s+(.*)$", file: 1, line: 2, column: 3, severity: 4, message: 5 },
      },
      (m) => reports.push(m),
    )!;
    expect(reports).toEqual([]);
    const s = await run(custom, ["main.c:5:3: error: expected ';'", "util.c:1:1: warning: unused"]);
    expect(s.get("cc")["/w/c/main.c"]![0]).toMatchObject({ startLineNumber: 5, startColumn: 3, severity: Severity.Error, message: "expected ';'" });
    expect(s.get("cc")["/w/c/util.c"]![0]!.severity).toBe(Severity.Warning);

    // The defaults: file 1, line 2, column 3, message 0 (the whole line).
    const defaults = parseMatcher({ owner: "d", fileLocation: "absolute", pattern: { regexp: "^(\\S+):(\\d+):(\\d+)" } })!;
    const d = await run(defaults, ["/x.txt:2:4 oops"]);
    expect(d.get("d")["/x.txt"]![0]).toMatchObject({ startLineNumber: 2, startColumn: 4, message: "/x.txt:2:4" });

    const based = parseMatcher({ base: "$tsc", fileLocation: ["relative", "/base"] })!;
    expect(based.owner).toBe("typescript");
    expect(based.filePrefix).toBe("/base");

    expect(parseMatcher({ owner: "bad", pattern: { regexp: "(" } }, (m) => reports.push(m))).toBeUndefined();
    expect(reports[0]).toContain("not a valid regular expression");
    expect(parseMatcher("$nope", (m) => reports.push(m))).toBeUndefined();
  });

  it("whole-file problems, a location group and severity letters", async () => {
    const m = parseMatcher({ owner: "f", fileLocation: "absolute", pattern: { regexp: "^(\\S+): (.*)$", kind: "file", file: 1, message: 2 } })!;
    const s = await run(m, ["/a.txt: file is empty"]);
    expect(s.get("f")["/a.txt"]![0]).toMatchObject({ startLineNumber: 1, startColumn: 1, message: "file is empty" });
    const ms = await run(NAMED_MATCHERS.msCompile!, ["C:/src/x.cpp(10,5,10,9): error C2065: 'y': undeclared identifier"]);
    expect(Object.values(ms.get("msCompile"))[0]![0]).toMatchObject({ startLineNumber: 10, startColumn: 5, endLineNumber: 10, endColumn: 9, code: "C2065" });
    const jshint = await run(NAMED_MATCHERS.jshint!, ["/j.js: line 3, col 9, Missing semicolon. (W033)"]);
    expect(jshint.get("jshint")["/j.js"]![0]).toMatchObject({ severity: Severity.Warning, code: "033" });
  });

  it("applyTo and autoDetect", async () => {
    const closedOnly = withPrefix(NAMED_MATCHERS.tsc!, "/w");
    const s = await run(closedOnly, ["open.ts(1,1): error TS1: a", "shut.ts(1,1): error TS1: b"], sink({}, ["/w/open.ts"]));
    expect(Object.keys(s.get("typescript"))).toEqual(["/w/shut.ts"]);
    const auto = parseMatcher({ owner: "a", fileLocation: ["autoDetect", "/w"], pattern: { regexp: "^(\\S+):(\\d+): (.*)$", file: 1, line: 2, message: 3 } })!;
    const a = await run(auto, ["here.ts:1: x", "/abs/there.ts:2: y"], sink({}, [], ["/w/here.ts"]));
    expect(Object.keys(a.get("a")).sort()).toEqual(["/abs/there.ts", "/w/here.ts"]);
  });

  it("background matchers report per cycle ($tsc-watch)", async () => {
    const s = sink();
    const c = new ProblemCollector([withPrefix(NAMED_MATCHERS["tsc-watch"]!, "/w")], s);
    const events: string[] = [];
    c.onBackgroundBegin = () => events.push("begin");
    c.onBackgroundEnd = (n) => events.push(`end ${n}`);
    c.aboutToStart();
    const lines = (...l: string[]) => l.forEach((x) => c.processLine(x));
    lines("[12:00:00 PM] Starting compilation in watch mode...", "a.ts(1,1): error TS1: one", "b.ts(2,1): error TS1: two", "[12:00:01 PM] Found 2 errors. Watching for file changes.");
    await new Promise((r) => setTimeout(r, 0));
    await c["tail"];
    expect(Object.keys(s.get("typescript")).sort()).toEqual(["/w/a.ts", "/w/b.ts"]);
    expect(events).toEqual(["begin", "end 2"]);
    // A file change: b is fixed.
    lines("[12:00:05 PM] File change detected. Starting incremental compilation...", "a.ts(1,1): error TS1: one", "[12:00:06 PM] Found 1 error. Watching for file changes.");
    await c["tail"];
    expect(Object.keys(s.get("typescript"))).toEqual(["/w/a.ts"]);
    expect(events).toEqual(["begin", "end 2", "begin", "end 1"]);
  });
});

describe("matchers of extensions (EXT-5)", () => {
  it("are there by name, over those of the app, until they go", () => {
    const issues: string[] = [];
    const report = (text: string) => issues.push(text);
    const pattern = contributePattern({ name: "rustc", patterns: [{ regexp: "^(error): (.*)$", severity: 1, message: 2 }, { regexp: "^ --> (.*):(\\d+):(\\d+)$", file: 1, line: 2, column: 3 }] }, report)!;
    const matcher = contributeMatcher({ name: "rustc", owner: "rustc", fileLocation: ["autoDetect", "${workspaceRoot}"], pattern: "$rustc" }, report)!;
    expect(parseMatcher("$rustc")).toMatchObject({ owner: "rustc", label: "rustc", fileLocation: "autoDetect", pattern: [{ severity: 1 }, { character: 3 }] });
    expect(parseMatcher({ base: "$rustc", owner: "mine" })).toMatchObject({ owner: "mine", fileLocation: "autoDetect" });
    const other = contributeMatcher({ name: "tsc", label: "Other", owner: "x", pattern: "$tsc" }, report)!;
    expect(parseMatcher("$tsc")).toMatchObject({ owner: "x", label: "Other" });
    for (const one of [other, matcher, pattern]) one.dispose();
    expect(parseMatcher("$tsc")).toMatchObject({ owner: "typescript" });
    expect(parseMatcher("$rustc")).toBeUndefined();
    expect(parseMatcher("$constructor")).toBeUndefined();
    expect(issues).toEqual([]);
    expect(contributeMatcher({ owner: "x", pattern: "$tsc" }, report)).toBeUndefined();
    expect(contributePattern({ name: "bad", regexp: "(" }, report)).toBeUndefined();
    expect(issues[0]).toBe("A problem matcher needs a name.");
    expect(issues).toHaveLength(2);
  });
});

describe("terminal output", () => {
  it("strips escape sequences and splits lines", () => {
    expect(stripAnsi("\x1b[31merror\x1b[0m: \x1b]0;title\x07x")).toBe("error: x");
    const split = new LineSplitter();
    expect(split.push("one\r\ntw")).toEqual(["one"]);
    expect(split.push("o\nprogress 10%\rprogress 100%\n")).toEqual(["two", "progress 100%"]);
    expect(split.push("last")).toEqual([]);
    expect(split.flush()).toEqual(["last"]);
  });
});
