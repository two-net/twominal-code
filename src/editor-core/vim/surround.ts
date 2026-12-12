// Surroundings (SRS VIM-12), with vim-surround's keys: `ys{motion}{char}`
// puts a pair around text, `ds{char}` takes one away, `cs{old}{new}` changes
// it, and `S{char}` in Visual mode surrounds what is selected. `yss` takes
// the line. Opening brackets add a space inside, closing ones do not; `t` or
// `<` is a tag. `.` repeats each of them.

import type { Pos } from "@replit/codemirror-vim-core";
import type { VimAdapter } from "./adapter";
import { enclosingBrackets } from "./brackets";
import { addKeyCommand, Vim } from "./engine";
import { forgetCommand } from "./keys";
import { enclosingTags } from "./tags";

const PAIRS: Record<string, [open: string, close: string]> = {
  "(": ["( ", " )"], ")": ["(", ")"], b: ["(", ")"],
  "[": ["[ ", " ]"], "]": ["[", "]"], r: ["[", "]"],
  "{": ["{ ", " }"], "}": ["{", "}"], B: ["{", "}"],
  ">": ["<", ">"], a: ["<", ">"],
};
const QUOTES = ["'", '"', "`"];

/** The text to put on both sides for a character; undefined if it names none. */
function pairFor(char: string): [string, string] | undefined {
  if (PAIRS[char]) return PAIRS[char];
  return /^[^\w\s<]$/.test(char) ? [char, char] : undefined;
}

/** `div class="a"` → `<div class="a">` and `</div>`. */
function tagPair(text: string): [string, string] | undefined {
  const tag = text.trim().replace(/^<|\/?>$/g, "");
  const name = /^[^\s/>]+/.exec(tag)?.[0];
  return name ? [`<${tag}>`, `</${name}>`] : undefined;
}

interface Span {
  from: Pos;
  to: Pos;
}

/** Both sides of what surrounds the cursor. */
function findSurrounding(cm: VimAdapter, char: string): { open: Span; close: Span } | undefined {
  const cursor = cm.getCursor();
  if (char === "t" || char === "<") {
    const tags = enclosingTags(cm.getValue(), cm.indexFromPos(cursor));
    const span = ([from, to]: [number, number]): Span => ({ from: cm.posFromIndex(from), to: cm.posFromIndex(to) });
    return tags && { open: span(tags.open), close: span(tags.close) };
  }
  const line = cm.getLine(cursor.line);
  if (PAIRS[char]) {
    const open = PAIRS[char][0][0];
    const close = PAIRS[char][1].slice(-1);
    // On the opening bracket itself counts as inside.
    const from = line[cursor.ch] === open ? { line: cursor.line, ch: cursor.ch + 1 } : cursor;
    const found = enclosingBrackets(cm, from, new RegExp(`[\\${open}\\${close}]`));
    if (!found) return undefined;
    const spans = { open: around(found.open.pos, 1), close: around(found.close.pos, 1) };
    // The opening bracket stands for the spaces inside, too.
    if (char === open && char !== ">") {
      const after = /^\s*/.exec(cm.getLine(spans.open.to.line).slice(spans.open.to.ch))![0].length;
      const before = /\s*$/.exec(cm.getLine(spans.close.from.line).slice(0, spans.close.from.ch))![0].length;
      const inside = spans.open.to.line !== spans.close.from.line || spans.open.to.ch + after <= spans.close.from.ch - before;
      spans.open.to = { line: spans.open.to.line, ch: spans.open.to.ch + after };
      if (inside) spans.close.from = { line: spans.close.from.line, ch: spans.close.from.ch - before };
    }
    return spans;
  }
  if (/[\w\s]/.test(char)) return undefined;
  // In one line, as Vim's quotes are: the pair that the cursor is in, counted from the start.
  const at: number[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\" && QUOTES.includes(char)) i++;
    else if (line[i] === char) at.push(i);
  }
  for (let i = 0; i + 1 < at.length; i += 2) {
    if (cursor.ch <= at[i + 1]) return { open: around({ line: cursor.line, ch: at[i] }, 1), close: around({ line: cursor.line, ch: at[i + 1] }, 1) };
  }
  return undefined;
}

