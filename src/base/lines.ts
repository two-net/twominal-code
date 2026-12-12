// Texts as lines: what changed between two, taking one change over, and
// joining two sets of changes. Lines end with "\n" here; a file that is not
// there is `null`, which is not the same as an empty one.

export interface LineChange {
  /** 0-based first line in the original, and how many lines. */
  originalStart: number;
  originalLength: number;
  /** 0-based first line in the modified text, and how many lines. */
  modifiedStart: number;
  modifiedLength: number;
}

/**
 * The changed runs of lines between two texts (Myers' algorithm, after
 * trimming the common start and end). Past `maxCost` edits the middle is
 * reported as one change.
 */
export function diffLines(original: readonly string[], modified: readonly string[], maxCost = 4000): LineChange[] {
  let start = 0;
  while (start < original.length && start < modified.length && original[start] === modified[start]) start++;
  let endO = original.length;
  let endM = modified.length;
  while (endO > start && endM > start && original[endO - 1] === modified[endM - 1]) {
    endO--;
    endM--;
  }
  const a = original.slice(start, endO);
  const b = modified.slice(start, endM);
  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0 || b.length === 0) return [{ originalStart: start, originalLength: a.length, modifiedStart: start, modifiedLength: b.length }];
  const script = myers(a, b, maxCost);
  if (!script) return [{ originalStart: start, originalLength: a.length, modifiedStart: start, modifiedLength: b.length }];
  return script.map((c) => ({ ...c, originalStart: c.originalStart + start, modifiedStart: c.modifiedStart + start }));
}

/** Myers' O(ND) diff; undefined if it would take more than `maxCost` edits. */
function myers(a: readonly string[], b: readonly string[], maxCost: number): LineChange[] | undefined {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, maxCost);
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  /** `v` before each step, only the part the step can read: diagonals -d-1 to d+1. */
  const trace: Int32Array[] = [];
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
  }
  if (!found) return undefined;
  // Walk back through the trace, collecting the edits as runs.
  const edits: { o: number; m: number; kind: "del" | "ins" }[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d > 0; d--) {
    const vd = trace[d]!;
    const at = (k: number) => vd[k + d + 1]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
    }
    if (x === prevX) edits.push({ o: x, m: prevY, kind: "ins" });
    else edits.push({ o: prevX, m: y, kind: "del" });
    x = prevX;
    y = prevY;
  }
  edits.reverse();
  const changes: LineChange[] = [];
  for (const edit of edits) {
    const last = changes[changes.length - 1];
    const o = edit.o;
    const mm = edit.m;
    if (last && last.originalStart + last.originalLength === o && last.modifiedStart + last.modifiedLength === mm) {
      if (edit.kind === "del") last.originalLength++;
      else last.modifiedLength++;
    } else {
      changes.push({ originalStart: o, originalLength: edit.kind === "del" ? 1 : 0, modifiedStart: mm, modifiedLength: edit.kind === "ins" ? 1 : 0 });
    }
  }
  return changes;
}

/** The text of a file, or null for one that is not there. */
export type FileText = string | null;

/** The lines of a text. A line end at the end of it makes an empty last line, so that nothing is lost. */
export const linesOf = (text: FileText): string[] => (text === null ? [] : text.split("\n"));

/**
 * What turns `before` into `after`, as `git diff` writes it. Empty if there is
 * no difference. `path` is relative to the root, `from` the name it had.
 */
