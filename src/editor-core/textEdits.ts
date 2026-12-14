// One edit that turns old text into new text, touching only the lines that
// differ, so reloading a file from disk keeps cursors and undo history where
// the text did not change.

import type { monaco } from "./monaco";
import type { TextEdit } from "./saveParticipants";

export function minimalLineEdit(oldLines: readonly string[], newLines: readonly string[], eol: string): TextEdit | undefined {
  let start = 0;
  const shortest = Math.min(oldLines.length, newLines.length);
  while (start < shortest && oldLines[start] === newLines[start]) start++;
  if (start === oldLines.length && start === newLines.length) return undefined;
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd--;
    newEnd--;
  }
  const replacement = newLines.slice(start, newEnd + 1);
  if (oldEnd < start) {
    // Pure insertion before line `start + 1` (or at the end).
    if (start < oldLines.length) {
      return {
        range: { startLineNumber: start + 1, startColumn: 1, endLineNumber: start + 1, endColumn: 1 },
        text: replacement.map((l) => l + eol).join(""),
      };
    }
    const last = oldLines.length;
    const column = oldLines[last - 1].length + 1;
    return {
      range: { startLineNumber: last, startColumn: column, endLineNumber: last, endColumn: column },
      text: replacement.map((l) => eol + l).join(""),
    };
  }
  if (newEnd < start) {
    // Pure deletion of lines start+1 .. oldEnd+1, with their line breaks.
    if (oldEnd + 1 < oldLines.length) {
      return {
        range: { startLineNumber: start + 1, startColumn: 1, endLineNumber: oldEnd + 2, endColumn: 1 },
        text: "",
      };
    }
    const previous = start;
    return {
      range: {
        startLineNumber: previous,
        startColumn: oldLines[previous - 1].length + 1,
        endLineNumber: oldEnd + 1,
        endColumn: oldLines[oldEnd].length + 1,
      },
      text: "",
    };
  }
  return {
    range: { startLineNumber: start + 1, startColumn: 1, endLineNumber: oldEnd + 1, endColumn: oldLines[oldEnd].length + 1 },
    text: replacement.join(eol),
  };
}

/**
 * Gives a text other line ends, as a step of its own to undo. Monaco keeps
 * edits by their offsets in the text. In one step with other line ends these
 * are off by one for each line before, and undoing would garble the text.
 */
export function changeLineEnds(model: monaco.editor.ITextModel, eol: monaco.editor.EndOfLineSequence): void {
  model.pushStackElement();
  model.pushEOL(eol);
  model.pushStackElement();
}
