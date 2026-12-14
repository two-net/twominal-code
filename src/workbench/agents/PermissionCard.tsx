// A request of an agent that waits for the user (SRS ACP-12): what it wants
// to do, to what, and for edits a diff.

import { useId, useLayoutEffect, useRef } from "preact/hooks";
import type { AgentSession, PendingRequest } from "../../agent-host/session";
import type { ToolKind } from "../../agent-host/protocol/types";
import { t } from "../../base/l10n";
import { announce } from "../accessibility/announce";
import { Codicon } from "../ui/labels";
import { agentHost } from "./agentsService";
import { ago, revealHidden } from "./agentText";
import { ExactText, ToolTitle } from "./parts";
import { KIND_ICONS, ToolContentView, ToolInput } from "./TranscriptView";

const WANTS: Record<ToolKind, (agent: string) => string> = {
  read: (agent) => t("{0} wants to read a file", agent),
  edit: (agent) => t("{0} wants to change a file", agent),
  delete: (agent) => t("{0} wants to delete a file", agent),
  move: (agent) => t("{0} wants to move a file", agent),
  search: (agent) => t("{0} wants to search", agent),
  execute: (agent) => t("{0} wants to run a command", agent),
  think: (agent) => t("{0} asks", agent),
  fetch: (agent) => t("{0} wants to use the web", agent),
  switch_mode: (agent) => t("{0} asks how to go on", agent),
  other: (agent) => t("{0} wants to use a tool", agent),
};

/**
 * Cards follow each other in one place. A click or a key this soon after a
 * card came was meant for what was there before.
 */
const TOO_SOON = 350;

/** The requests of a thread are numbered from 1, and cards of several threads are on screen at once. */
const keyOf = (thread: AgentSession, request: PendingRequest) => `${thread.id}:${request.id}`;

function cardOf(thread: AgentSession, request: PendingRequest): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>("[data-permission]")].find((card) => card.dataset.permission === keyOf(thread, request));
}

/** Answers for a key what a thread asks. False if its card is not on screen: what cannot be seen is not answered. */
export function answerShown(thread: AgentSession, type: "once" | "turn" | "reject"): boolean {
  const request = thread.pending.peek()[0];
  const card = request && cardOf(thread, request);
  // A question of the agent's own has its own answers.
  if (!card || (request.turnLabel === undefined && type !== "reject")) return false;
  if (performance.now() - Number(card.dataset.since) >= TOO_SOON) request.answer({ type });
  return true;
}

/** Goes to the card of what a thread asks first. */
export function focusCard(thread: AgentSession): void {
  const request = thread.pending.peek()[0];
  if (request) cardOf(thread, request)?.querySelector<HTMLElement>(".agent-permission-actions button")?.focus();
}

const whenOf = (time: number | undefined) => (time === undefined ? t("in the turn that still runs") : Date.now() - time < 60_000 ? t("a moment ago") : ago(time));

/** Nothing is hidden from those who hear it either. */
const revealedText = (text: string) => revealHidden(text).map((part) => (typeof part === "string" ? part : part.code)).join("");

