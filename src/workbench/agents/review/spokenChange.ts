// What is said of a change in a text, and the change as text, for those who
// cannot see it drawn (SRS ACC-3).

import type { Hunk } from "../../../base/lines";

const linesText = (count: number) => (count === 1 ? "1 line" : `${count} lines`);
export const spokenCounts = ({ added, removed }: { added: number; removed: number }) => `${linesText(added)} added, ${linesText(removed)} removed`;

/** `line`: the first one, in the text that is in the editor. */
export const spokenChange = ({ added, removed }: { added: readonly string[]; removed: readonly string[] }, index: number, count: number, line: number) =>
  `Change ${index + 1} of ${count}, line ${line}: ${spokenCounts({ added: added.length, removed: removed.length })}`;

/** All changes, one under the other, with their lines. */
export function changesAsText(hunks: readonly Hunk[], lineOf: (hunk: Hunk) => number): string {
  const part = (title: string, lines: readonly string[]) => (lines.length ? [title, ...lines] : []);
  return hunks.map((hunk, i) => [spokenChange(hunk, i, hunks.length, lineOf(hunk)), ...part("Removed:", hunk.removed), ...part("Added:", hunk.added), ""].join("\n")).join("\n");
}
