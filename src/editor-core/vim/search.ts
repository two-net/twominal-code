// Finding a regular expression in a text, forwards or backwards from a place,
// the way Vim does: line by line, so that `\s` and `[^x]` do not run over the
// end of a line unless the pattern names `\n`.

import type { Pos } from "@replit/codemirror-vim-core";

export interface Lines {
  lineCount(): number;
  /** A line's text, from 0, without its end. */
  getLine(line: number): string;
}

export interface Match {
  from: Pos;
  to: Pos;
  match: RegExpExecArray;
}

const spansLines = (query: RegExp) => /\\n|\n/.test(query.source);

function globalCopy(query: RegExp): RegExp {
  return new RegExp(query.source, [...new Set(`${query.flags.replace("y", "")}gm`)].join(""));
}

/** Matches that start in `text` at or after `from`, in order, empty ones included. */
function* matchesIn(text: string, query: RegExp, from = 0): Generator<RegExpExecArray> {
  query.lastIndex = from;
  for (let m = query.exec(text); m; m = query.exec(text)) {
    const next = m[0] ? query.lastIndex : query.lastIndex + 1;
    yield m;
    if (next > text.length) return;
    query.lastIndex = next;
  }
}

/** The whole text with its lines' offsets, for patterns that name a line end. */
class WholeText {
  readonly text: string;
  private readonly starts: number[] = [];

  constructor(lines: Lines) {
    const all: string[] = [];
    let offset = 0;
    for (let i = 0; i < lines.lineCount(); i++) {
      const line = lines.getLine(i);
      all.push(line);
      this.starts.push(offset);
      offset += line.length + 1;
    }
    this.text = all.join("\n");
  }

  offset(pos: Pos): number {
    return Math.min(this.text.length, (this.starts[pos.line] ?? this.text.length) + pos.ch);
  }

  pos(offset: number): Pos {
    let low = 0;
    let high = this.starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return { line: low, ch: offset - this.starts[low] };
  }
}

/** Every match that starts between two lines, for highlighting. */
export function matchesBetween(lines: Lines, query: RegExp, firstLine: number, lastLine: number, limit: number): Match[] {
  const found: Match[] = [];
  const copy = globalCopy(query);
  if (spansLines(query)) {
    const whole = new WholeText(lines);
    for (const m of matchesIn(whole.text, copy, whole.offset({ line: firstLine, ch: 0 }))) {
      const from = whole.pos(m.index);
      if (from.line > lastLine || found.length >= limit) break;
      if (m[0]) found.push({ from, to: whole.pos(m.index + m[0].length), match: m });
    }
    return found;
  }
  for (let line = firstLine; line <= lastLine && found.length < limit; line++) {
    for (const m of matchesIn(lines.getLine(line), copy)) {
      if (m[0]) found.push({ from: { line, ch: m.index }, to: { line, ch: m.index + m[0].length }, match: m });
    }
  }
  return found;
}

/** The first match at or after `start`. */
function matchAfter(lines: Lines, query: RegExp, start: Pos): Match | undefined {
  if (spansLines(query)) {
    const whole = new WholeText(lines);
    for (const m of matchesIn(whole.text, query, whole.offset(start))) return { from: whole.pos(m.index), to: whole.pos(m.index + m[0].length), match: m };
    return undefined;
  }
  for (let line = start.line; line < lines.lineCount(); line++) {
    const text = lines.getLine(line);
    const from = line === start.line ? start.ch : 0;
    if (from > text.length) continue;
    for (const m of matchesIn(text, query, from)) return { from: { line, ch: m.index }, to: { line, ch: m.index + m[0].length }, match: m };
  }
  return undefined;
}

/** The last match that ends at or before `end`. */
function matchBefore(lines: Lines, query: RegExp, end: Pos): Match | undefined {
  let last: Match | undefined;
  if (spansLines(query)) {
    const whole = new WholeText(lines);
    const limit = whole.offset(end);
    for (const m of matchesIn(whole.text, query)) {
      if (m.index + m[0].length > limit) break;
      last = { from: whole.pos(m.index), to: whole.pos(m.index + m[0].length), match: m };
    }
    return last;
  }
  for (let line = Math.min(end.line, lines.lineCount() - 1); line >= 0 && !last; line--) {
    for (const m of matchesIn(lines.getLine(line), query)) {
      if (line === end.line && m.index + m[0].length > end.ch) break;
      // Nothing, right after something: `a*` behind the last `a`.
      if (!m[0] && last && last.to.ch === m.index) continue;
      last = { from: { line, ch: m.index }, to: { line, ch: m.index + m[0].length }, match: m };
    }
  }
  return last;
}

export interface SearchHost extends Lines {
  replace(text: string, from: Pos, to: Pos): void;
}

/** Goes from match to match. The engine steps it, and replaces as it goes. */
export class SearchCursor {
  private last: Match | undefined;
  private start: Pos;
  private readonly query: RegExp;

  constructor(
    private readonly host: SearchHost,
    query: RegExp,
    pos: Pos,
  ) {
    this.query = globalCopy(query);
    this.start = { line: pos.line, ch: pos.ch ?? Infinity };
  }

  find(back = false): RegExpExecArray | undefined {
    const { last } = this;
    // An empty match would be found again at its own place, so it is stepped over.
    const empty = !last?.match[0];
    if (back) this.last = matchBefore(this.host, this.query, !last ? this.start : empty ? this.before(last.from) : last.from);
    else this.last = matchAfter(this.host, this.query, !last ? this.start : empty ? { line: last.to.line, ch: last.to.ch + 1 } : last.to);
    return this.last?.match;
  }

  findNext = () => this.find(false);
  findPrevious = () => this.find(true);
  from = () => this.last?.from;
  to = () => this.last?.to;

  get match(): RegExpExecArray | null {
    return this.last?.match ?? null;
  }

  replace(text: string): void {
    if (!this.last) return;
    this.host.replace(text, this.last.from, this.last.to);
    const added = text.split("\n");
    const { from } = this.last;
    this.last.to = added.length === 1 ? { line: from.line, ch: from.ch + text.length } : { line: from.line + added.length - 1, ch: added[added.length - 1].length };
  }

  private before(pos: Pos): Pos {
    if (pos.ch > 0) return { line: pos.line, ch: pos.ch - 1 };
    return pos.line > 0 ? { line: pos.line - 1, ch: this.host.getLine(pos.line - 1).length } : { line: 0, ch: -1 };
  }
}
