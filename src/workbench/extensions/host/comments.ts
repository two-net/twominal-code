// Comments of extensions (SRS EXT-6), as editors and the Comments panel have
// them.

import type { Disposable } from "../../../base/event";
import type { HostRun } from "../../../extension-host/client/hostClient";
import { Reference } from "../../../extension-host/client/sharedTypes";
import { COMMENT, type AuthorData, type CommentData, type ThreadData, type WindowComments } from "../../../extension-host/protocol/comments";
import { isCancelled } from "../../../extension-host/protocol/rpc";
import type { IconData, UriLike } from "../../../extension-host/protocol/services";
import type { CommandIcon } from "../../commands";
import { addController, addThread, CommentThread, controllersChanged, type Author, type Comment, type CommentController, type ThreadInfo } from "../../comments/comments";
import { markdownOf } from "./decorations";
import { monacoRange, monacoUri, rangeData } from "./documents";

/** A picture from the network stays out: the page may not load any. */
const pathOf = (uri: UriLike): string | undefined => (uri.scheme === "file" ? uri.fsPath : uri.scheme === "data" ? uri.toString(true) : undefined);
function iconOf(icon: IconData | undefined): CommandIcon | undefined {
  if (!icon) return undefined;
  if ("id" in icon) return icon.id;
  const [light, dark] = [pathOf(icon.light), pathOf(icon.dark)];
  return light && dark ? { light, dark } : undefined;
}

const authorOf = ({ name, icon }: AuthorData): Author => ({ name, icon: iconOf(icon) });
const commentOf = ({ author, body, reactions, ...rest }: CommentData): Comment => ({ ...rest, author: authorOf(author), body: markdownOf(body), reactions: reactions.map(({ icon, ...reaction }) => ({ ...reaction, icon: iconOf(icon) })) });
const infoOf = ({ uri, range, canReply, comments, label, context, resolved }: ThreadData): ThreadInfo => ({
  uri: monacoUri(uri),
  range: range && monacoRange(range),
  canReply: typeof canReply === "object" ? authorOf(canReply) : canReply,
  comments: comments.map(commentOf),
  label,
  context,
  resolved,
});

export function commentServices({ host: { comments }, store }: HostRun): WindowComments {
  const known = new Map<number, CommentController & Disposable>();
  const threads = new Map<number, { thread: CommentThread; entry: Disposable }>();
  store.add({
    dispose: () => {
      for (const { entry } of threads.values()) entry.dispose();
      for (const controller of known.values()) controller.dispose();
    },
  });
  return {
    onController: (handle, data) => {
      const before = known.get(handle);
      if (before) {
        Object.assign(before, { placeholder: undefined, prompt: undefined, ...data });
        controllersChanged();
        return;
      }
      const controller: CommentController = {
        ...data,
        commentable: async (uri) => {
          try {
            const found = await comments.commentable(handle, uri);
            return found && { ranges: found.ranges.map(monacoRange), file: found.file };
          } catch (error) {
            if (isCancelled(error)) return undefined;
            throw error;
          }
        },
        begin: async (uri, range) => {
          const id = await comments.begin(handle, uri, range && rangeData(range));
          return id === undefined ? undefined : threads.get(id)?.thread;
        },
      };
      known.set(handle, Object.assign(controller, addController(controller)));
    },
    onControllerGone: (handle) => {
      known.get(handle)?.dispose();
      known.delete(handle);
    },
    onThread: (handle, id, data) => {
      const controller = known.get(handle);
      const info = infoOf(data);
      let found = threads.get(id);
      if (!found && controller) {
        const thread = new CommentThread(
          id,
          controller,
          info,
          {
            thread: () => new Reference(COMMENT.thread, id),
            comment: (comment, text) => new Reference(COMMENT.comment, [id, comment.id, text]),
            reply: (text) => new Reference(COMMENT.reply, [id, text]),
          },
          { react: (comment, { label }) => comments.react(id, comment.id, label), onOpen: (open) => comments.onOpen(id, open), onLeft: () => comments.onLeft(id) },
        );
        found = { thread, entry: addThread(thread) };
        threads.set(id, found);
      }
      found?.thread.update(info, data.open);
    },
    onThreadGone: (id) => {
      threads.get(id)?.entry.dispose();
      threads.delete(id);
    },
  };
}
