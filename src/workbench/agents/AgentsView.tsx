// The Agents view (SRS AP-1), docked beside the code: the list of threads, or
// one thread with its plan, transcript, what it asks and the box to write in.

import { useEffect, useState } from "preact/hooks";
import type { AgentSession } from "../../agent-host/session";
import { executeCommand } from "../commands";
import { Codicon } from "../ui/labels";
import { moveBetweenRows } from "../ui/rowKeys";
import { workspaceFolders } from "../workspace";
import { agentHost, newThread, openAgentsPage, renameThread, resumeFromAgent, showThread, shownThread, surface, switchThread } from "./agentsService";
import { ago, STATUS } from "./agentText";
import { AnswerBar } from "./AnswerBar";
import { Composer, focusComposer, useDrafts } from "./Composer";
import { following, toggleFollow } from "./follow";
import { openHarness } from "./harness/harnessService";
import { ModeBadge, StatusIcon } from "./parts";
import { PermissionCard } from "./PermissionCard";
import { QueueView } from "./QueueView";
import { ChangesBar } from "./review/ThreadChanges";
import { Action, hasBegun, PlanView, ProblemView, threadMenu, useDrop, WaitView } from "./ThreadParts";
import { TranscriptView } from "./TranscriptView";
import { deleteThread, PlaceChoice, WorktreeBadge } from "./worktree";

export function AgentsActions() {
  const thread = shownThread.value;
  return (
    <>
      {thread && <Action icon="list-unordered" title="Show All Threads" run={() => showThread(undefined)} />}
      <Action icon="add" title="New Thread" run={() => void newThread()} />
      <Action icon="layout" title="Open the Harness: Several Agents Side by Side" run={openHarness} />
      <Action icon="settings-gear" title="Manage Agents" run={openAgentsPage} />
    </>
  );
}

export function AgentsView() {
  const { threads } = agentHost();
  useDrafts(threads.value);
  const thread = shownThread.value;
  // Commands are about the thread that the user works with.
  return (
    <div class="agents-view" onFocusIn={() => void (surface.value = "view")}>
      {thread ? <ThreadView key={thread.id} thread={thread} /> : <ThreadList threads={threads.value} />}
    </div>
  );
}

// ---- The list ----

function ThreadList({ threads }: { threads: readonly AgentSession[] }) {
  const { catalog } = agentHost();
  // The times in the list grow older.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  if (!threads.length) {
    const folder = workspaceFolders.value.length > 0;
    const ready = catalog.ready.value.length > 0;
    return (
      <div class="view-empty">
        {folder ? (
          <>
            <p>{ready ? "Agents work in this folder and ask before they change something." : "Use Claude, Gemini, GPT, Grok and other agents here, with your own accounts."}</p>
            <p>
              <button class="button" data-autofocus onClick={() => (ready ? void newThread() : openAgentsPage())}>
                {ready ? "New Thread" : "Choose an Agent"}
              </button>
            </p>
            {ready && (
              <p>
                <button class="link-button" onClick={() => void resumeFromAgent()}>
                  Resume a session from an agent…
                </button>
              </p>
            )}
          </>
        ) : (
          <>
            <p>An agent works in a folder. Open one to begin.</p>
            <p>
              <button class="button" data-autofocus onClick={() => void executeCommand("workbench.action.files.openFolder")}>
                Open Folder
              </button>
            </p>
          </>
        )}
      </div>
    );
  }
  return (
    <div class="agent-threads" role="list" aria-label="Threads" data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ".agent-thread-row")}>
      {threads.map((thread, index) => (
        <ThreadRow key={thread.id} thread={thread} first={index === 0} />
      ))}
    </div>
  );
}

function ThreadRow({ thread, first }: { thread: AgentSession; first: boolean }) {
  const status = thread.status.value;
  const title = thread.title.value || "New Thread";
  const menu = () => threadMenu(thread, "view", () => showThread(thread));
  return (
    <div role="listitem">
      <div
        class="agent-thread-row"
        role="button"
        tabIndex={0}
        data-autofocus={first || undefined}
        aria-label={`${title}, ${thread.agentName}, ${STATUS[status].label}`}
        onClick={() => showThread(thread)}
        onContextMenu={(e) => (e.preventDefault(), menu())}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            showThread(thread);
          } else if (e.key === "Delete" || (e.key === "Backspace" && e.metaKey)) {
            e.preventDefault();
            void deleteThread(thread);
          } else if (e.key === "F2") {
            e.preventDefault();
            void renameThread(thread);
          } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
            e.preventDefault();
            menu();
          }
        }}
      >
        <StatusIcon status={status} />
        <div class="agent-thread-text">
          <div class="agent-thread-title">
            <span>{title}</span>
            <ModeBadge mode={thread.rights.value} />
          </div>
          <div class="agent-thread-detail">
            {thread.agentName}
            {status !== "stopped" && ` · ${STATUS[status].label}`} · {ago(thread.updated.value)}
            <WorktreeBadge thread={thread} />
          </div>
        </div>
      </div>
    </div>
  );
}

// ---- One thread ----

function ThreadView({ thread }: { thread: AgentSession }) {
  const status = thread.status.value;
  const pending = thread.pending.value;
  const problem = thread.problem.value;
  const title = thread.title.value || "New Thread";
  // Where it works is chosen before the first message.
  const begun = hasBegun(thread);
  const { over, ...drop } = useDrop(thread, "view");
  return (
    <div class={`agent-thread${over ? " agent-drop" : ""}`} {...drop}>
      <header class="agent-thread-header">
        <StatusIcon status={status} />
        <div class="agent-thread-text">
          <div class="agent-thread-title">
            <button class="agent-thread-switch" title={`${title} (switch to another thread)`} aria-label={`${title}, switch to another thread`} aria-haspopup="dialog" onClick={() => void switchThread()}>
              <span>{title}</span>
              <Codicon name="chevron-down" />
            </button>
            <ModeBadge mode={thread.rights.value} />
          </div>
          <div class="agent-thread-detail" role="status">
            {thread.agentName} · {STATUS[status].label}
            <WorktreeBadge thread={thread} />
          </div>
        </div>
        <button
          class={`action-button${following.value ? " checked" : ""}`}
          title={following.value ? "Stop following the agent" : "Follow the agent: the editor goes where it works"}
          aria-label="Follow the Agent in the Editor"
          aria-pressed={following.value}
          onClick={toggleFollow}
        >
          <Codicon name="target" />
        </button>
        <Action icon="ellipsis" title="More Actions for This Thread" run={() => threadMenu(thread, "view")} />
      </header>
      <PlanView thread={thread} />
      {thread.loaded.value && !begun && <PlaceChoice thread={thread} />}
      {thread.loaded.value ? <TranscriptView thread={thread} /> : <div class="agent-transcript" />}
      {problem && <ProblemView problem={problem} thread={thread} place="view" />}
      {pending.length > 0 && <PermissionCard key={pending[0].id} request={pending[0]} thread={thread} waiting={pending.length} back={() => focusComposer("view")} />}
      <WaitView thread={thread} back={() => focusComposer("view")} />
      <AnswerBar thread={thread} />
      <ChangesBar thread={thread} />
      <QueueView thread={thread} back={() => focusComposer("view")} />
      <Composer thread={thread} />
    </div>
  );
}

