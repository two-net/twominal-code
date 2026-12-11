import { describe, expect, it } from "vitest";
import { fuzzyMatch } from "./filters";

const rank = (query: string, targets: string[]) =>
  targets
    .map((t) => ({ t, m: fuzzyMatch(query, t) }))
    .filter((x) => x.m)
    .sort((a, b) => b.m!.score - a.m!.score)
    .map((x) => x.t);

describe("fuzzyMatch", () => {
  it("matches everything with an empty query", () => {
    expect(fuzzyMatch("", "anything")).toEqual({ score: 0, ranges: [] });
  });

  it("highlights a contiguous match", () => {
    expect(fuzzyMatch("side", "View: Toggle Side Bar")?.ranges).toEqual([[13, 17]]);
  });

  it("matches initials", () => {
    const match = fuzzyMatch("tsb", "Toggle Side Bar");
    expect(match?.ranges).toEqual([
      [0, 1],
      [7, 8],
      [12, 13],
    ]);
  });

  it("matches letters in order", () => {
    expect(fuzzyMatch("tgl", "Toggle")).toBeDefined();
    expect(fuzzyMatch("xyz", "Toggle")).toBeUndefined();
  });

  it("requires every word of a multi-word query", () => {
    expect(fuzzyMatch("side tog", "Toggle Side Bar")).toBeDefined();
    expect(fuzzyMatch("side panel", "Toggle Side Bar")).toBeUndefined();
  });

  it("ranks prefix and word-start matches first", () => {
    expect(rank("panel", ["Focus into Panel", "Toggle Panel", "Panel: Hide", "expanelled"])).toEqual([
      "Panel: Hide",
      "Toggle Panel",
      "Focus into Panel",
      "expanelled",
    ]);
  });

  it("treats camelCase humps as word starts", () => {
    expect(fuzzyMatch("wv", "workbenchView")?.ranges).toEqual([
      [0, 1],
      [9, 10],
    ]);
  });
});
