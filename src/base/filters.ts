// Fuzzy matching for pickers: returns a score (higher is better) and the
// ranges of `target` to highlight, or undefined when `query` does not match.
//
// - Several words ("tog side") must each match, in any order.
// - A single word prefers a contiguous match (best at the start or at a word
//   start), then initials ("tpsb" → Toggle Primary Side Bar), then the
//   letters in order anywhere.

export type Range = [start: number, end: number];

export interface Match {
  score: number;
  ranges: Range[];
}

const isWordStart = (text: string, i: number) =>
  i === 0 ||
  /[\s\-_./\\:()[\]]/.test(text[i - 1]) ||
  (/[a-z]/.test(text[i - 1]) && /[A-Z]/.test(text[i]));

export function fuzzyMatch(query: string, target: string): Match | undefined {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { score: 0, ranges: [] };
  if (words.length === 1) return matchWord(words[0], target);
  let score = 0;
  const ranges: Range[] = [];
  for (const word of words) {
    const match = matchWord(word, target);
    if (!match) return undefined;
    score += match.score;
    ranges.push(...match.ranges);
  }
  return { score, ranges: mergeRanges(ranges) };
}

function matchWord(word: string, target: string): Match | undefined {
  const lowerWord = word.toLowerCase();
  const lowerTarget = target.toLowerCase();

  // Contiguous: prefer a word start, then the earliest position.
  let best: number | undefined;
  for (let i = lowerTarget.indexOf(lowerWord); i !== -1; i = lowerTarget.indexOf(lowerWord, i + 1)) {
    if (isWordStart(target, i)) {
      best = i;
      break;
    }
    best ??= i;
  }
  if (best !== undefined) {
    let score = 1000 - best - (target.length - word.length) / 100;
    if (best === 0) score += 500;
    else if (isWordStart(target, best)) score += 250;
    if (target.length === word.length) score += 100;
    return { score, ranges: [[best, best + word.length]] };
  }

  // Initials: every letter at a word start, in order.
  const initials: number[] = [];
  let next = 0;
  for (let i = 0; i < target.length && next < lowerWord.length; i++) {
    if (isWordStart(target, i) && lowerTarget[i] === lowerWord[next]) {
      initials.push(i);
      next++;
    }
  }
  if (next === lowerWord.length) {
    return { score: 400 - initials[initials.length - 1] / 10, ranges: toRanges(initials) };
  }

  // Letters in order anywhere; fewer gaps score higher.
  const positions: number[] = [];
  next = 0;
  for (let i = 0; i < lowerTarget.length && next < lowerWord.length; i++) {
    if (lowerTarget[i] === lowerWord[next]) {
      positions.push(i);
      next++;
    }
  }
  if (next < lowerWord.length) return undefined;
  const gaps = positions[positions.length - 1] - positions[0] - (positions.length - 1);
  return { score: 100 - gaps, ranges: toRanges(positions) };
}

function toRanges(positions: number[]): Range[] {
  const ranges: Range[] = [];
  for (const p of positions) {
    const last = ranges[ranges.length - 1];
    if (last && last[1] === p) last[1] = p + 1;
    else ranges.push([p, p + 1]);
  }
  return ranges;
}

export function mergeRanges(ranges: Range[]): Range[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: Range[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  return merged;
}