export function unifiedDiff(path: string, before: FileText, after: FileText, from = path, context = 3): string {
  if (before === after) return "";
  const unended = "\n\\ No newline at end of file";
  const lines = (text: FileText): string[] => {
    const all = text === null ? [] : text.split("\n");
    const last = all.pop();
    return last ? [...all, last + unended] : all;
  };
  const [a, b] = [lines(before), lines(after)];
  const out = [`--- ${before === null ? "/dev/null" : `a/${from}`}`, `+++ ${after === null ? "/dev/null" : `b/${path}`}`];
  const changes = diffLines(a, b);
  for (let first = 0, next = 0; first < changes.length; first = next) {
    // Changes whose context touches are in one hunk.
    for (next = first + 1; next < changes.length && changes[next].originalStart - (changes[next - 1].originalStart + changes[next - 1].originalLength) <= 2 * context; next++);
    const [start, last] = [changes[first], changes[next - 1]];
    const lead = Math.min(context, start.originalStart);
    const endA = Math.min(a.length, last.originalStart + last.originalLength + context);
    const trail = endA - (last.originalStart + last.originalLength);
    const lengthA = endA - start.originalStart + lead;
    const lengthB = last.modifiedStart + last.modifiedLength + trail - start.modifiedStart + lead;
    // Of nothing, the line before it is named.
    const range = (at: number, length: number) => `${length ? at - lead + 1 : at - lead},${length}`;
    out.push(`@@ -${range(start.originalStart, lengthA)} +${range(start.modifiedStart, lengthB)} @@`);
    let at = start.originalStart - lead;
    for (const change of changes.slice(first, next)) {
      for (; at < change.originalStart; at++) out.push(` ${a[at]}`);
      for (const line of a.slice(at, (at += change.originalLength))) out.push(`-${line}`);
      for (const line of b.slice(change.modifiedStart, change.modifiedStart + change.modifiedLength)) out.push(`+${line}`);
    }
    for (; at < endA; at++) out.push(` ${a[at]}`);
  }
  return `${out.join("\n")}\n`;
}

/** A run of lines that differs, with the lines. */
export interface Hunk extends LineChange {
  removed: string[];
  added: string[];
}

/** What turns `before` into `after`. A file that comes or goes is one hunk. */
export function hunksOf(before: FileText, after: FileText): Hunk[] {
  if (before === after) return [];
  const a = linesOf(before);
  const b = linesOf(after);
  return diffLines(a, b).map((change) => ({
    ...change,
    removed: a.slice(change.originalStart, change.originalStart + change.originalLength),
    added: b.slice(change.modifiedStart, change.modifiedStart + change.modifiedLength),
  }));
}

function splice(text: FileText, start: number, length: number, lines: readonly string[]): string {
  const all = linesOf(text);
  return [...all.slice(0, start), ...lines, ...all.slice(start + length)].join("\n");
}

/** `before` with one of its hunks to `after` taken over. */
export function applyHunk(before: FileText, after: FileText, hunk: Hunk): FileText {
  // The one hunk of a file that comes or goes is all of it.
  return before === null || after === null ? after : splice(before, hunk.originalStart, hunk.originalLength, hunk.added);
}

/** `after` with one of its hunks from `before` taken back. */
export function revertHunk(before: FileText, after: FileText, hunk: Hunk): FileText {
  return before === null || after === null ? before : splice(after, hunk.modifiedStart, hunk.modifiedLength, hunk.removed);
}

/**
 * Whether two changes of the same text get in each other's way: they share a
 * line, or put lines in the same place. Side by side they do not.
 */
function collide(a: LineChange, b: LineChange): boolean {
  const aEnd = a.originalStart + a.originalLength;
  const bEnd = b.originalStart + b.originalLength;
  if (a.originalLength === 0 && b.originalLength === 0) return a.originalStart === b.originalStart;
  // Lines put between two lines of the other change are in it, too.
  return a.originalStart < bEnd && b.originalStart < aEnd;
}

const sameLines = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((line, index) => line === b[index]);

/**
 * `ours` with what changed from `base` to `theirs`. Where both changed the
 * same lines in different ways, ours stay, and it counts as a conflict.
 */
export function merge3(base: FileText, ours: FileText, theirs: FileText): { text: FileText; conflicts: number } {
  if (base === theirs || ours === theirs) return { text: ours, conflicts: 0 };
  if (base === ours) return { text: theirs, conflicts: 0 };
  if (base === null || ours === null || theirs === null) return { text: ours, conflicts: 1 };
  const mine = hunksOf(base, ours);
  const result = linesOf(ours);
  let conflicts = 0;
  // From the end, so that the places of those still to come stay right.
  for (const change of hunksOf(base, theirs).reverse()) {
    const against = mine.filter((other) => collide(change, other));
    if (against.length) {
      const [other] = against;
      const same = against.length === 1 && other.originalStart === change.originalStart && other.originalLength === change.originalLength && sameLines(other.added, change.added);
      if (!same) conflicts++;
      continue;
    }
    let shift = 0;
    for (const other of mine) if (other.originalStart + other.originalLength <= change.originalStart) shift += other.modifiedLength - other.originalLength;
    result.splice(change.originalStart + shift, change.originalLength, ...change.added);
  }
  return { text: result.join("\n"), conflicts };
}
