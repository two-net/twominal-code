import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { removeFolderNow } from "../temporary.node";
import { unifiedDiff, type FileText } from "./lines";

it("writes a diff as Git does", () => {
  const before = Array.from({ length: 12 }, (_, i) => `${i + 1}\n`).join("");
  const after = before.replace("2\n", "two\n").replace("11\n", "").replace("12\n", "12");
  expect(unifiedDiff("a.txt", before, after, "old.txt", 1)).toBe(
    "--- a/old.txt\n+++ b/a.txt\n@@ -1,3 +1,3 @@\n 1\n-2\n+two\n 3\n@@ -10,3 +10,2 @@\n 10\n-11\n-12\n+12\n\\ No newline at end of file\n",
  );
  expect(unifiedDiff("a.txt", null, "new\n")).toBe("--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1,1 @@\n+new\n");
  expect(unifiedDiff("a.txt", "old\n", null)).toBe("--- a/a.txt\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-old\n");
  expect(unifiedDiff("a.txt", "same", "same")).toBe("");
});

it("can be applied by Git, whatever changed", () => {
  const folder = mkdtempSync(join(tmpdir(), "diff-"));
  try {
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    const text = (): string => {
      const lines = Array.from({ length: random(40) }, () => "abcde"[random(5)]);
      return lines.length ? lines.join("\n") + (random(3) ? "\n" : "") : "";
    };
    /** Like the other, with some lines changed. */
    const changed = (from: string): string => from.split("\n").flatMap((line) => (random(8) ? [line] : random(2) ? [] : [line, "new"])).join("\n");
    const files = Array.from({ length: 300 }, (_, i): { name: string; before: FileText; after: FileText } => {
      const before = text();
      return { name: `f${i}`, before: random(10) ? before : null, after: random(10) ? changed(before) : null };
    }).filter(({ before, after }) => before !== after && (before ?? after) !== "" && (after ?? before) !== "");
    for (const { name, before } of files) if (before !== null) writeFileSync(join(folder, name), before);
    const diff = files.map(({ name, before, after }) => unifiedDiff(name, before, after)).join("");
    writeFileSync(join(folder, "changes.diff"), diff);
    execFileSync("git", ["-c", "core.autocrlf=false", "apply", "--whitespace=nowarn", "changes.diff"], { cwd: folder, stdio: "pipe" });
    for (const { name, after } of files) expect([name, existsSync(join(folder, name)) ? readFileSync(join(folder, name), "utf8") : null]).toEqual([name, after]);
    expect(files.length).toBeGreaterThan(200);
  } finally {
    removeFolderNow(folder);
  }
});
