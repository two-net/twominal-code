import { describe, expect, it } from "vitest";
import { coveredLines, coverageTree, percentOf, percentText } from "./coverage";
import type { FileCoverage } from "./results";

const file = (covered: number, total: number) => ({ statements: [covered, total] }) as unknown as FileCoverage;

describe("coverage", () => {
  it("counts in the way that is asked for", () => {
    const counts = { statements: [8, 10], branches: [1, 4], declarations: [0, 0] } as Pick<FileCoverage, "statements" | "branches" | "declarations">;
    expect([percentOf(counts), percentOf(counts, "statement"), percentOf(counts, "minimum")]).toEqual([9 / 14, 0.8, 0.25]);
    expect([percentText(1), percentText(0.99999), percentText(1 / 3), percentText(0)]).toEqual(["100%", "99.99%", "33.33%", "0%"]);
  });

  it("puts files into folders, and folders with one folder into one", () => {
    const [src, top] = coverageTree([
      { path: "src/a/b/two.ts", file: file(1, 2) },
      { path: "src/a/b/one.ts", file: file(3, 4) },
      { path: "main.ts", file: file(1, 1) },
    ]);
    expect([src!.id, src!.name, src!.statements, src!.children.map(({ id }) => id)]).toEqual(["src/a/b/", "src/a/b", [4, 6], ["src/a/b/one.ts", "src/a/b/two.ts"]]);
    expect([top!.id, top!.children]).toEqual(["main.ts", []]);
    expect(coverageTree([])).toEqual([]);
  });

  it("says what a line was", () => {
    const lines = coveredLines([
      { kind: "declaration", name: "f", executed: 3, range: [0, 0, 4, 1] },
      { kind: "statement", executed: true, range: [1, 0, 1, 5], branches: [{ executed: 1, label: "if" }, { executed: 0, range: [2, 0, 2, 9] }] },
      { kind: "statement", executed: 2, range: [4, 0, 4, 5], branches: [{ executed: false }] },
    ]);
    expect(lines).toEqual([
      { line: 1, state: "covered", text: "`f` was run 3 times." },
      { line: 2, state: "covered", text: "This statement was run.  \nThe branch `if` was run 1 time." },
      { line: 3, state: "uncovered", text: "The branch 2 was not run." },
      { line: 5, state: "partial", text: "This statement was run 2 times.  \nThe branch 1 was not run." },
    ]);
  });
});