const around = (pos: Pos, length: number): Span => ({ from: pos, to: { line: pos.line, ch: pos.ch + length } });

/** Asks for a tag's text unless the character names a pair by itself. */
function withPair(cm: VimAdapter, char: string, use: (pair: [string, string]) => void): void {
  if (char !== "t" && char !== "<") {
    const pair = pairFor(char);
    if (pair) use(pair);
    return;
  }
  if (isRepeating() && lastTag) return use(lastTag);
  const label = document.createElement("span");
  const input = document.createElement("input");
  input.spellcheck = false;
  input.setAttribute("aria-label", "Tag");
  label.append("<", input, ">");
  cm.openDialog(label, (text) => {
    const pair = tagPair(text);
    if (!pair) return;
    lastTag = pair;
    cm.vimOperation(() => use(pair));
  });
}

/** For `.`, which does not ask again. */
let lastTag: [string, string] | undefined;

function replaceSides(cm: VimAdapter, spans: { open: Span; close: Span }, [open, close]: [string, string]): void {
  // The end first, so that the start is still where it was.
  cm.replaceRange(close, spans.close.from, spans.close.to);
  cm.replaceRange(open, spans.open.from, spans.open.to);
  cm.setCursor(spans.open.from);
}

interface Target {
  from: Pos;
  to: Pos;
  linewise: boolean;
}

/** The text that the operator was given, until the character comes. */
let target: Target | undefined;
/** How to find such text again, for `.`: the keys pressed, or the size of a selection. */
let source: { keys: string[] } | { lines: number; length: number; linewise: boolean } | undefined;

function surround(cm: VimAdapter, { from, to, linewise }: Target, pair: [string, string]): void {
  if (linewise) {
    const last = to.ch === 0 && to.line > from.line ? to.line - 1 : to.line;
    if (last > from.line) {
      // Whole lines get the pair on lines of its own.
      const indent = /^\s*/.exec(cm.getLine(from.line))![0];
      cm.replaceRange(`\n${indent}${pair[1].trim()}`, { line: last, ch: Infinity });
      cm.replaceRange(`${indent}${pair[0].trim()}\n`, { line: from.line, ch: 0 });
      cm.setCursor({ line: from.line, ch: indent.length });
      return;
    }
    const text = cm.getLine(from.line);
    from = { line: from.line, ch: text.length - text.trimStart().length };
    to = { line: from.line, ch: text.trimEnd().length };
  }
  replaceSides(cm, { open: { from, to: from }, close: { from: to, to } }, pair);
}

interface ActionArgs {
  selectedCharacter: string;
  target?: string;
}

const define = (name: string, run: (cm: VimAdapter, args: ActionArgs) => void) => Vim.defineAction(name, run as never);
const isRepeating = () => Vim.getVimGlobalState_().macroModeState.isPlaying;

define("surroundDelete", (cm, { selectedCharacter }) => {
  const spans = findSurrounding(cm, selectedCharacter);
  if (spans) replaceSides(cm, spans, ["", ""]);
});

define("surroundChange", (cm, { selectedCharacter, target: old }) => {
  withPair(cm, selectedCharacter, (pair) => {
    const spans = findSurrounding(cm, old!);
    if (spans) replaceSides(cm, spans, pair);
  });
});

define("surroundAdd", (cm, { selectedCharacter }) => {
  const now = target;
  target = undefined;
  if (now) return withPair(cm, selectedCharacter, (pair) => surround(cm, now, pair));
  // `.`: the same motion from here, or as much text as was selected.
  if (!source) return;
  if ("keys" in source) {
    for (const key of [...source.keys, selectedCharacter]) Vim.handleKey(cm as never, key, "mapping");
    return;
  }
  const from = cm.getCursor();
  const to = source.linewise ? { line: from.line + source.lines, ch: 0 } : { line: from.line + source.lines, ch: source.lines ? source.length : from.ch + source.length };
  const { linewise } = source;
  withPair(cm, selectedCharacter, (pair) => surround(cm, { from, to: cm.clipPos(to), linewise }, pair));
});

