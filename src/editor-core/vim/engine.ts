// The Vim engine, made once for the window: registers, macros, mappings and
// the last search are shared by every editor. Import this module only when
// Vim mode is on; it brings the engine with it.

import { initVim, type MotionArgs, type Pos, type vimState } from "@replit/codemirror-vim-core";
import { engineEditor, type VimAdapter } from "./adapter";

export const Vim = initVim(engineEditor());

type Motion = (this: Record<string, unknown>, cm: never, head: Pos, args: MotionArgs, vim: vimState) => Pos | undefined;
const defineMotion = Vim.defineMotion as unknown as (name: string, motion: Motion) => void;

// The engine asks for both `j` and `gj` through one method, which cannot know
// whether a wrapped line counts once or a fold does. So `gj` has its own.
defineMotion("moveByDisplayLines", function (cm: VimAdapter, head, args, vim) {
  const vertical = [this.moveByDisplayLines, this.moveByScroll, this.moveByLines, this.moveToColumn, this.moveToEol];
  if (!vertical.includes(vim.lastMotion as unknown)) vim.lastHSPos = cm.charCoords(head).left;
  let pos = head;
  for (let i = Math.round(args.repeat); i > 0; i--) {
    const next = cm.displayLine(pos, args.forward ? 1 : -1, vim.lastHSPos);
    if (!next) break;
    pos = next;
  }
  if (pos !== head) vim.lastHPos = pos.ch;
  return pos;
} as Motion);

defineMotion("moveToStartOfDisplayLine", ((cm: VimAdapter, head) => cm.displayLineEdge(head, "start")) as Motion);
defineMotion("moveToEndOfDisplayLine", ((cm: VimAdapter, head, args) => {
  // With an operator, the last character too.
  args.inclusive = true;
  return cm.displayLineEdge(head, "end");
}) as Motion);

// Monaco keeps lines at the top free for sticky scroll. `zt` would put the
// cursor's line under them, so the cursor is looked at again afterwards.
Vim.defineAction("scrollToCursor", ((cm: VimAdapter, { position }: { position: "top" | "center" | "bottom" }) => {
  const { top, bottom } = cm.charCoords({ line: cm.getCursor().line, ch: 0 });
  const { clientHeight } = cm.getScrollInfo();
  cm.scrollTo(null, position === "top" ? top : position === "bottom" ? cm.charCoords({ line: cm.getCursor().line, ch: Infinity }).bottom - clientHeight : (top + bottom - clientHeight) / 2);
  if (position === "top") cm.scrollIntoView();
}) as never);

// ---- Commands of our own in the engine's key table ----

interface KeyCommand {
  keys: string;
  type: "keyToKey" | "action" | "operator";
  context?: "normal" | "visual" | "insert" | "operatorPending";
  [property: string]: unknown;
}

const own = new Set<KeyCommand>();
const add = (command: KeyCommand) => Vim._mapCommand(command as never);

/** Adds a key sequence to the engine. The result takes it away again. */
export function addKeyCommand(command: KeyCommand): () => void {
  own.add(command);
  add(command);
  return () => {
    own.delete(command);
    Vim.unmap(command.keys, command.context as string);
  };
}

// `:mapclear` is for what the user has mapped with `:map`.
const { mapclear } = Vim;
Vim.mapclear = (context) => {
  for (const command of own) Vim.unmap(command.keys, command.context as string);
  mapclear.call(Vim, context);
  for (const command of own) add(command);
};
