// One thread of comments as the editor shows it (SRS EXT-6): what was said,
// with the buttons of the extension, and a box for an answer.

import type { Signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../base/l10n";
import { ago } from "../agents/agentText";
import { executeCommand } from "../commands";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { asContextMenu, menuItems, type MenuContext } from "../menus";
import { showContextMenu } from "../ui/contextMenu";
import { HoverText } from "../ui/hover";
import { Codicon } from "../ui/labels";
import { CommandIcon, MenuActions, useMenus } from "../ui/MenuActions";
import type { Author, Comment, CommentThread, Reaction } from "./comments";

/** Whether the user writes a comment. Made with the first box, as the keys are not there before the window is. */
let writing: ReturnType<typeof createContextKey<boolean>> | undefined;
const setWriting = (now: boolean) => (writing ??= createContextKey("commentEditorFocused", false)).set(now);

/** What is written now, for the keys that send or leave it. */
let written: { send(): void; leave(): void } | undefined;
export const sendComment = (): void => written?.send();
export const leaveComment = (): void => written?.leave();

function Picture({ author }: { author: Author }) {
  return (
    <span class="comment-picture" aria-hidden="true">
      {author.icon ? <CommandIcon icon={author.icon} /> : author.name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}

interface WriterProps {
  text: Signal<string>;
  /** The menu whose items are the buttons beneath. */
  menu: string;
  context: MenuContext;
  argument: () => unknown;
  label: string;
  placeholder?: string;
  /** Gets the focus when it is first drawn. */
  focus?: boolean;
  onFocused?(): void;
  onLeave(): void;
}

/** A box to write in, with the extension's buttons. The first is the one that Ctrl+Enter presses. */
function Writer({ text, menu, context, argument, label, placeholder, focus, onFocused, onLeave }: WriterProps) {
  const input = useRef<HTMLTextAreaElement>(null);
  useMenus(undefined);
  const items = menuItems(menu, context).flatMap((item) => (item.items ? item.items : [item]));
  const press = (command: string) => void executeCommand(command, argument());
  const own = useRef({ send: () => {}, leave: () => {} });
  own.current.send = () => {
    const first = items.find(({ enabled, command }) => enabled && command);
    if (first) press(first.command!);
  };
  own.current.leave = onLeave;
  const blur = () => {
    if (written !== own.current) return;
    written = undefined;
    setWriting(false);
  };
  useEffect(() => blur, []);
  useEffect(() => {
    if (!focus) return undefined;
    // It can only take the focus once the editor has placed it.
    const frame = requestAnimationFrame(() => {
      input.current?.focus({ preventScroll: true });
      onFocused?.();
    });
    return () => cancelAnimationFrame(frame);
  }, [focus]);
  return (
    <div class="comment-writer">
      <textarea
        ref={input}
        rows={Math.min(12, Math.max(2, text.value.split("\n").length))}
        aria-label={label}
        placeholder={placeholder}
        value={text.value}
        onInput={(e) => (text.value = e.currentTarget.value)}
        onFocus={() => {
          written = own.current;
          setWriting(true);
        }}
        onBlur={blur}
      />
      {items.length > 0 && (
        <div class="comment-buttons">
          {items.map((item, i) => (
            <button key={item.command} type="button" class={`button${i ? " secondary" : ""}`} disabled={!item.enabled} onClick={() => press(item.command!)}>
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ReactionButton({ thread, comment, reaction }: { thread: CommentThread; comment: Comment; reaction: Reaction }) {
  const { label, icon, count, mine } = reaction;
  return (
    <button type="button" class={`comment-reaction${mine ? " mine" : ""}`} title={`${label}: ${count}`} aria-label={`${label}, ${count}`} aria-pressed={mine} disabled={!thread.controller.reactions} onClick={() => void thread.react(comment, reaction)}>
      {icon ? <CommandIcon icon={icon} /> : label} {count}
    </button>
  );
}

function CommentBody({ thread, comment }: { thread: CommentThread; comment: Comment }) {
  const context = thread.context(comment);
  const argument = thread.args.comment(comment);
  const given = comment.reactions.filter(({ count }) => count > 0);
  return (
    <div class="comment" role="article" aria-label={t("Comment by {0}", comment.author.name)}>
      <Picture author={comment.author} />
      <div class="comment-content">
        <div class="comment-head">
          <strong class="comment-author">{comment.author.name}</strong>
          {comment.time !== undefined && (
            <span class="comment-time" title={new Date(comment.time).toLocaleString()}>
              {ago(comment.time)}
            </span>
          )}
          {comment.label && <span class="comment-label">{comment.label}</span>}
          <span class="comment-actions">
            <Buttons menu="comments/comment/title" context={context} argument={argument}>
              {thread.controller.reactions && comment.reactions.length > 0 && (
                <button
                  type="button"
                  class="action-button"
                  title={t("Add Reaction...")}
                  aria-label={t("Add Reaction")}
                  aria-haspopup="menu"
                  onClick={() => void showContextMenu(comment.reactions.map((reaction) => ({ label: reaction.label, checked: reaction.mine, choice: () => void thread.react(comment, reaction) })))}
                >
                  <Codicon name="reactions" />
                </button>
              )}
            </Buttons>
          </span>
        </div>
        {comment.editing ? (
          <Writer text={thread.changeOf(comment)} menu="comments/comment/context" context={context} argument={() => thread.args.comment(comment, thread.changeOf(comment).peek())} label={t("Change the comment by {0}", comment.author.name)} focus onLeave={() => thread.setOpen(false)} />
        ) : (
          <div class="comment-text">
            <HoverText text={comment.body} />
          </div>
        )}
        {given.length > 0 && (
          <div class="comment-reactions">
            {given.map((reaction) => (
              <ReactionButton key={reaction.label} thread={thread} comment={comment} reaction={reaction} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** A menu as buttons: its groups "inline" and "navigation", then those of the app, then the rest behind one more. */
function Buttons({ menu, context, argument, children }: { menu: string; context: MenuContext; argument: unknown; children?: ComponentChildren }) {
  useMenus(undefined);
  const rest = menuItems(menu, context).filter(({ group }) => group !== "inline" && group !== "navigation");
  return (
    <>
      <MenuActions menu={menu} context={context} args={[argument]} shown="inline" hideMore />
      <MenuActions menu={menu} context={context} args={[argument]} hideMore />
      {children}
      {rest.length > 0 && (
        <button type="button" class="action-button" title={t("More Actions...")} aria-label={t("More Actions")} aria-haspopup="menu" onClick={() => void showContextMenu(asContextMenu(rest, [argument]))}>
          <Codicon name="ellipsis" />
        </button>
      )}
    </>
  );
}

/** What the thread is called: its label, or who takes part. */
export function titleOf(thread: CommentThread): string {
  const { label, comments } = thread.info.value;
  if (label) return label;
  const names = [...new Set(comments.map(({ author }) => author.name).filter(Boolean))];
  return names.length ? t("Participants: {0}", names.join(", ")) : t("Start discussion");
}

interface ThreadBoxProps {
  thread: CommentThread;
  /** The thread whose box gets the focus, until it has it. */
  begun: Signal<CommentThread | undefined>;
  /** The user is about to write, so the box has grown. */
  onWrite(): void;
  onLeave(): void;
  onClose(): void;
}

export function ThreadBox({ thread, begun, onWrite, onLeave, onClose }: ThreadBoxProps) {
  const { comments, canReply, resolved } = thread.info.value;
  const { controller } = thread;
  const context = thread.context();
  const argument = thread.args.thread();
  const [answering, setAnswering] = useState(false);
  const empty = comments.length === 0;
  const wanted = begun.value === thread;
  const shown = empty || answering || wanted || !!thread.answer.value;
  const height = settingValue<boolean>("comments.maxHeight", true) ? "min(60vh, 480px)" : undefined;
  const leave = () => {
    setAnswering(false);
    if (empty || !thread.answer.peek().trim()) {
      thread.answer.value = "";
      if (empty) onClose();
    }
  };
  return (
    <div
      class={`comment-thread${resolved ? " resolved" : ""}`}
      role="group"
      aria-label={titleOf(thread)}
      onKeyDown={(e) => {
        // Back to the text. The box stays open. In what is written, Escape has its own command.
        if (e.key !== "Escape" || e.target instanceof HTMLTextAreaElement) return;
        e.preventDefault();
        onLeave();
      }}
    >
      <div class="comment-thread-head">
        <Codicon name={resolved ? "comment" : "comment-unresolved"} />
        <span class="comment-thread-title">{titleOf(thread)}</span>
        {resolved && <span class="comment-label">{t("Resolved")}</span>}
        <Buttons menu="comments/commentThread/title" context={context} argument={argument} />
        <button type="button" class="action-button" title={t("Collapse")} aria-label={t("Collapse")} onClick={onClose}>
          <Codicon name="chevron-up" />
        </button>
      </div>
      {!empty && (
        <div class="comment-list" style={{ maxHeight: height }} role="group" tabIndex={0} aria-label={t("Comments")}>
          {comments.map((comment) => (
            <CommentBody key={comment.id} thread={thread} comment={comment} />
          ))}
        </div>
      )}
      {canReply !== false && (
        <div class="comment-answer">
          {typeof canReply === "object" && <Picture author={canReply} />}
          {shown ? (
            <Writer
              text={thread.answer}
              menu="comments/commentThread/context"
              context={{ ...context, commentIsEmpty: !thread.answer.value.trim() }}
              argument={() => thread.args.reply(thread.answer.peek())}
              label={empty ? t("New comment") : t("Reply")}
              placeholder={controller.placeholder ?? (empty ? t("Type a new comment") : t("Reply..."))}
              focus={wanted || answering}
              onFocused={() => {
                // The box for an answer stays, also once nobody asks for it any more.
                if (!empty) setAnswering(true);
                if (begun.peek() === thread) begun.value = undefined;
                onWrite();
              }}
              onLeave={leave}
            />
          ) : (
            <button type="button" class="comment-reply" onClick={() => setAnswering(true)}>
              {controller.prompt ?? t("Reply...")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
