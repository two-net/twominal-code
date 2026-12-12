// Finding the bracket that matches, for `%` and for text objects such as
// `i(`. Brackets in strings and comments are not counted from outside them,
// and the other way round.

import type { Pos } from "@replit/codemirror-vim-core";
import type { Lines } from "./search";

const PAIRS: Record<string, string> = { "(": ")", "[": "]", "{": "}", "<": ">" };
const MAX_LINES = 10_000;

export type TokenKind = "" | "string" | "comment";

export interface BracketHost extends Lines {
  /** What the character after `pos` is part of. */
  kindAt(pos: Pos): TokenKind;
}

export interface Bracket {
  pos: Pos;
  ch: string;
}

/**
 * The first bracket from `pos` on, of those in `kind` of text, that has no
 * partner on the way: an opening one going back (-1), a closing one going
 * forward (1).
 */
function unmatchedBracket(host: BracketHost, pos: Pos, direction: -1 | 1, brackets: RegExp, kind: TokenKind): Bracket | undefined {
  const openers = Object.keys(PAIRS);
  let depth = 0;
  const last = direction > 0 ? Math.min(host.lineCount() - 1, pos.line + MAX_LINES) : Math.max(0, pos.line - MAX_LINES);
  for (let line = pos.line; direction > 0 ? line <= last : line >= last; line += direction) {
    const text = host.getLine(line);
    const start = line !== pos.line ? (direction > 0 ? 0 : text.length - 1) : direction > 0 ? pos.ch : pos.ch - 1;
    for (let ch = start; ch >= 0 && ch < text.length; ch += direction) {
      const c = text[ch];
      if (!brackets.test(c) || host.kindAt({ line, ch }) !== kind) continue;
      const opens = openers.includes(c);
      if (opens === direction > 0) depth++;
      else if (depth === 0) return { pos: { line, ch }, ch: c };
      else depth--;
    }
  }
  return undefined;
}

/** The brackets around `pos`: in the string or comment it is in, or else around that. */
export function enclosingBrackets(host: BracketHost, pos: Pos, brackets: RegExp): { open: Bracket; close: Bracket } | undefined {
  for (const kind of new Set<TokenKind>([host.kindAt(pos), ""])) {
    const open = unmatchedBracket(host, pos, -1, brackets, kind);
    const close = open && unmatchedBracket(host, pos, 1, brackets, kind);
    if (close) return { open, close };
  }
  return undefined;
}

/** The partner of the bracket at `pos`. */
export function matchingBracket(host: BracketHost, pos: Pos): Pos | undefined {
  const c = host.getLine(pos.line)[pos.ch];
  const open = c in PAIRS ? c : Object.keys(PAIRS).find((k) => PAIRS[k] === c);
  if (!open) return undefined;
  const forward = c === open;
  // Only its own kind counts, so that a `(` in a half-written line does not hide a `}`.
  const same = new RegExp(`[\\${open}\\${PAIRS[open]}]`);
  return unmatchedBracket(host, { line: pos.line, ch: forward ? pos.ch + 1 : pos.ch }, forward ? 1 : -1, same, host.kindAt(pos))?.pos;
}
