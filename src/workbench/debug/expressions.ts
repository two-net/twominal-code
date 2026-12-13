// What a line of text names that the debugger can show the value of
// (SRS WB-13), and how values stand beside it.

import type { InlineValue } from "../../editor-core/languageFeatures";

/** How much of a line's values is shown. */
const MAX_LINE = 150;
const NAME = /[\p{L}_$][\p{L}\p{N}_$]*/gu;

/** The expression under the mouse, as VS Code finds it: a.b.c up to the hovered part. */
export function expressionAt(lineText: string, column: number): { expression: string; start: number; end: number } | undefined {
  const pattern = /(?:[A-Za-z_$][\w$]*)(?:(?:\.|->|::)[A-Za-z_$][\w$]*|\[[^\]]*\])*/g;
  for (let match = pattern.exec(lineText); match; match = pattern.exec(lineText)) {
    const start = match.index + 1;
    const end = start + match[0].length;
    if (column < start || column > end) continue;
    // The hovered identifier's end.
    let stop = column - 1;
    while (stop < lineText.length && /[\w$]/.test(lineText[stop]!)) stop++;
    if (stop === column - 1 && !/[\w$]/.test(lineText[column - 2] ?? "")) return undefined;
    const expression = lineText.slice(match.index, Math.min(stop, match.index + match[0].length));
    return { expression, start, end: match.index + expression.length + 1 };
  }
  return undefined;
}

/** One line's values as one text. */
export function lineText(values: readonly { name?: string; text: string }[]): string {
  const all = values.map(({ name, text }) => (name === undefined ? text : `${name} = ${text}`)).join(", ").replace(/\s*\n\s*/g, " ");
  return all.length > MAX_LINE ? `${all.slice(0, MAX_LINE)}…` : all;
}

/** The variables that lines name, each once in a line. */
export function namedIn(text: string, line: number, variables: ReadonlyMap<string, string>): InlineValue[] {
  const seen = new Set<string>();
  const found: InlineValue[] = [];
  for (const { 0: name, index } of text.matchAll(NAME)) {
    // A field of something else has the same name by chance.
    if (seen.has(name) || !variables.has(name) || /[.>:]/.test(text[index - 1] ?? "")) continue;
    seen.add(name);
    found.push({ kind: "variable", name, caseSensitive: true, range: { startLineNumber: line, startColumn: index + 1, endLineNumber: line, endColumn: index + 1 + name.length } });
  }
  return found;
}
