// What Quick Open makes of what is typed, apart from the providers so it
// can be tested on its own.

import type { Range } from "../../base/filters";
import type { ExcludeSpec } from "../../platform/ipc";

export type GlobExpression = Record<string, boolean | { when?: string } | null | undefined>;

/** Splits "name:line:col" (or "name(line,col)") into the query and position. */
export function parseFileQuery(value: string): { query: string; line?: number; column?: number } {
  const match = /^(.*?)(?::(\d+)(?:[:,](\d+))?|\((\d+)(?:,\s*(\d+))?\))\s*$/.exec(value);
  if (!match || !match[1]) return { query: value };
  const line = Number(match[2] ?? match[4]);
  const column = match[3] ?? match[5];
  return { query: match[1], line, column: column ? Number(column) : undefined };
}

/** Splits highlight ranges of a relative path into its name and its folder. */
export function splitRanges(rel: string, ranges: readonly [number, number][]): { label: Range[]; description: Range[] } {
  const cut = rel.lastIndexOf("/") + 1;
  const label: Range[] = [];
  const description: Range[] = [];
  for (const [start, end] of ranges) {
    if (start >= cut) {
      label.push([start - cut, end - cut]);
      continue;
    }
    // The description is the folder, without the last "/".
    if (start < cut - 1) description.push([start, Math.min(end, cut - 1)]);
    if (end > cut) label.push([0, end - cut]);
  }
  return { label, description };
}

/** What ":" was given: a line, maybe a column; negative lines count from the end. */
export function parseLine(value: string, lineCount: number): { line: number; column?: number } | undefined {
  const match = /^\s*(-?\d+)\s*(?:[:,#]\s*(\d+))?\s*$/.exec(value);
  if (!match) return undefined;
  let line = Number(match[1]);
  // Negative lines count from the end, as in VS Code.
  if (line < 0) line = lineCount + line + 1;
  line = Math.max(1, Math.min(line, lineCount));
  return { line, column: match[2] ? Math.max(1, Number(match[2])) : undefined };
}

/** `files.exclude` and `search.exclude` together, as VS Code's file search uses them. */
export function excludeSpecs(...expressions: (GlobExpression | undefined)[]): ExcludeSpec[] {
  const specs = new Map<string, ExcludeSpec>();
  for (const expression of expressions) {
    for (const [pattern, value] of Object.entries(expression ?? {})) {
      if (value === true) specs.set(pattern, { pattern });
      else if (value && typeof value === "object" && typeof value.when === "string") specs.set(pattern, { pattern, when: value.when });
      // false turns off a pattern an earlier expression set.
      else specs.delete(pattern);
    }
  }
  return [...specs.values()];
}

