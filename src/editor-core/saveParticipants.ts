// What happens to a document as it is saved (VS Code's save participants):
// trimming trailing whitespace, inserting or trimming final newlines, and
// formatting. The text rules are pure functions of the document's lines, so
// they are tested without an editor; `textFile.ts` applies them as one
// undoable edit.

export interface IRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export interface TextEdit {
  range: IRange;
  text: string;
}

/**
 * Deletes trailing spaces and tabs. Lines in `keep` (1-based) are left
 * alone: on an automatic save, the lines with a cursor, so typing is not
 * disturbed.
 */
export function trimTrailingWhitespace(lines: readonly string[], keep: ReadonlySet<number> = new Set()): TextEdit[] {
  const edits: TextEdit[] = [];
  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    if (keep.has(lineNumber)) return;
    const trimmed = line.replace(/[ \t]+$/, "");
    if (trimmed.length === line.length) return;
    edits.push({
      range: { startLineNumber: lineNumber, startColumn: trimmed.length + 1, endLineNumber: lineNumber, endColumn: line.length + 1 },
      text: "",
    });
  });
  return edits;
}

/** Adds a line break at the end unless the last line is empty or blank. */
export function insertFinalNewline(lines: readonly string[], eol: string): TextEdit[] {
  const last = lines[lines.length - 1] ?? "";
  if (last.trim().length === 0) return [];
  const lineNumber = lines.length;
  const column = last.length + 1;
  return [{ range: { startLineNumber: lineNumber, startColumn: column, endLineNumber: lineNumber, endColumn: column }, text: eol }];
}

/**
 * Removes blank lines at the end, keeping one line break. Lines up to
 * `keepThrough` (a cursor line, on automatic saves) stay.
 */
export function trimFinalNewlines(lines: readonly string[], keepThrough = 0): TextEdit[] {
  if (lines.length <= 1) return [];
  let lastNonBlank = lines.length;
  while (lastNonBlank > 0 && lines[lastNonBlank - 1].trim().length === 0) lastNonBlank--;
  const deleteFrom = Math.max(lastNonBlank + 1, keepThrough + 1);
  if (deleteFrom > lines.length) return [];
  const lastLine = lines.length;
  const endColumn = lines[lastLine - 1].length + 1;
  // Nothing to delete: the last line is the first blank one, and empty.
  if (deleteFrom === lastLine && endColumn === 1) return [];
  return [
    {
      range: { startLineNumber: deleteFrom, startColumn: 1, endLineNumber: lastLine, endColumn },
      text: "",
    },
  ];
}

/** Applies edits to lines, for tests and previews. Edits must not overlap. */
export function applyToLines(lines: readonly string[], edits: readonly TextEdit[], eol = "\n"): string {
  const text = lines.join(eol);
  const offsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    offsets.push(offset);
    offset += line.length + eol.length;
  }
  const at = (lineNumber: number, column: number) => offsets[lineNumber - 1] + column - 1;
  const sorted = [...edits].sort((a, b) => at(b.range.startLineNumber, b.range.startColumn) - at(a.range.startLineNumber, a.range.startColumn));
  let result = text;
  for (const edit of sorted) {
    const start = at(edit.range.startLineNumber, edit.range.startColumn);
    const end = at(edit.range.endLineNumber, edit.range.endColumn);
    result = result.slice(0, start) + edit.text + result.slice(end);
  }
  return result;
}