Vim.defineOperator("surround", ((cm: VimAdapter, args: { linewise?: boolean }, ranges: { anchor: Pos; head: Pos }[]) => {
  const { vim } = cm.state;
  const { anchor, head } = ranges[0];
  const [from, to] = anchor.line < head.line || (anchor.line === head.line && anchor.ch <= head.ch) ? [anchor, head] : [head, anchor];
  // `ysw` surrounds the word, not the space after it.
  const trailing = vim?.visualMode || args.linewise ? 0 : /\s*$/.exec(cm.getRange(from, to))![0].replace(/^[^]*\n/, "").length;
  target = { from: { ...from }, to: { line: to.line, ch: Math.max(to.line === from.line ? from.ch : 0, to.ch - trailing) }, linewise: !!args.linewise };
  source = vim?.visualMode ? { lines: to.line - from.line, length: to.line === from.line ? to.ch - from.ch : to.ch, linewise: target.linewise } : { keys: [...pressed] };
  // The next key is the character, which the engine now waits for.
  vim!.inputState.keyBuffer.push(ADD);
  return from;
}) as never);

// `s` after an operator is none of Vim's motions, so it can begin these. The
// engine runs an operator at its first key, so `ds` cannot be one sequence in
// its table: the operator is dropped again and one of these takes its place.
const ADD = "<SurroundAdd>";
const OPERATOR = "<Surround>";
const DELETE = "<SurroundDelete>";
const CHANGE = "<SurroundChange>";

addKeyCommand({ keys: `${ADD}<character>`, type: "action", action: "surroundAdd", isEdit: true });
addKeyCommand({ keys: OPERATOR, type: "operator", operator: "surround" });
addKeyCommand({ keys: `${DELETE}<character>`, type: "action", action: "surroundDelete", isEdit: true, context: "normal" });
for (const char of [...Object.keys(PAIRS), ...QUOTES, "<", "t", "*", "_", "|", "/", "~", "$"]) {
  addKeyCommand({ keys: `${CHANGE}${char}<character>`, type: "action", action: "surroundChange", actionArgs: { target: char }, isEdit: true, context: "normal" });
}

/** The keys of the command that is being typed. */
let pressed: string[] = [];

const INSTEAD: Record<string, string> = { delete: DELETE, change: CHANGE, yank: OPERATOR };

const { handleKey } = Vim;
Vim.handleKey = (editor, key, origin) => {
  const cm = editor as unknown as VimAdapter;
  const { vim } = cm.state;
  if (!vim || vim.insertMode) return handleKey.call(Vim, editor, key, origin);
  const { inputState } = vim;
  if (!inputState.operator && !inputState.keyBuffer.length && !inputState.prefixRepeat.length) {
    pressed = [];
    target = undefined;
  }
  pressed.push(key);
  if (key !== "s" && key !== "S") return handleKey.call(Vim, editor, key, origin);
  let instead: string | undefined;
  if (inputState.keyBuffer.length) instead = undefined;
  else if (key === "S") instead = vim.visualMode ? OPERATOR : undefined;
  else if (inputState.operator === "surround") instead = OPERATOR;
  else if (inputState.operator && !vim.visualMode) {
    instead = INSTEAD[inputState.operator];
    if (instead) forgetCommand(cm);
  }
  if (!instead) return handleKey.call(Vim, editor, key, origin);
  // A macro has the keys as they were pressed.
  const { macroModeState } = Vim.getVimGlobalState_();
  if (macroModeState.isRecording && !macroModeState.isPlaying && origin !== "mapping") Vim.getRegisterController().getRegister(macroModeState.latestRegister).pushText(key);
  return handleKey.call(Vim, editor, instead, "mapping");
};
