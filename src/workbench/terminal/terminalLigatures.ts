// Where a terminal's text has ligatures. xterm draws each cell on its own,
// so it has to be told which ones to draw together; which those are is up to
// the font. xterm's ligatures addon reads the font's file for this, which a
// web view cannot do, so runs of symbols are tried out (fontProbe.ts).
//
// xterm itself draws a ligature as single characters while the cursor is in
// it or a selection covers part of it, and copies from its own buffer.

/**
 * What programming fonts join: symbols, "www" and the x of a hexadecimal
 * number. Letters are not tried, or every word would be.
 */
const CANDIDATES = /[!-/:-@[-`{-~]{2,}|w{3}|0x[0-9a-fA-F]/g;

/** The most characters drawn as one. */
const LONGEST = 32;
/** The runs remembered, before starting over. */
const REMEMBERED = 5000;

/** Says which characters of a run change when the font draws them together. */
export type Probe = (run: string) => readonly boolean[];

/** The ligatures of one font with one set of features. */
export class LigatureFinder {
  private readonly known = new Map<string, readonly [number, number] | undefined>();

  constructor(private readonly probe: Probe) {}

  /**
   * The ranges of `text` to draw together, each at most `longest` characters.
   * New arrays every time: xterm turns them into columns in place.
   */
  ranges(text: string, longest: number): [number, number][] {
    const ranges: [number, number][] = [];
    for (const match of text.matchAll(CANDIDATES)) {
      const run = match[0];
      if (run.length > LONGEST) continue;
      const range = this.find(run);
      if (range && range[1] - range[0] <= longest) ranges.push([match.index + range[0], match.index + range[1]]);
    }
    return ranges;
  }

  private find(run: string): readonly [number, number] | undefined {
    if (this.known.has(run)) return this.known.get(run);
    if (this.known.size >= REMEMBERED) this.known.clear();
    const range = this.measure(run);
    this.known.set(run, range);
    return range;
  }

  /** The smallest part of a run that holds its ligatures: "=>" of "()=>{". */
  private measure(run: string): readonly [number, number] | undefined {
    const changed = this.probe(run);
    const start = changed.indexOf(true);
    if (start < 0) return undefined;
    const end = changed.lastIndexOf(true) + 1;
    if (start === 0 && end === run.length) return [start, end];
    // A font may join characters only for what is next to them, as the x in
    // "0xF": then the part looks different on its own, and the run stays whole.
    const alone = this.probe(run.slice(start, end));
    return alone.every((value, i) => value === changed[start + i]) ? [start, end] : [0, run.length];
  }
}

/**
 * How many characters can be drawn as one before they leave their cells.
 * Cells are whole pixels wide and the font's characters are not, so the
 * difference adds up along a ligature: a third of a cell is the most allowed.
 */
export function longestLigature(characterWidth: number, cellWidth: number): number {
  if (!(characterWidth > 0) || !(cellWidth > 0)) return 0;
  const drift = Math.abs(characterWidth - cellWidth);
  return Math.min(LONGEST, Math.floor(cellWidth / 3 / Math.max(drift, 1e-6)));
}
