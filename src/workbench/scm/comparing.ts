// What the worker that compares files does, and what it is asked.

import { dirtyChanges, linesOf, type DirtyChange } from "./gitModel";

export type Question =
  /** What a file was. Without a text, the file is not followed any more. */
  | { file: number; original: string | undefined }
  /** What a file is now, as UTF-8. */
  | { file: number; id: number; text: Uint8Array };
export interface Answer {
  id: number;
  changes: DirtyChange[];
}

/** Answers questions about files, which it knows by number. */
export function comparer(): (question: Question) => Answer | undefined {
  const originals = new Map<number, string[]>();
  const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
  return (question) => {
    if ("text" in question) {
      const original = originals.get(question.file);
      return { id: question.id, changes: original ? dirtyChanges(original, linesOf(utf8.decode(question.text))) : [] };
    }
    if (question.original === undefined) originals.delete(question.file);
    else originals.set(question.file, linesOf(question.original));
    return undefined;
  };
}
