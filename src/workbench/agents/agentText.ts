// Text that agents send, made ready to show: diffs, characters that hide
// something, links to files and command lines. Also the words for states.

import { linesDiffComputers } from "monaco-editor/editor/common/diff/linesDiffComputers";
import type { SessionStatus } from "../../agent-host/session";
import type { Sender } from "../../agent-host/transcript";
import { t } from "../../base/l10n";

export interface DiffLine {
  type: "same" | "added" | "removed" | "gap";
  text: string;
}

const CONTEXT = 3;

const linesOf = (text: string) => {
  const lines = text.split(/\r\n|\r|\n/);
  // The end of the last line is not a line of its own.
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
};

/**
 * The lines of a diff for a permission card or a tool call. An agent may send
 * only the part of a file that changes, so there are no line numbers to show.
 */
export function diffLines(oldText: string | null, newText: string): DiffLine[] {
  const line = (type: DiffLine["type"]) => (text: string): DiffLine => ({ type, text });
  if (!oldText) return newText ? linesOf(newText).map(line("added")) : [];
  if (!newText) return linesOf(oldText).map(line("removed"));
  const before = linesOf(oldText);
  const after = linesOf(newText);
  const { changes } = linesDiffComputers.getDefault().computeDiff(before, after, { ignoreTrimWhitespace: false, maxComputationTimeMs: 200, computeMoves: false });
  const result: DiffLine[] = [];
  /** How many lines of `before` are done with. */
  let at = 0;
  for (const [index, { original, modified }] of changes.entries()) {
    const start = original.startLineNumber - 1;
    const from = Math.max(at, start - CONTEXT);
    if (from > at) result.push({ type: "gap", text: "" });
    result.push(...before.slice(from, start).map(line("same")));
    result.push(...before.slice(start, original.endLineNumberExclusive - 1).map(line("removed")));
    result.push(...after.slice(modified.startLineNumber - 1, modified.endLineNumberExclusive - 1).map(line("added")));
    at = original.endLineNumberExclusive - 1;
    const next = changes[index + 1]?.original.startLineNumber ?? Infinity;
    const until = Math.min(before.length, at + CONTEXT, next - 1);
    result.push(...before.slice(at, until).map(line("same")));
    at = until;
  }
  if (changes.length && at < before.length) result.push({ type: "gap", text: "" });
  // Only line ends differ, or the last one.
  if (!changes.length && oldText !== newText) result.push({ type: "gap", text: t("Only line endings change.") });
  return result;
}

export function countChanges(lines: readonly DiffLine[]): { added: number; removed: number } {
  return { added: lines.filter((l) => l.type === "added").length, removed: lines.filter((l) => l.type === "removed").length };
}

/**
 * Characters that do not show, or that turn the order of the text around: they
 * can make a command or a path look like another one. Tabs and line ends are
 * not among them.
 */
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb]|[\u{e0000}-\u{e0fff}]/gu;

/** Splits a text into what can be seen and what is hidden, as code points. */
export function revealHidden(text: string): (string | { code: string })[] {
  const parts: (string | { code: string })[] = [];
  let last = 0;
  for (const match of text.matchAll(HIDDEN)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    parts.push({ code: `U+${match[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}` });
    last = match.index + match[0].length;
  }
  if (last < text.length || !parts.length) parts.push(text.slice(last));
  return parts;
}

/** Splits a command line into words, with quotes as a shell has them. */
export function splitCommandLine(line: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === quote) quote = undefined;
      else if (char === "\\" && quote === '"' && /["\\]/.test(line[i + 1] ?? "")) word += line[++i];
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      word ??= "";
    } else if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
      // A backslash is part of a path on Windows, unless it stands before a space or a quote.
    } else if (char === "\\" && /[\s"'\\]/.test(line[i + 1] ?? "")) {
      word = (word ?? "") + line[++i];
    } else {
      word = (word ?? "") + char;
    }
  }
  if (word !== undefined) words.push(word);
  return words;
}

/** The file a link names, as in `src/a.ts`, `a.ts:12:3`, `a.ts#L12`, `a.pdf#page=3`, `a.mp4#t=12.4` or `file:///x`. */
export function fileOfLink(href: string): { path: string; line?: number; page?: number; time?: number } | undefined {
  let path = href.replace(/^file:\/\/(\/(?=[a-z](:|%3a)))?/i, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // Then it is meant as it is.
  }
  const place = /(?:#L(\d+)\S*|:(\d+)(?::\d+)?|#page=(\d+)(?:-\d+)?|#t=(\d+(?:\.\d+)?)(?:,[\d.]+)?)$/.exec(path);
  const file = place ? path.slice(0, place.index) : path;
  // Another kind of address, such as `command:`. "C:" is a drive.
  if (!file || file.startsWith("#") || /^[a-z][a-z0-9+.-]+:/i.test(file)) return undefined;
  if (place?.[3]) return { path: file, page: Number(place[3]) };
  if (place?.[4]) return { path: file, time: Number(place[4]) };
  return place ? { path: file, line: Number(place[1] ?? place[2]) } : { path: file };
}

/** "p. 3", or "pp. 3–4". */
export const pagesText = ({ start, end }: { start: number; end: number }): string => (start === end ? t("p. {0}", start) : t("pp. {0}", `${start}–${end}`));

/** Each state has a shape and words of its own, and a movement while something goes on (SRS ANI-3, ACC-2). */
export const STATUS: Record<SessionStatus, { icon: string; label: string }> = {
  starting: { icon: "sync", label: t("Starting") },
  busy: { icon: "loading", label: t("Working") },
  permission: { icon: "question", label: t("Needs your permission") },
  waiting: { icon: "watch", label: t("Waiting for another lane") },
  idle: { icon: "circle-outline", label: t("Waiting for you") },
  error: { icon: "error", label: t("Stopped by a problem") },
  stopped: { icon: "circle-slash", label: t("Not running") },
};

/** What a message is that the user did not write (SRS HAR-8 to HAR-10). */
export function senderText({ lane, kind, review }: Sender): string {
  if (kind === "handoff") return t("For a handoff");
  if (kind === "failure") return review ? t("{0} could not review", lane) : t("{0} could not answer", lane);
  if (kind === "answer") return review ? t("Findings from {0}", lane) : t("Answer from {0}", lane);
  return review ? t("Review for {0}", lane) : t("From {0}", lane);
}

/** "0:07", "12:05" or "1:02:03": how long something takes. */
export function duration(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const two = (value: number) => String(value).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}:${two(seconds % 60)}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`;
}

/** "3 min ago", for the list of threads. */
export function ago(time: number, now = Date.now()): string {
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return t("now");
  if (minutes < 60) return t("{0} min ago", minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("{0} h ago", hours);
  const days = Math.floor(hours / 24);
  return days < 7 ? t("{0} d ago", days) : new Date(time).toLocaleDateString();
}
