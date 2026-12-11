import { describe, expect, it } from "vitest";
import { applyToLines } from "./saveParticipants";
import { minimalLineEdit } from "./textEdits";

function check(before: string, after: string) {
  const oldLines = before.split("\n");
  const edit = minimalLineEdit(oldLines, after.split("\n"), "\n");
  expect(edit ? applyToLines(oldLines, [edit]) : before).toBe(after);
  return edit;
}

describe("minimalLineEdit", () => {
  it("does nothing for equal text", () => {
    expect(check("a\nb", "a\nb")).toBeUndefined();
  });

  it("replaces only the changed middle", () => {
    const edit = check("a\nb\nc\nd", "a\nB\nC\nd")!;
    expect(edit.range.startLineNumber).toBe(2);
    expect(edit.range.endLineNumber).toBe(3);
  });

  it("inserts and deletes lines anywhere", () => {
    check("a\nd", "a\nb\nc\nd");
    check("a\nb\nc\nd", "a\nd");
    check("a\nb", "a\nb\nc");
    check("a\nb\nc", "a\nb");
    check("b\nc", "a\nb\nc");
    check("a\nb\nc", "b\nc");
    check("", "x");
    check("x", "");
    check("a\n", "a\nb\n");
  });
});
