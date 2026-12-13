// The `comments` namespace (SRS EXT-6): an extension has threads of comments
// at lines of files, and says what its buttons do with what is written. The
// window draws them.

import type * as vscode from "vscode";
import { COMMENT, type AuthorData, type CommentData, type HostComments, type ReactionData, type ThreadData } from "../../protocol/comments";
import { isCancelled } from "../../protocol/rpc";
import { asUri, fromIcon, fromMarkdown, fromRange, tokenFor, toRange } from "../convert";
import type { Extension } from "../extension";
import type { Api, Host } from "../host";
import { registerReference } from "../references";
import { MarkdownString, Range } from "./basics";
import type { Documents } from "./documents";
import { CommentMode, CommentThreadCollapsibleState, CommentThreadState } from "./enums";
import { extend, observed, soon } from "./observed";

interface Controller {
  readonly extension: Extension;
  readonly object: vscode.CommentController;
  createThread(uri: vscode.Uri, range: vscode.Range | undefined, comments: readonly vscode.Comment[], begun?: boolean): Thread;
}

interface Thread {
  readonly id: number;
  readonly controller: Controller;
  readonly object: vscode.CommentThread;
  /** The comments by their numbers. */
  readonly comments: Map<number, vscode.Comment>;
  /** The user opened or closed it. */
  setOpen(open: boolean): void;
}

export class Comments {
  private readonly controllers = new Map<number, Controller>();
  private readonly threads = new Map<number, Thread>();
  private readonly numbers = new WeakMap<object, number>();
  private nextId = 0;

  constructor(
    private readonly host: Host,
    private readonly documents: Documents,
  ) {
    registerReference(COMMENT.thread, (data) => this.threads.get(data as number)?.object);
    registerReference(COMMENT.comment, (data) => {
      const [thread, id, text] = data as [number, number, string | undefined];
      const comment = this.threads.get(thread)?.comments.get(id);
      // Whoever saves a comment finds in it what the user has written.
      if (comment && text !== undefined) comment.body = typeof comment.body === "string" ? text : new MarkdownString(text);
      return comment;
    });
    registerReference(COMMENT.reply, (data) => {
      const [thread, text] = data as [number, string];
      const found = this.threads.get(thread);
      return found && ({ thread: found.object, text } satisfies vscode.CommentReply);
    });
  }

  readonly service: HostComments = {
    commentable: async (id, uri, token) => {
      const controller = this.controllers.get(id);
      const provider = controller?.object.commentingRangeProvider;
      const document = this.documents.get(uri)?.api;
      if (!provider?.provideCommentingRanges || !document) return undefined;
      let found: vscode.Range[] | vscode.CommentingRanges | null | undefined;
      try {
        found = await controller!.extension.run(() => provider.provideCommentingRanges(document, tokenFor(token)));
      } catch (error) {
        if (!isCancelled(error)) this.host.log("error", `Cannot ask where comments can be made: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`, controller!.extension.id);
      }
      if (!found) return undefined;
      const { ranges, enableFileComments } = Array.isArray(found) ? { ranges: found, enableFileComments: false } : found;
      return { ranges: (ranges ?? []).map(fromRange), file: !!enableFileComments };
    },
    begin: async (id, uri, range) => this.controllers.get(id)?.createThread(uri as vscode.Uri, range && toRange(range), [], true).id,
    react: async (id, number, label) => {
      const thread = this.threads.get(id);
      const comment = thread?.comments.get(number);
      const reaction = comment?.reactions?.find((one) => one.label === label);
      const { object, extension } = thread?.controller ?? {};
      if (comment && reaction && object?.reactionHandler) await extension!.run(() => object.reactionHandler!(comment, reaction));
    },
    onOpen: (id, open) => this.threads.get(id)?.setOpen(open),
    onLeft: (id) => this.threads.get(id)?.object.dispose(),
  };

  private numberOf(comment: vscode.Comment): number {
    let number = this.numbers.get(comment);
    if (number === undefined) this.numbers.set(comment, (number = ++this.nextId));
    return number;
  }

