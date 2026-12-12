// Places in a file that move with its text: Vim's marks, its jumps, and the
// ends of what is being inserted. They belong to the model, so two editors on
// one file share them and they keep up while neither shows it.

import type { Marker, Pos } from "@replit/codemirror-vim-core";
import { monaco } from "../monaco";

/** One replacement, in offsets of the text before any of them. */
export interface Change {
  offset: number;
  length: number;
  text: string;
}

/** An event's changes from the start of the file to the end. Monaco gives them the other way round. */
export function changesOf(e: { changes: readonly monaco.editor.IModelContentChange[] }): Change[] {
  return e.changes.map((c) => ({ offset: c.rangeOffset, length: c.rangeLength, text: c.text })).sort((a, b) => a.offset - b.offset);
}

/**
 * Where an offset is after `changes`, which are in order. `side` is where it
 * stays when text is inserted exactly there: before it (-1) or after it (1).
 * Text deleted from around it takes it along: then undefined, or with `keep`
 * the edge of the deletion on its side.
 */
export function mapOffset(offset: number, side: -1 | 1, changes: readonly Change[], keep = false): number | undefined {
  let delta = 0;
  for (const change of changes) {
    if (offset < change.offset) break;
    const end = change.offset + change.length;
    if (offset > change.offset && offset < end) {
      if (!keep) return undefined;
      return change.offset + delta + (side < 0 ? 0 : change.text.length);
    }
    if (offset < end || (change.length === 0 && offset === end && side < 0)) return change.offset + delta;
    delta += change.text.length - change.length;
  }
  return offset + delta;
}

export const toPos = (p: monaco.IPosition): Pos => ({ line: p.lineNumber - 1, ch: p.column - 1 });

export class Mark implements Marker {
  /** Required by the engine's type; nothing reads them. */
  declare cm: Marker["cm"];
  declare id: number;
  position: monaco.Position;
  offset: number | null;

  constructor(
    private readonly store: MarkStore,
    position: monaco.Position,
    readonly assoc: -1 | 1,
  ) {
    this.position = position;
    this.offset = store.model.getOffsetAt(position);
  }

  find(): Pos | null {
    return this.offset === null ? null : toPos(this.position);
  }

  clear(): void {
    this.store.marks.delete(this);
  }

  update(changes: readonly Change[]): void {
    if (this.offset === null) return;
    const offset = mapOffset(this.offset, this.assoc, changes);
    this.offset = offset ?? null;
    if (offset !== undefined) this.position = this.store.model.getPositionAt(offset);
  }
}

const stores = new WeakMap<monaco.editor.ITextModel, MarkStore>();

export class MarkStore {
  readonly marks = new Set<Mark>();
  /** The named marks, which the engine reads and writes. */
  named: Record<string, Marker> = {};
  readonly jumps = new JumpList();

  private constructor(readonly model: monaco.editor.ITextModel) {
    model.onDidChangeContent((e) => {
      if (e.isEolChange) {
        // The same places, at other offsets.
        for (const mark of this.marks) if (mark.offset !== null) mark.offset = model.getOffsetAt(mark.position);
        return;
      }
      const changes = changesOf(e);
      for (const mark of this.marks) mark.update(changes);
    });
  }

  static of(model: monaco.editor.ITextModel): MarkStore {
    let store = stores.get(model);
    if (!store) stores.set(model, (store = new MarkStore(model)));
    return store;
  }

  add(position: monaco.IPosition, side: -1 | 1): Mark {
    const mark = new Mark(this, this.model.validatePosition(position), side);
    this.marks.add(mark);
    return mark;
  }
}

interface Bookmarks {
  setBookmark(pos: Pos): Marker;
  getCursor(): Pos;
  signal?(type: "jump", from: Pos, to: Pos): void;
}

const samePos = (a: Pos, b: Pos) => a.line === b.line && a.ch === b.ch;

/** The places jumped from and to in one file, as the engine's own list for all files would have them. */
export class JumpList {
  private static readonly SIZE = 100;
  /** The engine keeps the cursor here while a search is typed. */
  cachedCursor: Pos | undefined;
  private marks: Marker[] = [];
  private current = -1;

  add(cm: Bookmarks, from: Pos, to: Pos): void {
    const here = this.marks[this.current];
    for (const left of this.marks.splice(this.current + 1)) left.clear();
    const pos = here?.find();
    if (!here || (pos && !samePos(pos, from))) this.marks.push(cm.setBookmark(from));
    this.marks.push(cm.setBookmark(to));
    for (const old of this.marks.splice(0, this.marks.length - JumpList.SIZE)) old.clear();
    this.current = this.marks.length - 1;
    cm.signal?.("jump", from, to);
  }

  move(cm: Bookmarks, offset: number): Marker | undefined {
    const last = this.marks.length - 1;
    this.current = Math.max(Math.min(0, last), Math.min(last, this.current + offset));
    const step = offset > 0 ? 1 : -1;
    // Past places that are gone, and the one the cursor is at.
    if (this.marks[this.current] && !this.marks[this.current].find()) {
      const cursor = cm.getCursor();
      for (let i = this.current + step; i >= 0 && i <= last; i += step) {
        this.current = i;
        const pos = this.marks[i].find();
        if (pos && !samePos(pos, cursor)) break;
      }
    }
    return this.marks[this.current];
  }

  find(cm: Bookmarks, offset: number): Pos | null | undefined {
    const before = this.current;
    const mark = this.move(cm, offset);
    this.current = before;
    return mark?.find();
  }
}
