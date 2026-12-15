// The traceability matrix of SRS §7: every requirement that has to be met has
// a test, and docs/acceptance.md says which. How tests name requirements is
// there, under "What tests what".

import { describe, expect, it } from "vitest";
import { PROFILES as OFFERED } from "./agent-host/profiles";
import { matrix, nativeTestsIn, requirements, runs, scenariosOf, testsIn, unknown } from "../scripts/acceptance/matrix.mjs";
import { openOf, pageNow, PROFILES, status, STEPS, type Results } from "../scripts/acceptance/status.mjs";
import { textOf } from "./sources.node";

describe("the matrix", () => {
  it("has a test for every requirement that has to be met", () => {
    expect(matrix().filter(({ priority, tests }) => priority === "M" && !tests.length).map(({ id, text }) => `${id}: ${text}`)).toEqual([]);
  });

  it("reads all of the SRS", () => {
    const ids = requirements().map(({ id }) => id);
    expect(ids.length).toBe(textOf("SRS.md").match(/^\| [A-Z]+-\d+ \|.*\| [MSC] \|$/gm)!.length);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(130);
  });

  it("is of tests that name requirements there are", () => {
    expect(unknown()).toEqual([]);
  });

  it("is of runs that there are", () => {
    const { scripts } = JSON.parse(textOf("package.json")) as { scripts: Record<string, string> };
    for (const [script, scenarios] of Object.entries(runs())) {
      expect(scripts[script], script).toBe(`node scripts/${script}/run.mjs`);
      // One without a name is all that the script does.
      expect(scenariosOf(script), script).toEqual(expect.arrayContaining(Object.keys(scenarios).filter(Boolean)));
    }
  });

  it("is on the page as it is now: npm run accept -- --docs", () => {
    const page = textOf("docs/acceptance.md");
    expect(page).toBe(pageNow(page));
  });
});

describe("what counts as a test", () => {
  const typescript = (source: string) => testsIn({ name: "a.test.ts", source }).map(({ title, ids, some }) => [title, ids, some]);
  const rust = (source: string) => nativeTestsIn({ name: "a.rs", source }).map(({ title, ids, some }) => [title, ids, some]);

  it("is one that names a requirement in its title", () => {
    expect(typescript('describe("files (WB-5)", () => { it("are made", run); it.each([1])("are kept %s (WB-16, REL-1)", run); });')).toEqual([["files (WB-5)", ["WB-5"], false], ["are kept %s (WB-16, REL-1)", ["WB-16", "REL-1"], false]]);
    expect(rust("// WB-9, SEC-2\n#[test]\nfn stages() {}\n\n#[test]\nfn other() {}\n\n// WB-8\nfn helper() {}")).toEqual([["stages", ["WB-9", "SEC-2"], false]]);
  });

  it("is none that never runs, and a comment is none", () => {
    expect(typescript('it.skip("a (WB-5)", run); it.todo("b (WB-5)"); describe.skip("c", () => { it("d (WB-5)", run); }); // it("e (WB-5)")\nconst f = "g (WB-5)";')).toEqual([]);
    expect(rust("// WB-9\n#[test]\n#[ignore]\nfn stages() {}")).toEqual([]);
  });

  it("is marked if it runs only on some systems", () => {
    expect(typescript('it.skipIf(process.platform === "win32")("a (WB-5)", run); it.skipIf(!existsSync("x"))("b (WB-5)", run);')).toEqual([["a (WB-5)", ["WB-5"], true], ["b (WB-5)", ["WB-5"], false]]);
    expect(rust("// WB-9\n#[cfg(unix)]\n#[test]\nfn stages() {}")).toEqual([["stages", ["WB-9"], true]]);
  });
});

describe("what is open", () => {
  const steps = Object.fromEntries(Object.keys(STEPS).map((step) => [step, true]));
  const good = { version: "1.0.0", commit: "abcdef1", date: "2027-01-01" };
  const profiles = Object.fromEntries(Object.keys(PROFILES).map((id) => [id, { agent: id, version: "1", steps }]));
  const each = (result: object) => ({ darwin: { ...good, ...result }, win32: { ...good, ...result }, linux: { ...good, ...result } });
  const all = (): Results => ({ compat: { linux: { ...good, passed: 95 } }, agents: each({ profiles, lanes: { agents: ["a", "b"], passed: true } }), perf: each({ missed: [], scenarios: Object.keys(runs().perf!) }) });
  const open = (change: (kept: Results) => void = () => undefined, of = "1.0.0") => {
    const kept = structuredClone(all());
    change(kept);
    return openOf(status({ of, kept, rows: [] })).map((line) => line.replace(/^(\d)\. .*?\. (?=All systems|macOS|Windows|Linux)/, "$1 "));
  };

  it("is nothing if every run has a good result for this version", () => {
    expect(open()).toEqual([]);
    expect(open(undefined, "1.0.1")).toHaveLength(4);
  });

  it("is what a run missed, left out, or never was asked", () => {
    expect(open((kept) => void delete kept.perf!.linux)).toEqual(["5 Linux: not tried."]);
    expect(open((kept) => void (kept.perf!.win32!.missed = ["PERF-2"]))).toEqual(["5 Windows: PERF-2 missed."]);
    expect(open((kept) => void (kept.perf!.darwin!.scenarios = Object.keys(runs().perf!).filter((one) => one !== "idle")))).toEqual(["5 macOS: idle not measured."]);
    expect(open((kept) => void (kept.compat!.linux!.passed = 94))).toEqual(["2 All systems: only 94."]);
    expect(open((kept) => void (kept.agents!.darwin!.profiles = { ...profiles, gpt: { steps: { ...steps, signIn: false } }, grok: undefined }))).toEqual(["3 macOS: GPT, not shown: signed in; Grok not tried."]);
    expect(open((kept) => void (kept.agents!.linux!.lanes = { passed: false }))).toEqual(["4 Linux: not shown."]);
  });

  it("is asked of the profiles that the app offers", () => {
    expect(Object.entries(PROFILES)).toEqual(OFFERED.map(({ id, name }) => [id, name]));
  });

  it("is an M requirement without a test", () => {
    const [row] = matrix();
    expect(openOf(status({ of: "1.0.0", kept: all(), rows: [{ ...row!, priority: "M", tests: [] }] }))).toEqual([expect.stringContaining(`${row!.id} without a test`)]);
  });
});
