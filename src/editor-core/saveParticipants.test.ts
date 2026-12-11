import { describe, expect, it } from "vitest";
import { applyToLines, insertFinalNewline, trimFinalNewlines, trimTrailingWhitespace } from "./saveParticipants";

const lines = (text: string) => text.split("\n");
const run = (text: string, edits: (l: string[]) => ReturnType<typeof trimTrailingWhitespace>) => {
  const l = lines(text);
  return applyToLines(l, edits(l));
};

describe("trimTrailingWhitespace", () => {
  it("removes spaces and tabs at line ends", () => {
    expect(run("a  \nb\t\n  c \t", (l) => trimTrailingWhitespace(l))).toBe("a\nb\n  c");
  });

  it("leaves the lines it is told to keep", () => {
    expect(run("a  \nb  ", (l) => trimTrailingWhitespace(l, new Set([2])))).toBe("a\nb  ");
  });
});

describe("insertFinalNewline", () => {
  it("adds one when the last line has text", () => {
    expect(run("a\nb", (l) => insertFinalNewline(l, "\n"))).toBe("a\nb\n");
  });

  it("adds none to an empty document or after a blank line", () => {
    expect(run("", (l) => insertFinalNewline(l, "\n"))).toBe("");
    expect(run("a\n", (l) => insertFinalNewline(l, "\n"))).toBe("a\n");
    expect(run("a\n  ", (l) => insertFinalNewline(l, "\n"))).toBe("a\n  ");
  });
});

describe("trimFinalNewlines", () => {
  it("keeps one line break", () => {
    expect(run("a\n\n\n", (l) => trimFinalNewlines(l))).toBe("a\n");
    expect(run("a\n", (l) => trimFinalNewlines(l))).toBe("a\n");
    expect(run("a", (l) => trimFinalNewlines(l))).toBe("a");
  });

  it("removes blank lines with whitespace too", () => {
    expect(run("a\n  \n\t\n", (l) => trimFinalNewlines(l))).toBe("a\n");
  });

  it("does not touch lines up to the cursor", () => {
    expect(run("a\n\n\n\n", (l) => trimFinalNewlines(l, 3))).toBe("a\n\n\n");
  });

  it("empties a document of blank lines to one line", () => {
    expect(run("\n\n", (l) => trimFinalNewlines(l))).toBe("");
  });
});
