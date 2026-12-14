// What is said of a change in a text, and the change as text, for those who
// cannot see it drawn (SRS ACC-3).

import { plural, t } from "../../../base/l10n";
import type { Hunk } from "../../../base/lines";

const linesText = (count: number) => (plural(count, "1 line", "{0} lines"));
export const spokenCounts = ({ added, removed }: { added: number; removed: number }) => t("{0} added, {1} removed", linesText(added), linesText(removed));

/** `line`: the first one, in the text that is in the editor. */
export const spokenChange = ({ added, removed }: { added: readonly string[]; removed: readonly string[] }, index: number, count: number, line: number) =>
  t("Change {0} of {1}, line {2}: {3}", index + 1, count, line, spokenCounts({ added: added.length, removed: removed.length }));

/** All changes, one under the other, with their lines. */
export function changesAsText(hunks: readonly Hunk[], lineOf: (hunk: Hunk) => number): string {
  const part = (title: string, lines: readonly string[]) => (lines.length ? [title, ...lines] : []);
  return hunks.map((hunk, i) => [spokenChange(hunk, i, hunks.length, lineOf(hunk)), ...part("Removed:", hunk.removed), ...part("Added:", hunk.added), ""].join("\n")).join("\n");
}