  private create(extension: Extension, id: string, label: string): vscode.CommentController {
    const { comments } = this.host.window;
    const handle = ++this.nextId;
    const own = new Set<Thread>();
    let gone = false;
    const fields = {
      options: undefined as vscode.CommentOptions | undefined,
      commentingRangeProvider: undefined as vscode.CommentingRangeProvider | undefined,
      reactionHandler: undefined as vscode.CommentController["reactionHandler"],
    };
    const tell = () => {
      const { options, commentingRangeProvider, reactionHandler } = fields;
      comments.onController(handle, { id, label, placeholder: options?.placeHolder, prompt: options?.prompt, ranges: !!commentingRangeProvider, reactions: !!reactionHandler });
    };
    const send = soon(() => !gone && tell());
    const object: vscode.CommentController = extend(observed(fields, send), {
      id,
      label,
      createCommentThread: (uri: vscode.Uri, range: vscode.Range, list: readonly vscode.Comment[]) => controller.createThread(asUri(uri), range, list).object,
      dispose: () => {
        if (gone) return;
        gone = true;
        for (const thread of [...own]) thread.object.dispose();
        this.controllers.delete(handle);
        comments.onControllerGone(handle);
      },
    });
    const controller: Controller = {
      extension,
      object,
      createThread: (uri, range, list, begun = false) => {
        if (gone) throw new Error("This comment controller has been disposed of.");
        const thread = this.createThread(controller, handle, uri, range, list, begun, () => own.delete(thread));
        own.add(thread);
        return thread;
      },
    };
    this.controllers.set(handle, controller);
    // At once, as its threads need it there.
    tell();
    return object;
  }

  private createThread(controller: Controller, handle: number, uri: vscode.Uri, range: vscode.Range | undefined, list: readonly vscode.Comment[], begun: boolean, forget: () => void): Thread {
    const { comments: window } = this.host.window;
    const { extension } = controller;
    const id = ++this.nextId;
    const byNumber = new Map<number, vscode.Comment>();
    let gone = false;
    const fields = {
      range: range && Range.of(range),
      comments: [...(list ?? [])] as readonly vscode.Comment[],
      collapsibleState: begun ? CommentThreadCollapsibleState.Expanded : CommentThreadCollapsibleState.Collapsed,
      canReply: true as boolean | vscode.CommentAuthorInformation,
      contextValue: undefined as string | undefined,
      label: undefined as string | undefined,
      state: undefined as vscode.CommentThreadState | undefined,
    };
    const tell = () => {
      byNumber.clear();
      const comments = fields.comments.filter((one) => one && typeof one === "object").map((one) => {
        const data = this.commentData(extension, one);
        byNumber.set(data.id, one);
        return data;
      });
      window.onThread(handle, id, {
        uri,
        range: fields.range && fromRange(fields.range),
        label: fields.label,
        open: fields.collapsibleState === CommentThreadCollapsibleState.Expanded,
        canReply: typeof fields.canReply === "object" && fields.canReply ? this.authorData(extension, fields.canReply) : fields.canReply !== false,
        context: fields.contextValue,
        resolved: stateOf(fields.state) === CommentThreadState.Resolved,
        comments,
      } satisfies ThreadData);
    };
    const send = soon(() => !gone && tell());
    const object: vscode.CommentThread = extend(observed(fields, send), {
      uri,
      dispose: () => {
        if (gone) return;
        gone = true;
        this.threads.delete(id);
        forget();
        window.onThreadGone(id);
      },
    });
    const thread: Thread = {
      id,
      controller,
      object,
      comments: byNumber,
      setOpen: (open) => (fields.collapsibleState = open ? CommentThreadCollapsibleState.Expanded : CommentThreadCollapsibleState.Collapsed),
    };
    this.threads.set(id, thread);
    // One that the user began has to be there when its number is.
    if (begun) tell();
    else send();
    return thread;
  }

  private authorData(extension: Extension, { name, iconPath }: vscode.CommentAuthorInformation): AuthorData {
    return { name: String(name ?? ""), icon: fromIcon(extension, iconPath) };
  }

  private commentData(extension: Extension, comment: vscode.Comment): CommentData {
    const { author, body, mode, label, timestamp, contextValue, reactions } = comment;
    return {
      id: this.numberOf(comment),
      author: this.authorData(extension, author ?? { name: "" }),
      body: fromMarkdown(body ?? ""),
      editing: mode === CommentMode.Editing,
      label,
      time: timestamp instanceof Date ? timestamp.getTime() : undefined,
      context: contextValue,
      reactions: (reactions ?? []).map(({ label: name, iconPath, count, authorHasReacted }): ReactionData => ({ label: String(name ?? ""), icon: fromIcon(extension, iconPath || undefined), count: Number(count) || 0, mine: !!authorHasReacted })),
    };
  }

  api(extension: Extension): Api["comments"] {
    return { createCommentController: (id, label) => this.create(extension, String(id), String(label)) };
  }
}

/** Some give an object with more in it, which the published API does not have. */
const stateOf = (state: unknown): unknown => (typeof state === "object" && state !== null ? (state as { resolved?: unknown }).resolved : state);
