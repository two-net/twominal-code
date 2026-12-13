// Comments of extensions in files (SRS EXT-6). The threads and comments
// themselves stay in the host. The window knows a controller by its number,
// a thread by one of its own, and a comment by a number that goes with the
// extension's object, so that one keeps its place when a list is set anew.

import type { Token } from "./rpc";
import type { IconData, MarkdownData, RangeData, UriLike } from "./services";

export interface ControllerData {
  id: string;
  label: string;
  /** What stands in an empty box for an answer, and before it is opened. */
  placeholder?: string;
  prompt?: string;
  /** It says which lines can be commented on. */
  ranges: boolean;
  reactions: boolean;
}

export interface AuthorData {
  name: string;
  icon?: IconData;
}

export interface ReactionData {
  label: string;
  icon?: IconData;
  count: number;
  /** The user is one of them. */
  mine: boolean;
}

export interface CommentData {
  id: number;
  author: AuthorData;
  body: MarkdownData;
  editing: boolean;
  label?: string;
  /** Milliseconds since 1970. */
  time?: number;
  context?: string;
  reactions: ReactionData[];
}

export interface ThreadData {
  uri: UriLike;
  /** Without one it is about the whole file. */
  range?: RangeData;
  label?: string;
  open: boolean;
  /** No answers, or as whom the user answers. */
  canReply: boolean | AuthorData;
  context?: string;
  resolved: boolean;
  comments: CommentData[];
}

/** Where comments can be made. */
export interface CommentableData {
  ranges: RangeData[];
  file: boolean;
}

export interface HostComments {
  commentable(controller: number, uri: UriLike, token?: Token): Promise<CommentableData | undefined>;
  /** The user begins to write where there is no thread yet. Gives its number. */
  begin(controller: number, uri: UriLike, range: RangeData | undefined): Promise<number | undefined>;
  react(thread: number, comment: number, reaction: string): Promise<void>;
  onOpen(thread: number, open: boolean): void;
  /** Nothing came of what the user began. */
  onLeft(thread: number): void;
}

export interface WindowComments {
  onController(controller: number, data: ControllerData): void;
  onControllerGone(controller: number): void;
  onThread(controller: number, thread: number, data: ThreadData): void;
  onThreadGone(thread: number): void;
}

/**
 * The kinds of `Reference` that commands of the menus are given: a thread's
 * number; the numbers of a thread and a comment, with the text if it is
 * being changed; a thread's number and the answer.
 */
export const COMMENT = { thread: "commentThread", comment: "comment", reply: "commentReply" } as const;
