// The Agents view (SRS AP-1), docked beside the code: the list of threads, or
// one thread with its plan, transcript, what it asks and the box to write in.

import { useEffect, useState } from "preact/hooks";
import type { AgentSession } from "../../agent-host/session";
import type { Problem } from "../../agent-host/problems";
import { executeCommand } from "../commands";
import { showContextMenu } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { moveBetweenRows } from "../ui/rowKeys";
import { workspaceFolders } from "../workspace";
import { agentHost, chooseMethod, deleteThread, newThread, openAgentsPage, renameThread, resumeFromAgent, showThread, shownThread, switchThread } from "./agentsService";
import { ago, STATUS } from "./agentText";
import { Composer, useDrafts } from "./Composer";
import { ModeBadge, StatusIcon } from "./parts";
import { PermissionCard } from "./PermissionCard";
import { ChangesBar } from "./review/ThreadChanges";
import { TranscriptView } from "./TranscriptView";

export function AgentsActions() {
  const thread = shownThread.value;
  return (
    <>
      {thread && <Action icon="list-unordered" title="Show All Threads" run={() => showThread(undefined)} />}
      <Action icon="add" title="New Thread" run={() => void newThread()} />
      <Action icon="settings-gear" title="Manage Agents" run={openAgentsPage} />
    </>
  );
}

function Action({ icon, title, run }: { icon: string; title: string; run: () => void }) {
  return (
    <button class="action-button" title={title} aria-label={title} onClick={run}>
      <Codicon name={icon} />
    </button>
  );
}

export function AgentsView() {
  const { threads } = agentHost();
  useDrafts(threads.value);
  const thread = shownThread.value;
  return thread ? <ThreadView key={thread.id} thread={thread} /> : <ThreadList threads={threads.value} />;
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

function threadMenu(thread: AgentSession, open?: () => void): void {
  const status = thread.status.peek();
  void showContextMenu([
    ...(open ? [{ label: "Open", run: open }] : []),
    { label: "Rename…", run: () => renameThread(thread) },
    { label: "Stop Agent", enabled: status !== "stopped" && status !== "error", run: () => thread.stop() },
    "-",
    { label: "Delete…", run: () => deleteThread(thread) },
  ]);
}

function ThreadRow({ thread, first }: { thread: AgentSession; first: boolean }) {
  const status = thread.status.value;
  const title = thread.title.value || "New Thread";
  const menu = () => threadMenu(thread, () => showThread(thread));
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
            <ModeBadge mode={thread.mode.value} />
          </div>
          <div class="agent-thread-detail">
            {thread.agentName}
            {status !== "stopped" && ` · ${STATUS[status].label}`} · {ago(thread.updated.value)}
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
  return (
    <div class="agent-thread">
      <header class="agent-thread-header">
        <StatusIcon status={status} />
        <div class="agent-thread-text">
          <div class="agent-thread-title">
            <button class="agent-thread-switch" title={`${title} (switch to another thread)`} aria-label={`${title}, switch to another thread`} aria-haspopup="dialog" onClick={() => void switchThread()}>
              <span>{title}</span>
              <Codicon name="chevron-down" />
            </button>
            <ModeBadge mode={thread.mode.value} />
          </div>
          <div class="agent-thread-detail" role="status">
            {thread.agentName} · {STATUS[status].label}
          </div>
        </div>
        <Action icon="ellipsis" title="More Actions for This Thread" run={() => threadMenu(thread)} />
      </header>
      <PlanView thread={thread} />
      {thread.loaded.value ? <TranscriptView thread={thread} /> : <div class="agent-transcript" />}
      {problem && <ProblemView problem={problem} thread={thread} />}
      {pending.length > 0 && <PermissionCard key={pending[0].id} request={pending[0]} thread={thread} waiting={pending.length} />}
      <ChangesBar thread={thread} />
      <Composer thread={thread} />
    </div>
  );
}

const PLAN_STATUS = {
  pending: { icon: "circle-outline", label: "To do" },
  in_progress: { icon: "arrow-right", label: "In progress" },
  completed: { icon: "check", label: "Done" },
} as const;

/** Whether the user opened or closed the plan, by thread. */
const planChoices = new WeakMap<AgentSession, boolean>();

/** What the agent is about to do and how far it is (AP-9). It is open while the agent works, unless the user closes it. */
function PlanView({ thread }: { thread: AgentSession }) {
  const plan = thread.transcript.plan.value;
  const [choice, setChoice] = useState(planChoices.get(thread));
  const status = thread.status.value;
  if (!plan.length) return null;
  const open = choice ?? (status === "busy" || status === "permission");
  const setOpen = (value: boolean) => {
    planChoices.set(thread, value);
    setChoice(value);
  };
  const done = plan.filter((entry) => entry.status === "completed").length;
  const current = plan.find((entry) => entry.status === "in_progress");
  return (
    <div class="agent-plan">
      <button class="agent-disclosure" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Codicon name={open ? "chevron-down" : "chevron-right"} />
        <span class="agent-tool-title">
          Plan, {done} of {plan.length} done{!open && current ? `: ${current.content}` : ""}
        </span>
      </button>
      {open && (
        <ul>
          {plan.map((entry, index) => (
            <li key={index} class={`agent-plan-${entry.status}`}>
              <Codicon name={PLAN_STATUS[entry.status].icon} aria-label={PLAN_STATUS[entry.status].label} title={PLAN_STATUS[entry.status].label} />
              <span>{entry.content}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What went wrong, and the one thing to do about it (ACP-10). */
function ProblemView({ problem, thread }: { problem: Problem; thread: AgentSession }) {
  const { kind, message, advice, methods } = problem;
  const signIn = async () => {
    const method = await chooseMethod(thread.agentName, methods ?? []);
    if (method) await thread.signIn(method);
  };
  return (
    <div class="agent-problem" role="alert">
      <Codicon name="error" />
      <div>
        <p class="agent-plain">{message}</p>
        {advice && <p>{advice}</p>}
        <div class="agent-problem-actions">
          {kind === "signIn" && methods?.length ? (
            <button class="button" onClick={() => void signIn()}>
              Sign In
            </button>
          ) : null}
          {(kind === "install" || kind === "update" || kind === "node") && (
            <button class="button" onClick={openAgentsPage}>
              Open Agents Page
            </button>
          )}
          {kind === "cannotResume" ? (
            <button class="button" onClick={() => void newThread(thread.agentId)}>
              New Thread
            </button>
          ) : (
            <button class="button secondary" onClick={() => void thread.restart()}>
              {kind === "ended" ? "Restart" : "Try Again"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
