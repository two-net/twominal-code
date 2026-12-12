// What a session is to be told next (SRS HAR-6). A prompt waits here while the
// agent works, unless the agent takes it into the turn that runs. It is in the
// order in which it goes out, and the user can change all of it until then.

import { signal, type ReadonlySignal } from "@preact/signals";
import { Emitter } from "../base/event";
import type { ContentPart } from "./protocol/types";
import type { Sender } from "./transcript";

export interface QueuedPrompt {
  readonly id: number;
  readonly parts: ContentPart[];
  /** The lane that sent it. Without one it is the user's. */
  readonly from?: Sender;
  /** To be taken into the turn that runs, if the agent can do that. */
  readonly steer: boolean;
  /** "offered": the agent was asked to take it into its turn. "held": the user is changing it, so it does not go out. */
  readonly state: "waiting" | "offered" | "held";
}

const isText = (part: ContentPart): part is Extract<ContentPart, { type: "text" }> => part.type === "text";

/** The words of a message, without what goes along. */
export const wordsOf = (parts: readonly ContentPart[]): string =>
  parts
    .filter(isText)
    .map((part) => part.text)
    .join("\n");

export class PromptQueue {
  private readonly list = signal<readonly QueuedPrompt[]>([]);
  private readonly pausedSignal = signal(false);
  private readonly removed = new Emitter<QueuedPrompt>();
  private nextId = 1;

  /** `ready` is called when what is first may go out now. */
  constructor(private readonly ready: () => void) {}

  get items(): ReadonlySignal<readonly QueuedPrompt[]> {
    return this.list;
  }

  /** Nothing goes out by itself: a turn was stopped or went wrong. */
  get paused(): ReadonlySignal<boolean> {
    return this.pausedSignal;
  }

  /** The user took one out. */
  readonly onDidRemove = this.removed.event;

  /**
   * What goes out next, if nothing holds it up. The order is kept, so one that
   * is being changed holds up those after it. What `later` is true for does not.
   */
  next(later: (item: QueuedPrompt) => boolean = () => false): QueuedPrompt | undefined {
    const first = this.list.peek().find((item) => !later(item));
    return first?.state === "waiting" ? first : undefined;
  }

  /** `first` puts it before all that wait, but not before one that the agent was offered already. */
  add(prompt: Pick<QueuedPrompt, "parts" | "steer"> & { from?: Sender }, first = false): QueuedPrompt {
    const item: QueuedPrompt = { ...prompt, id: this.nextId++, state: "waiting" };
    const list = [...this.list.peek()];
    const at = first ? list.findLastIndex((other) => other.state === "offered") + 1 : list.length;
    list.splice(at, 0, item);
    this.set(list);
    return item;
  }

  /** Puts back what could not be sent. */
  putBack(item: QueuedPrompt): void {
    this.set([{ ...item, state: "waiting" }, ...this.list.peek()]);
  }

  /** Takes one out because it is sent. */
  take(id: number): void {
    this.set(this.list.peek().filter((item) => item.id !== id));
  }

  /** Takes one out because the user does not want it any more. */
  remove(id: number): void {
    const item = this.find(id);
    if (!item) return;
    this.take(id);
    this.removed.fire(item);
    this.ready();
  }

  find(id: number): QueuedPrompt | undefined {
    return this.list.peek().find((item) => item.id === id);
  }

  mark(id: number, state: QueuedPrompt["state"]): void {
    this.change(id, (item) => ({ ...item, state }));
  }

  /** Keeps one back while the user changes it. One that the agent was offered may be in its turn already. */
  hold(id: number): boolean {
    if (this.find(id)?.state !== "waiting") return false;
    this.mark(id, "held");
    return true;
  }

  /** The user is done with it: `words` replace what it said. Without any, and with nothing that goes along, it is removed. */
  release(id: number, words?: string): void {
    const item = this.find(id);
    if (item?.state !== "held") return;
    const along = item.parts.filter((part) => !isText(part));
    const parts = words === undefined ? item.parts : [...(words.trim() ? [{ type: "text" as const, text: words.trim() }] : []), ...along];
    if (!parts.length) return this.remove(id);
    this.change(id, () => ({ ...item, parts, state: "waiting" }));
    this.ready();
  }

  move(id: number, by: -1 | 1): void {
    const list = [...this.list.peek()];
    const at = list.findIndex((item) => item.id === id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= list.length) return;
    [list[at], list[to]] = [list[to], list[at]];
    this.set(list);
    this.ready();
  }

  pause(): void {
    if (this.list.peek().length) this.pausedSignal.value = true;
  }

  /** Goes on by itself again. Does not send anything yet. */
  unpause(): void {
    this.pausedSignal.value = false;
  }

  private change(id: number, change: (item: QueuedPrompt) => QueuedPrompt): void {
    this.set(this.list.peek().map((item) => (item.id === id ? change(item) : item)));
  }

  private set(list: readonly QueuedPrompt[]): void {
    this.list.value = list;
    // There is nothing left to hold up.
    if (!list.length) this.pausedSignal.value = false;
  }
}