/** `back` takes the focus when the card goes and had it. */
export function PermissionCard({ request, thread, waiting, back }: { request: PendingRequest; thread: AgentSession; waiting: number; back?: () => void }) {
  const { operation, content, more } = request;
  const { kind, targets, command, title } = operation;
  const since = useRef(performance.now());
  const onClick = (answer: Parameters<PendingRequest["answer"]>[0]) => (e: MouseEvent) => {
    // A key press has no detail, and goes to the button that has the focus.
    if (e.detail > 0 && performance.now() - since.current < TOO_SOON) return;
    request.answer(answer);
  };
  const card = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = card.current;
    return () => {
      const focused = document.activeElement;
      // After a click the focus is on the lane: see LaneView.tsx.
      if (focused && (el?.contains(focused) || focused === el?.closest("[data-lane]"))) back?.();
    };
  }, []);
  const { harness } = agentHost();
  const other = harness.laneOf(thread) && harness.changedBy(thread, targets.flatMap((target) => [target.file, target.real]));
  const diffs = content.filter((item) => item.type === "diff").map((item) => item.path);
  // Not what a diff below names already, nor that a command runs in the project's folder, as they all do.
  const named = targets.filter((target) => target.outside || target.guarded || !(diffs.includes(target.path) || target.file === thread.folder));
  const outside = targets.some((target) => target.outside);
  const guarded = !outside && targets.some((target) => target.guarded);
  const wants = WANTS[kind](thread.agentName);
  const body = useId();
  useLayoutEffect(() => {
    // All that the answer depends on. What a diff shows is in the card, to be read there.
    const what = command ?? [title?.replaceAll("`", ""), ...named.map((target) => (target.outside ? target.real : thread.shortPath(target.file))), ...diffs.map((path) => thread.shortPath(path))].filter(Boolean).join(", ");
    announce([`${wants}: ${revealedText(what)}`, outside && t("This reaches outside the workspace"), guarded && t("This file can make programs run on your computer, or change what agents may do")].filter(Boolean).join(". "), { urgent: true });
  }, []);
  return (
    <section ref={card} class={`agent-permission${outside ? " agent-permission-outside" : ""}`} aria-label={wants} aria-describedby={body} data-permission={keyOf(thread, request)} data-since={since.current}>
      <div>
        <h3>
          <Codicon name={KIND_ICONS[kind]} />
          <span>{wants}</span>
          {waiting > 1 && <span class="agent-permission-more">{t("and {0} more", waiting - 1)}</span>}
        </h3>
      </div>
      <div class="agent-permission-body" id={body} role="group" aria-label={t("What it is about")} tabIndex={0}>
        {command === undefined ? (
          title && (
            <div class="agent-permission-title">
              <ToolTitle text={title} thread={thread} />
            </div>
          )
        ) : (
          <pre class="agent-output agent-command">
            <ExactText text={command} />
          </pre>
        )}
        {outside && (
          <div class="agent-note agent-note-warning">
            <Codicon name="warning" />
            <span>{t("This reaches outside the workspace.")}</span>
          </div>
        )}
        {guarded && (
          <div class="agent-note agent-note-warning">
            <Codicon name="warning" />
            <span>{t("This file can make programs run on your computer, or change what agents may do.")}</span>
          </div>
        )}
        {other && (
          <div class="agent-note agent-note-warning">
            <Codicon name="git-compare" />
            <span>
              {targets.length > 1 ? t("{0} changed one of these files {1}.", other.lane, whenOf(other.time)) : t("{0} changed this file {1}.", other.lane, whenOf(other.time))}
            </span>
          </div>
        )}
        {named.length > 0 && (
          <ul class="agent-targets" role="list">
            {named.map((target) => (
              <li key={target.real} class="agent-path">
                <ExactText text={target.outside ? target.real : thread.shortPath(target.file)} />
              </li>
            ))}
          </ul>
        )}
        {operation.input !== undefined && <ToolInput input={operation.input} />}
        {/* What has not run yet has no output. */}
        <ToolContentView content={content.filter((item) => item.type !== "terminal")} thread={thread} />
      </div>
      <div class="agent-permission-actions">
        {request.turnLabel !== undefined && (
          <>
            <button class="button" data-answer="once" aria-describedby={body} onClick={onClick({ type: "once" })}>
              {t("Allow Once")}
            </button>
            <button class="button secondary" data-answer="turn" onClick={onClick({ type: "turn" })}>
              {request.turnLabel}
            </button>
          </>
        )}
        {/* A question of the agent's own has its own answers. */}
        {request.turnLabel === undefined &&
          more.map((option) => (
            <button key={option.id} class="button secondary" onClick={onClick({ type: "option", id: option.id })}>
              {option.name}
            </button>
          ))}
        {(request.canReject || !more.some((option) => option.kind.startsWith("reject"))) && (
          <button class="button secondary" data-answer="reject" onClick={onClick({ type: "reject" })}>
            {t("Reject")}
          </button>
        )}
      </div>
      {request.turnLabel !== undefined && more.length > 0 && (
        <details class="agent-more-options">
          <summary>{t("More options of {0}", thread.agentName)}</summary>
          <p>{t("The agent itself keeps these choices. Some last longer than this thread.")}</p>
          {more.map((option) => (
            <button key={option.id} class="button secondary" onClick={onClick({ type: "option", id: option.id })}>
              {option.name}
            </button>
          ))}
        </details>
      )}
    </section>
  );
}
