// Which cells of two versions of a notebook belong together, and what is
// different about them (SRS EXT-15).

import type { CellContent, Output } from "../../extension-host/protocol/notebooks";

export interface CellSide {
  cell: CellContent;
  /** Its place in its notebook. */
  index: number;
}
export interface CellChange {
  /** None: the cell is new. */
  before?: CellSide;
  /** None: it is gone. */
  after?: CellSide;
  source: boolean;
  outputs: boolean;
  metadata: boolean;
}
export const isChanged = ({ before, after, source, outputs, metadata }: CellChange): boolean => !before || !after || source || outputs || metadata;

/** Beyond that many comparisons, cells go together by their order alone. */
const LIMIT = 4_000_000;
/** How much of two texts has to be the same for one to be the other, changed. */
const ALIKE = 0.4;
/** That much of a text says enough. */
const LOOKED_AT = 2000;

const idOf = ({ metadata }: CellContent): unknown => metadata?.id;
const sameSource = (a: CellContent, b: CellContent) => a.kind === b.kind && a.language === b.language && a.text === b.text;
const belong = (a: CellContent, b: CellContent) => (idOf(a) !== undefined && idOf(a) === idOf(b)) || sameSource(a, b);

/** From 0 to 1: how many pairs of letters two texts share. */
export function likeness(a: string, b: string): number {
  if (a === b) return 1;
  const pairs = (text: string) => {
    const counts = new Map<string, number>();
    for (let i = 0; i < Math.min(text.length, LOOKED_AT) - 1; i++) counts.set(text.slice(i, i + 2), (counts.get(text.slice(i, i + 2)) ?? 0) + 1);
    return counts;
  };
  const [one, other] = [pairs(a), pairs(b)];
  let shared = 0;
  for (const [pair, count] of one) shared += Math.min(count, other.get(pair) ?? 0);
  const size = Math.min(a.length, LOOKED_AT) + Math.min(b.length, LOOKED_AT) - 2;
  return size > 0 ? (2 * shared) / size : 0;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a === b || (a.length === b.length && a.every((byte, i) => byte === b[i]));
}
/** Without their ids, which are made anew each time. */
function sameOutputs(a: readonly Output[], b: readonly Output[]): boolean {
  return a.length === b.length && a.every(({ items }, i) => items.length === b[i]!.items.length && items.every(({ mime, data }, k) => mime === b[i]!.items[k]!.mime && sameBytes(data, b[i]!.items[k]!.data)));
}

/** The longest list of pairs that go together, in their order. */
function anchors(before: readonly CellContent[], after: readonly CellContent[]): [number, number][] {
  let start = 0;
  while (start < before.length && start < after.length && belong(before[start]!, after[start]!)) start++;
  let end = 0;
  while (end < before.length - start && end < after.length - start && belong(before[before.length - 1 - end]!, after[after.length - 1 - end]!)) end++;
  const [rows, columns] = [before.length - start - end, after.length - start - end];
  const pairs: [number, number][] = [];
  for (let i = 0; i < start; i++) pairs.push([i, i]);
  if (rows * columns <= LIMIT) {
    const lengths = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1));
    for (let i = rows - 1; i >= 0; i--) {
      for (let k = columns - 1; k >= 0; k--) lengths[i]![k] = belong(before[start + i]!, after[start + k]!) ? lengths[i + 1]![k + 1]! + 1 : Math.max(lengths[i + 1]![k]!, lengths[i]![k + 1]!);
    }
    for (let i = 0, k = 0; i < rows && k < columns; ) {
      if (belong(before[start + i]!, after[start + k]!)) pairs.push([start + i++, start + k++]);
      else if (lengths[i + 1]![k]! >= lengths[i]![k + 1]!) i++;
      else k++;
    }
  }
  for (let i = end; i > 0; i--) pairs.push([before.length - i, after.length - i]);
  return pairs;
}

export function compareCells(before: readonly CellContent[], after: readonly CellContent[]): CellChange[] {
  const changes: CellChange[] = [];
  const gone = (index: number) => changes.push({ before: { cell: before[index]!, index }, source: true, outputs: before[index]!.outputs.length > 0, metadata: false });
  const came = (index: number) => changes.push({ after: { cell: after[index]!, index }, source: true, outputs: after[index]!.outputs.length > 0, metadata: false });
  const pair = (i: number, k: number) => {
    const [a, b] = [before[i]!, after[k]!];
    changes.push({ before: { cell: a, index: i }, after: { cell: b, index: k }, source: !sameSource(a, b), outputs: !sameOutputs(a.outputs, b.outputs), metadata: textOfMetadata(a) !== textOfMetadata(b) });
  };
  let [i, k] = [0, 0];
  for (const [nextI, nextK] of [...anchors(before, after), [before.length, after.length] as const]) {
    // Between two that belong together: those that are alike are the same one, changed.
    while (i < nextI) {
      let found = k;
      while (found < nextK && !(after[found]!.kind === before[i]!.kind && likeness(before[i]!.text, after[found]!.text) >= ALIKE)) found++;
      if (found >= nextK) gone(i++);
      else {
        while (k < found) came(k++);
        pair(i++, k++);
      }
    }
    while (k < nextK) came(k++);
    if (nextI < before.length && nextK < after.length) pair(i++, k++);
  }
  return changes;
}

/** Names in the order of the alphabet, as they may come in another one. */
export function textOfMetadata({ metadata }: CellContent): string {
  const sorted = (value: unknown): unknown => (Array.isArray(value) ? value.map(sorted) : typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, one]) => [key, sorted(one)])) : value);
  return JSON.stringify(sorted(metadata ?? {}), null, 2);
}
