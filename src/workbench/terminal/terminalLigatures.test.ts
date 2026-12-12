import { describe, expect, it, vi } from "vitest";
import { LigatureFinder, longestLigature } from "./terminalLigatures";

/** A font that joins these, wherever they are in a run. */
function font(...ligatures: string[]) {
  return vi.fn((run: string) => {
    const cells = [...run].map(() => false);
    for (const ligature of ligatures) {
      for (let at = run.indexOf(ligature); at >= 0; at = run.indexOf(ligature, at + ligature.length)) cells.fill(true, at, at + ligature.length);
    }
    return cells;
  });
}

describe("ligatures in terminal text", () => {
  it("joins only the characters the font joins", () => {
    const finder = new LigatureFinder(font("=>", "!=="));
    expect(finder.ranges("const f = ()=>{ a !== b }", 32)).toEqual([
      [12, 14],
      [18, 21],
    ]);
    expect(new LigatureFinder(font()).ranges("a => b", 32)).toEqual([]);
  });

  it("tries symbols, www and hexadecimal numbers, not words or single characters", () => {
    const probe = font();
    new LigatureFinder(probe).ranges("office = https://www.a.b 0xFF {x}", 32);
    expect(probe.mock.calls.map(([run]) => run)).toEqual(["://", "www", "0xF"]);
  });

  it("keeps the whole run where a character changes only beside others", () => {
    // Fira Code's 0xF: the x is drawn as a multiplication sign, but not on its own.
    const finder = new LigatureFinder((run) => [...run].map((c) => c === "x" && run === "0xF"));
    expect(finder.ranges("0xF", 32)).toEqual([[0, 3]]);
  });

  it("asks once for each run, and gives new arrays each time", () => {
    const probe = font("=>");
    const finder = new LigatureFinder(probe);
    const first = finder.ranges("=> =>", 32);
    // xterm turns the ranges into columns in place.
    first[0][0] = first[0][1] = 99;
    expect(finder.ranges("=> =>", 32)).toEqual([
      [0, 2],
      [3, 5],
    ]);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("leaves what is longer than allowed in single characters", () => {
    const line = "-".repeat(12);
    const finder = new LigatureFinder((run) => [...run].map(() => true));
    expect(finder.ranges(line, 12)).toEqual([[0, 12]]);
    expect(finder.ranges(line, 11)).toEqual([]);
    expect(finder.ranges(`${line} =>`, 4)).toEqual([[13, 15]]);
    const probe = font("=");
    expect(new LigatureFinder(probe).ranges("=".repeat(80), 32)).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
  });
});

describe("how long a ligature may be", () => {
  it("keeps it within a third of a cell of its columns", () => {
    // Cascadia Code (0.586 of the size) in xterm's cells of whole device pixels.
    const at = (size: number, ratio: number) => longestLigature(size * 0.5859375, Math.floor(size * 0.5859375 * ratio) / ratio);
    expect(at(12, 2)).toBe(32);
    expect(at(14, 2)).toBe(13);
    expect(at(14, 1)).toBe(13);
    expect(at(13, 1)).toBe(3);
    for (const size of [11, 12, 13, 14, 15, 16]) {
      for (const ratio of [1, 2]) {
        const cell = Math.floor(size * 0.5859375 * ratio) / ratio;
        expect(at(size, ratio) * Math.abs(size * 0.5859375 - cell)).toBeLessThanOrEqual(cell / 3);
      }
    }
  });

  it("has no limit of its own in cells that fit, and joins nothing before they are measured", () => {
    expect(longestLigature(8, 8)).toBe(32);
    expect(longestLigature(8, 0)).toBe(0);
    expect(longestLigature(Number.NaN, 8)).toBe(0);
  });
});
