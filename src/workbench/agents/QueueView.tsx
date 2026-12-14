// What a thread will be told next (SRS HAR-6): prompts that wait for the turn
// that runs. Until they go out the user can change, move and remove them.

import { useEffect, useRef, useState } from "preact/hooks";
import type { AgentSession } from "../../agent-host/session";
import { wordsOf, type QueuedPrompt } from "../../agent-host/promptQueue";
import { t } from "../../base/l10n";
import { isMac } from "../../base/os";
import { Codicon } from "../ui/labels";
import { senderText } from "./agentText";
import { moveBetweenRows } from "../ui/rowKeys";
import { ExactText } from "./parts";

const ROWS = ".agent-queue-row";

/** Goes to the last one that waits: what was said last is what one wants to change. `within` is the view to look in. */
export function focusQueue(thread: AgentSession, within: Element | null): boolean {
  const queue = [...(within?.querySelectorAll<HTMLElement>(".agent-queue") ?? [])].find((one) => one.dataset.thread === thread.id);
  const row = [...(queue?.querySelectorAll<HTMLElement>(ROWS) ?? [])].at(-1);
  row?.focus();
  return row !== undefined;
}

export function QueueView({ thread, back }: { thread: AgentSession; /** Puts the focus where it belongs when the last one is gone. */ back: () => void }) {
  const items = thread.queue.items.value;
  const paused = thread.queue.paused.value;
  const [editing, setEditing] = useState<number>();
  const list = useRef<HTMLDivElement>(null);
  if (!items.length) return null;

  /** Once the row has changed. */
  const focusRow = (index: number) =>
    requestAnimationFrame(() => {
      const rows = list.current?.querySelectorAll<HTMLElement>(ROWS) ?? [];
      const row = rows[Math.min(index, rows.length - 1)];
      if (row) row.focus();
      else back();
    });

  return (
    <section class="agent-queue" data-thread={thread.id} aria-label={t("What {0} is told next", thread.agentName)}>
      <div class="agent-queue-head">
        <Codicon name={paused ? "debug-pause" : "list-ordered"} />
        <span role="status">{paused ? t("{0} waiting. The last turn did not end by itself.", items.length) : t("{0} waiting for this turn to end", items.length)}</span>
        {paused && (
          <button class="link-button" onClick={() => thread.resumeQueue()}>
            {t("Send Now")}
          </button>
        )}
      </div>
      <div ref={list} role="list" data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ROWS)}>
        {items.map((item, index) =>
          item.id === editing ? (
            <Editor
              key={item.id}
              item={item}
              done={(words) => {
                thread.queue.release(item.id, words);
                setEditing(undefined);
                focusRow(index);
              }}
              leave={() => thread.queue.release(item.id)}
            />
          ) : (
            <Row
              key={item.id}
              item={item}
              edit={() => !item.from && thread.queue.hold(item.id) && setEditing(item.id)}
              remove={() => {
                thread.queue.remove(item.id);
                focusRow(index);
              }}
              move={(by) => {
                thread.queue.move(item.id, by);
                focusRow(Math.max(0, index + by));
              }}
            />
          ),
        )}
      </div>
    </section>
  );
}

function Row({ item, edit, remove, move }: { item: QueuedPrompt; edit: () => void; remove: () => void; move: (by: -1 | 1) => void }) {
  const words = wordsOf(item.parts);
  const along = item.parts.filter((part) => part.type !== "text").length;
  const offered = item.state === "offered";
  const state = offered ? t("Being told to the agent") : item.from ? senderText(item.from) : "";
  const text = [words, along ? t("{0} added", along) : ""].filter(Boolean).join(" · ");
  return (
    <div role="listitem">
      <div
        class="agent-queue-row"
        role="button"
        tabIndex={0}
        aria-label={[state, text].filter(Boolean).join(": ")}
        aria-description={item.from || offered ? t("Delete removes it") : t("Enter changes it, Delete removes it, Alt and an arrow key move it")}
        title={words}
        onDblClick={edit}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          const step = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
          if (e.key === "Enter" || e.key === "F2") edit();
          else if (e.key === "Delete" || (e.key === "Backspace" && (e.metaKey || !isMac()))) remove();
          else if (step && e.altKey && !e.metaKey && !e.ctrlKey) move(step);
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {state && <span class="agent-queue-state">{state}</span>}
        <span class="agent-queue-text">
          <ExactText text={text} />
        </span>
        {!item.from && !offered && (
          <button class="action-button" tabIndex={-1} title={t("Change (Enter)")} aria-label={t("Change")} onClick={edit}>
            <Codicon name="edit" />
          </button>
        )}
        <button class="action-button" tabIndex={-1} title={t("Remove (Delete)")} aria-label={t("Remove")} onClick={remove}>
          <Codicon name="close" />
        </button>
      </div>
    </div>
  );
}

function Editor({ item, done, leave }: { item: QueuedPrompt; done: (words?: string) => void; leave: () => void }) {
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = input.current!;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    // Also when the thread goes out of view while it is being changed.
    return leave;
  }, []);
  return (
    <div role="listitem" class="agent-queue-editor">
      <textarea
        ref={input}
        rows={3}
        aria-label={t("Change what waits")}
        aria-description={t("Enter keeps the change, Escape discards it")}
        defaultValue={wordsOf(item.parts)}
        onKeyDown={(e) => {
          if (e.isComposing) return;
          if (e.key === "Enter" && !e.shiftKey) done(e.currentTarget.value);
          else if (e.key === "Escape") done();
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      />
      <button class="button" onClick={() => done(input.current!.value)}>
        {t("Keep")}
      </button>
    </div>
  );
}
