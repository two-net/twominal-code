// One lane of the Harness (SRS HAR-1): a thread with its state, its transcript
// and what it asks. What the user writes to it goes through the one box below.

import { useLayoutEffect, useRef } from "preact/hooks";
import type { Lane } from "../../../agent-host/harness";
import type { AgentSession } from "../../../agent-host/session";
import { list, plural, t } from "../../../base/l10n";
import { Codicon } from "../../ui/labels";
import { agentHost } from "../agentsService";
import { duration, STATUS } from "../agentText";
import { focusComposer } from "../Composer";
import { contextText, ModeBadge, spokenMode, StatusIcon, usageText, useSeconds } from "../parts";
import { PermissionCard } from "../PermissionCard";
import { QueueView } from "../QueueView";
import { ChangesBar } from "../review/ThreadChanges";
import { AnswerBar } from "../AnswerBar";
import { Action, hasBegun, PlanView, ProblemView, threadMenu, useDrop, WaitView } from "../ThreadParts";
import { TranscriptView } from "../TranscriptView";
import { PlaceChoice, WorktreeBadge } from "../worktree";
import { closeLane } from "./harnessService";

const back = () => focusComposer("harness");

export function LaneView({ lane: { name, thread }, active }: { lane: Lane; active: boolean }) {
  const status = thread.status.value;
  const pending = thread.pending.value;
  const problem = thread.problem.value;
  const title = thread.title.value;
  const { harness } = agentHost();
  const sharing = harness.sharing.value;
  const shares = sharing.some((other) => other.thread === thread);
  const box = useRef<HTMLElement>(null);
  const { over, ...drop } = useDrop(thread, "harness");
  useLayoutEffect(() => {
    if (active) box.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  const activate = () => harness.activate(thread);
  return (
    <section
      ref={box}
      class={`harness-lane${active ? " active" : ""}${over ? " agent-drop" : ""}`}
      data-lane={thread.id}
      // WebKit does not focus a button that is clicked. The lane takes the focus then, so that the keys of the Harness go on working.
      tabIndex={-1}
      aria-label={[name, title, STATUS[status].label, spokenMode(thread.rights.value)].filter(Boolean).join(", ")}
      aria-current={active}
      onFocusIn={activate}
      onPointerDown={activate}
      {...drop}
    >
      <header class="harness-lane-header">
        <StatusIcon status={status} />
        <div class="agent-thread-text">
          <div class="agent-thread-title">
            <span class="harness-lane-name" title={title || undefined}>
              {name}
              {title && <span class="harness-lane-title"> {title}</span>}
            </span>
            <ModeBadge mode={thread.rights.value} />
          </div>
          <div class="agent-thread-detail">
            <span>{STATUS[status].label}</span>
            <WorktreeBadge thread={thread} />
          </div>
        </div>
        {shares && <Codicon name="files" class="harness-lane-shares" title={t("Works in the same files as {0}", others(sharing, thread))} aria-label={t("Works in the same files as {0}", others(sharing, thread))} />}
        <Action icon="ellipsis" title={t("More Actions for {0}", name)} run={() => threadMenu(thread, "harness")} />
        <Action icon="close" title={t("Close {0}. Its thread stays in the Agents view.", name)} run={() => closeLane(thread)} />
        <Figures thread={thread} />
      </header>
      <PlanView thread={thread} />
      {thread.loaded.value && !hasBegun(thread) && <PlaceChoice thread={thread} />}
      {thread.loaded.value ? <TranscriptView thread={thread} /> : <div class="agent-transcript" />}
      {problem && <ProblemView problem={problem} thread={thread} place="harness" />}
      {pending.length > 0 && <PermissionCard key={pending[0].id} request={pending[0]} thread={thread} waiting={pending.length} back={back} />}
      <WaitView thread={thread} back={back} />
      <AnswerBar thread={thread} />
      <ChangesBar thread={thread} />
      <QueueView thread={thread} back={back} />
    </section>
  );
}

export const others = (lanes: readonly Lane[], thread: AgentSession) =>
  list(lanes.filter((lane) => lane.thread !== thread).map((lane) => lane.name));

/** How long the turn takes, how many tools it used, and how full the context is (HAR-12). */
function Figures({ thread }: { thread: AgentSession }) {
  const figures = thread.transcript.figures.value;
  const status = thread.status.value;
  const runs = status === "busy" || status === "permission";
  useSeconds(runs);
  const end = runs ? Date.now() : figures?.end;
  const usage = thread.usage.value;
  const context = contextText(usage);
  const turn = figures && end !== undefined && plural(figures.calls, "{1} · {0} tool call", "{1} · {0} tool calls", duration(end - figures.start));
  if (!turn && !context) return null;
  return (
    <div class="harness-figures">
      {turn && <span title={runs ? t("Time and tool calls of this turn") : t("Time and tool calls of the last turn")}>{turn}</span>}
      {context && (
        <span title={usageText(usage)}>
          {turn && " · "}
          {context}
        </span>
      )}
    </div>
  );
}
