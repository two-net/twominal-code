// A request of an agent that waits for the user (SRS ACP-12): what it wants
// to do, to what, and for edits a diff.

import { useRef } from "preact/hooks";
import type { AgentSession, PendingRequest } from "../../agent-host/session";
import type { ToolKind } from "../../agent-host/protocol/types";
import { Codicon } from "../ui/labels";
import { ExactText, ToolTitle } from "./parts";
import { KIND_ICONS, ToolContentView } from "./TranscriptView";

const WANTS: Record<ToolKind, string> = {
  read: "wants to read a file",
  edit: "wants to change a file",
  delete: "wants to delete a file",
  move: "wants to move a file",
  search: "wants to search",
  execute: "wants to run a command",
  think: "asks",
  fetch: "wants to use the web",
  switch_mode: "asks how to go on",
  other: "wants to use a tool",
};

/**
 * Cards follow each other in one place. A click this soon after a card came
 * was meant for what was there before.
 */
const TOO_SOON = 350;

export function PermissionCard({ request, thread, waiting }: { request: PendingRequest; thread: AgentSession; waiting: number }) {
  const { operation, content, more } = request;
  const { kind, targets, command, title } = operation;
  const since = useRef(performance.now());
  const onClick = (answer: Parameters<PendingRequest["answer"]>[0]) => (e: MouseEvent) => {
    // A key press has no detail, and goes to the button that has the focus.
    if (e.detail > 0 && performance.now() - since.current < TOO_SOON) return;
    request.answer(answer);
  };
  const diffs = content.filter((item) => item.type === "diff").map((item) => item.path);
  // Not what a diff below names already, nor that a command runs in the project's folder, as they all do.
  const named = targets.filter((target) => target.outside || target.guarded || !(diffs.includes(target.path) || target.file === thread.folder));
  const outside = targets.some((target) => target.outside);
  const guarded = !outside && targets.some((target) => target.guarded);
  return (
    <section class={`agent-permission${outside ? " agent-permission-outside" : ""}`} aria-label={`${thread.agentName} ${WANTS[kind]}`} data-permission={request.id}>
      <div role="alert">
        <h3>
          <Codicon name={KIND_ICONS[kind]} />
          <span>
            {thread.agentName} {WANTS[kind]}
          </span>
          {waiting > 1 && <span class="agent-permission-more">and {waiting - 1} more</span>}
        </h3>
      </div>
      <div class="agent-permission-body" tabIndex={0}>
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
            <span>This reaches outside the workspace.</span>
          </div>
        )}
        {guarded && (
          <div class="agent-note agent-note-warning">
            <Codicon name="warning" />
            <span>This file can make programs run on your computer, or change what agents may do.</span>
          </div>
        )}
        {named.length > 0 && (
          <ul class="agent-targets">
            {named.map((target) => (
              <li key={target.real} class="agent-path">
                <ExactText text={target.outside ? target.real : thread.shortPath(target.file)} />
              </li>
            ))}
          </ul>
        )}
        {/* What has not run yet has no output. */}
        <ToolContentView content={content.filter((item) => item.type !== "terminal")} thread={thread} />
      </div>
      <div class="agent-permission-actions">
        {request.turnLabel !== undefined && (
          <>
            <button class="button" data-answer="once" onClick={onClick({ type: "once" })}>
              Allow Once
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
            Reject
          </button>
        )}
      </div>
      {request.turnLabel !== undefined && more.length > 0 && (
        <details class="agent-more-options">
          <summary>More options of {thread.agentName}</summary>
          <p>The agent itself keeps these choices. Some last longer than this thread.</p>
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
