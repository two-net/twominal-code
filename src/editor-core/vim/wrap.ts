// Reflowing text to a width, for `gq` and `gw`. A comment's leader (`//`,
// `*`, `#`) is put before each new line and taken from each joined one.

import type { Pos } from "@replit/codemirror-vim-core";
import type { Lines } from "./search";

export interface WrapHost extends Lines {
  replace(text: string, from: Pos, to: Pos): void;
  /** Whether the line's leading marks are a comment's, and not text. */
  isComment(line: number): boolean;
}

const LEADER = /^\s*(?:(?:\/\/+[/!]?|#+|\*|--+|;+|>+)(?:\s+|$))?/;

/** Wraps and joins the lines from `from` to `to`; gives the last line of the result. */
export function hardWrap(host: WrapHost, options: { from: number; to: number; width: number; allowMerge?: boolean }): number {
  const { width } = options;
  const leaderOf = (line: number) => (host.isComment(line) ? LEADER : /^\s*/).exec(host.getLine(line))![0];
  let line = Math.min(options.from, options.to);
  let last = Math.max(options.from, options.to);
  while (line <= last) {
    const text = host.getLine(line);
    const leader = leaderOf(line);
    if (text.length > width) {
      const space = breakAt(text, width, leader.length);
      if (space) {
        // A list's first line is not repeated, only lined up with.
        host.replace(`\n${leader}`, { line, ch: space.start }, { line, ch: space.end });
        last++;
      }
    } else if (options.allowMerge !== false && line < last && text.slice(leader.length).trim()) {
      const nextLeader = leaderOf(line + 1);
      const next = host.getLine(line + 1).slice(nextLeader.length);
      if (next.trim() && leader.trim() === nextLeader.trim()) {
        const end = text.trimEnd().length;
        const merged = `${text.slice(0, end)} ${next}`;
        const space = breakAt(merged, width, leader.length);
        if ((space && space.start > end) || merged.length < width) {
          host.replace(" ", { line, ch: end }, { line: line + 1, ch: nextLeader.length });
          // The joined line may still be too short, or too long now.
          last--;
          continue;
        }
        if (end < text.length) host.replace("", { line, ch: end }, { line, ch: text.length });
      }
    }
    line++;
  }
  return line;
}

/** The white space to break at: the last that keeps the line within `width`, or the first after it. */
function breakAt(text: string, width: number, indent: number): { start: number; end: number } | undefined {
  if (text.length < width) return undefined;
  let found: { start: number; end: number } | undefined;
  for (const m of text.matchAll(/\s+/g)) {
    const start = m.index;
    const end = start + m[0].length;
    if (start < indent || end >= text.length) continue;
    if (found && start > width) break;
    found = { start, end };
    if (start > width) break;
  }
  return found;
}
