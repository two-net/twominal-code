// What inline assist asks an agent, and how its answer is read (SRS AP-8). The
// agent gets the file as it is in the editor, and answers with the new text of
// some of its lines in a code block. It edits nothing itself.

import type { ContentPart } from "./protocol/types";

/** The lines of a file that are to change. Lines end with "\n". */
export interface Part {
  /** Undefined for a file that was never saved. */
  path?: string;
  uri: string;
  name: string;
  language: string;
  /** The whole file, as it is in the editor. */
  text: string;
  /** 1-based, both included. */
  start: number;
  end: number;
}

/** The word after the fence that marks the answer. */
const MARK = "replacement";
/** Characters of the file that go along. More than that, and only what is around the part does. */
const CONTEXT_LIMIT = 120_000;

const plain = (text: string) => text.replace(/\r\n?/g, "\n");

/** A fence longer than any in the text. */
const fenceFor = (text: string) => "`".repeat(Math.max(3, ...(text.match(/`{3,}/g) ?? []).map((ticks) => ticks.length + 1)));

/** The lines around a part that fit, first and last (1-based). */
export function linesAround(lines: readonly string[], start: number, end: number, limit = CONTEXT_LIMIT): { from: number; to: number } {
  let from = start;
  let to = end;
  let left = limit;
  for (let grown = true; grown; ) {
    grown = false;
    if (from > 1 && lines[from - 2].length < left) {
      left -= lines[from - 2].length + 1;
      from--;
      grown = true;
    }
    if (to < lines.length && lines[to].length < left) {
      left -= lines[to].length + 1;
      to++;
      grown = true;
    }
  }
  return { from, to };
}

const span = ({ start, end }: Pick<Part, "start" | "end">) => (start === end ? `line ${start}` : `lines ${start} to ${end}`);

/** How to answer. */
function rules(part: Part, fence: string): string {
  return [
    `Answer with the text that is to stand in place of ${span(part)}: all of it, with its indentation, in one code block that opens with ${fence}${MARK}. Put nothing else of the file in the block, and say nothing beside it.`,
    "Do not edit files and do not run commands: both are refused here. You may read other files of the project.",
    "If you cannot do what is asked, say why in one sentence, without a code block.",
  ].join("\n");
}

/**
 * The prompt for a part of a file. `known` is set if the agent was sent this
 * very text before, and remembers what was said. Otherwise `requests` has all
 * that was asked so far, the last one last.
 */
export function promptFor(part: Part, requests: readonly string[], known: boolean): ContentPart[] {
  const lines = part.text.split("\n");
  const own = lines.slice(part.start - 1, part.end).join("\n");
  const fence = fenceFor(own);
  const request = requests.at(-1) ?? "";
  if (known) {
    return [{ type: "text", text: `About ${span(part)} of ${part.name} once more, and what you proposed for ${part.start === part.end ? "it" : "them"}:\n${request}\n\nIn the editor the text is still as it was. ${rules(part, fence)}` }];
  }
  const { from, to } = linesAround(lines, part.start, part.end);
  const whole = from === 1 && to === lines.length;
  const earlier = requests.slice(0, -1);
  return [
    { type: "text", text: `A change is wanted in one part of a file that is open in a code editor: ${part.name} (${part.language}).\n${whole ? "This is the file" : `These are lines ${from} to ${to} of its ${lines.length} lines`}, as in the editor now. It may not be saved yet.` },
    { type: "resource", uri: whole ? part.uri : `${part.uri}#L${from}-L${to}`, text: whole ? part.text : lines.slice(from - 1, to).join("\n") },
    {
      type: "text",
      text: [
        own.trim() ? `The part is ${span(part)}:\n${fence}\n${own}\n${fence}` : `The part is ${span(part)}, where the cursor is. There is nothing in it yet.`,
        ...(earlier.length ? [`This was asked before:\n${earlier.join("\n")}`] : []),
        `${earlier.length ? "And now this" : "This is asked"}:\n${request}`,
        rules(part, fence),
      ].join("\n\n"),
    },
  ];
}

export interface Block {
  /** The word after the fence. */
  mark: string;
  lines: string[];
  /** It has an end. */
  closed: boolean;
  /** The text before and after it. */
  beside: string;
}

/** The code blocks of a text. A block in a block, as in Markdown about code, belongs to the outer one. */
export function blocksIn(text: string): Block[] {
  const lines = plain(text).split("\n");
  const blocks: Block[] = [];
  const fenceOf = (line: string) => {
    const match = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`]*)$/.exec(line);
    return match && { sign: match[1][0], length: match[1].length, info: match[2].trim() };
  };
  for (let at = 0; at < lines.length; at++) {
    const open = fenceOf(lines[at]);
    if (!open) continue;
    let end = -1;
    let depth = 0;
    let last = -1;
    for (let i = at + 1; i < lines.length && end < 0; i++) {
      const fence = fenceOf(lines[i]);
      if (!fence || fence.sign !== open.sign || fence.length < open.length) continue;
      if (fence.info) {
        depth++;
        continue;
      }
      last = i;
      if (depth) depth--;
      else end = i;
    }
    // The text itself may have the beginning of a block and not its end.
    if (end < 0 && last >= 0 && !lines.slice(last + 1).join("").trim()) end = last;
    const closed = end >= 0;
    const stop = closed ? end : lines.length;
    blocks.push({ mark: open.info.split(/\s/)[0].toLowerCase(), lines: lines.slice(at + 1, stop), closed, beside: [...lines.slice(0, at), ...lines.slice(stop + 1)].join("\n").trim() });
    at = stop;
  }
  return blocks;
}

/** The block that answers: the one that is marked so, or else the longest. */
export function answerIn(text: string): Block | undefined {
  const blocks = blocksIn(text);
  return blocks.findLast((block) => block.mark === MARK) ?? [...blocks].sort((a, b) => b.lines.length - a.lines.length)[0];
}

/** The file with other lines in place of the part. */
export function withPart(part: Part, added: readonly string[]): string {
  const lines = part.text.split("\n");
  const last = part.end >= lines.length;
  // The empty line after the last line end is no line of the text: it stays.
  const keepsEnd = last && lines.at(-1) === "" && added.length > 0 && added.at(-1) !== "";
  lines.splice(part.start - 1, part.end - part.start + 1, ...added, ...(keepsEnd ? [""] : []));
  return lines.join("\n");
}

/** A text after a change that an agent wanted to make in it. Undefined if it cannot be told where. */
export function withDiff(text: string, diff: { oldText: string | null; newText: string }): string | undefined {
  const added = plain(diff.newText);
  if (diff.oldText === null) return added;
  const removed = plain(diff.oldText);
  if (removed === text) return added;
  const at = removed ? text.indexOf(removed) : -1;
  if (at < 0 || text.indexOf(removed, at + 1) >= 0) return undefined;
  return text.slice(0, at) + added + text.slice(at + removed.length);
}
