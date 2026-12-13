// The comments that extensions have in files (SRS EXT-6): threads at lines,
// and where new ones can begin. What a button does is the extension's.

import { signal, type Signal } from "@preact/signals";
import { toDisposable, type Disposable } from "../../base/event";
import type { monaco } from "../../editor-core/monaco";
import type { MenuContext } from "../menus";
import type { CommandIcon } from "../commands";

export interface Author {
  name: string;
  /** A codicon, or a picture. */
  icon?: CommandIcon;
}

export interface Reaction {
  label: string;
  icon?: CommandIcon;
  count: number;
  mine: boolean;
}

export interface Comment {
  id: number;
  author: Author;
  body: monaco.IMarkdownString;
  editing: boolean;
  label?: string;
  time?: number;
  context?: string;
  reactions: Reaction[];
}

export interface ThreadInfo {
  uri: monaco.Uri;
  /** Without one it is about the whole file. */
  range?: monaco.IRange;
  label?: string;
  canReply: boolean | Author;
  context?: string;
  resolved: boolean;
  comments: readonly Comment[];
}

export interface Commentable {
  ranges: readonly monaco.IRange[];
  file: boolean;
}

/** What a thread and its comments are for a command of a menu. */
export interface ThreadArguments {
  thread(): unknown;
  /** `text`: what the user has made of it, when it is being changed. */
  comment(comment: Comment, text?: string): unknown;
  reply(text: string): unknown;
}

export interface ThreadActions {
  react(comment: Comment, reaction: Reaction): Promise<void>;
  onOpen(open: boolean): void;
  /** Nothing came of a thread that the user began. */
  onLeft(): void;
}

export class CommentThread {
  readonly info: Signal<ThreadInfo>;
  readonly open = signal(false);
  /** What the user writes: an answer, and changes to comments by their numbers. */
  readonly answer = signal("");
  readonly changes = new Map<number, Signal<string>>();
  /** The box for an answer gets the focus when it is there. */
  readonly focus = signal(false);

  constructor(
    readonly id: number,
    readonly controller: CommentController,
    info: ThreadInfo,
    readonly args: ThreadArguments,
    private readonly actions: ThreadActions,
  ) {
    this.info = signal(info);
  }

  /** What is written in place of a comment. */
  changeOf(comment: Comment): Signal<string> {
    let text = this.changes.get(comment.id);
    if (!text) this.changes.set(comment.id, (text = signal(comment.body.value)));
    return text;
  }

  /** New data of the extension. `open` is what it wants now. */
  update(info: ThreadInfo, open: boolean): void {
    const before = this.info.peek();
    this.info.value = info;
    this.open.value = open;
    for (const id of [...this.changes.keys()]) if (!info.comments.some((comment) => comment.id === id && comment.editing)) this.changes.delete(id);
    // What was written has become a comment.
    if (info.comments.length > before.comments.length) this.answer.value = "";
    threadsVersion.value++;
  }

  setOpen(open: boolean): void {
    if (open === this.open.peek()) return;
    if (!open && !this.info.peek().comments.length && !this.answer.peek().trim()) {
      this.actions.onLeft();
      return;
    }
    this.open.value = open;
    this.actions.onOpen(open);
    threadsVersion.value++;
  }

  react(comment: Comment, reaction: Reaction): Promise<void> {
    return this.actions.react(comment, reaction);
  }

  /** For the `when` of menus. */
  context(comment?: Comment, text?: string): MenuContext {
    const { context = "", comments } = this.info.peek();
    return {
      commentController: this.controller.id,
      commentThread: context,
      commentThreadIsEmpty: comments.length === 0,
      ...(comment && { comment: comment.context ?? "" }),
      ...(text !== undefined && { commentIsEmpty: !text.trim() }),
    };
  }
}

export interface CommentController {
  readonly id: string;
  label: string;
  placeholder?: string;
  prompt?: string;
  /** It can say where comments can be made. */
  ranges: boolean;
  reactions: boolean;
  commentable(uri: monaco.Uri): Promise<Commentable | undefined>;
  /** Begins a thread there. */
  begin(uri: monaco.Uri, range: monaco.IRange | undefined): Promise<CommentThread | undefined>;
}

export const controllers = signal<readonly CommentController[]>([]);
export const threads = signal<readonly CommentThread[]>([]);
/** Counts the changes in threads that a list of them shows. */
export const threadsVersion = signal(0);

export function addController(controller: CommentController): Disposable {
  controllers.value = [...controllers.peek(), controller];
  return toDisposable(() => {
    controllers.value = controllers.peek().filter((one) => one !== controller);
  });
}

/** One has other properties now, and may say something else about where comments can be made. */
export function controllersChanged(): void {
  controllers.value = [...controllers.peek()];
}

export function addThread(thread: CommentThread): Disposable {
  threads.value = [...threads.peek(), thread];
  return toDisposable(() => {
    threads.value = threads.peek().filter((one) => one !== thread);
  });
}

/** Those that have something in them, for lists: the user may only have begun one. */
export const written = (): CommentThread[] => threads.value.filter((thread) => thread.info.value.comments.length > 0);

/** By file, then as they are in it; those about a whole file first. */
export function compareThreads(a: CommentThread, b: CommentThread): number {
  const [one, other] = [a.info.peek(), b.info.peek()];
  const [left, right] = [one.uri.toString(), other.uri.toString()];
  return left < right ? -1 : left > right ? 1 : lineOf(one) - lineOf(other) || (one.range?.startColumn ?? 0) - (other.range?.startColumn ?? 0);
}

/** The line that a thread stands under; 0 if it is about the whole file. */
export const lineOf = ({ range }: Pick<ThreadInfo, "range">): number => range?.endLineNumber ?? 0;
