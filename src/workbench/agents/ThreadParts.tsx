// What the Agents view and the Harness both show of a thread: its plan, what
// went wrong in it, its menu, and taking what is dropped on it.

import { useCallback, useState } from "preact/hooks";
import type { AgentSession } from "../../agent-host/session";
import type { Problem } from "../../agent-host/problems";
import { RESOURCES_DRAG_TYPE } from "../editor/Tabs";
import { notifications } from "../notifications/notifications";
import { showContextMenu } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { useDragEnd } from "../ui/useDragEnd";
import { agentHost, chooseMethod, newThread, openAgentsPage, renameThread, showThread } from "./agentsService";
import { focusComposer, type ComposerPlace } from "./Composer";
import { attach, droppedAttachments, pathAttachments } from "./context";
import { addLane, closeLane, openAsLane } from "./harness/harnessService";
import { reviewLane, saveHandoff } from "./harness/laneWork";
import { duration } from "./agentText";
import { useSeconds } from "./parts";
import { deleteThread, discardWorktree, mergeWorktree, openWorktreeTerminal } from "./worktree";

export function Action({ icon, title, run }: { icon: string; title: string; run: () => void }) {
  return (
    <button class="action-button" title={title} aria-label={title} onClick={run}>
      <Codicon name={icon} />
    </button>
  );
}

/** Something was said in it, or it began outside this app. From then on it stays where it works. Follows signals. */
export function hasBegun(thread: AgentSession): boolean {
  void thread.transcript.length.value;
  return thread.imported || thread.transcript.items.some((item) => item.entry.peek().type === "user");
}

/** The lanes whose answers it waits for (SRS HAR-4, HAR-8). `back` takes the focus once there is nothing to stop. */
export function WaitView({ thread, back }: { thread: AgentSession; back: () => void }) {
  // In a turn it does something else meanwhile.
  const shown = thread.status.value === "waiting";
  useSeconds(shown);
  if (!shown) return null;
  const { messages } = agentHost();
  const waits = messages.waitsOf(thread);
  const lanes = [...new Set(waits.map((wait) => wait.lane))];
  return (
    <section class="agent-wait" aria-label="Waiting">
      <Codicon name="watch" />
      <span class="agent-wait-text">
        <span role="status">Waiting for {new Intl.ListFormat("en").format(lanes)}</span>
        <span class="agent-wait-time"> · {duration(Date.now() - Math.min(...waits.map((wait) => wait.since)))}</span>
      </span>
      <button
        class="link-button"
        title="It does not go on by itself then. What it asked for is done all the same."
        onClick={() => {
          messages.stopWaiting(thread);
          back();
        }}
      >
        Stop Waiting
      </button>
    </section>
  );
}

/** `place` is where the menu opens: each surface leads to the other. `open` is for where the thread is only a row. */
export function threadMenu(thread: AgentSession, place: ComposerPlace, open?: () => void): void {
  const status = thread.status.peek();
  const { harness } = agentHost();
  const lane = harness.laneOf(thread);
  const last = harness.lanes.peek().length - 1;
  const at = harness.lanes.peek().findIndex((other) => other.thread === thread);
  void showContextMenu([
    ...(open ? [{ label: "Open", run: open }] : []),
    place === "harness" ? { label: "Open in the Agents View", run: () => showThread(thread) } : { label: lane ? `Go to the Lane ${lane.name}` : "Open as a Lane in the Harness", run: () => openAsLane(thread) },
    ...(place === "harness"
      ? [
          { label: "Move Left", enabled: at > 0, run: () => harness.move(thread, -1) },
          { label: "Move Right", enabled: at < last, run: () => harness.move(thread, 1) },
        ]
      : []),
    "-",
    ...(place === "harness" ? [{ label: "Let Another Lane Review the Changes…", run: () => void reviewLane(thread) }] : []),
    { label: "Save Handoff", enabled: hasBegun(thread), run: () => void saveHandoff(thread) },
    "-",
    { label: "Rename…", run: () => renameThread(thread) },
    { label: "Stop Agent", enabled: status !== "stopped" && status !== "error", run: () => thread.stop() },
    ...(thread.worktree.peek()
      ? [
          "-" as const,
          { label: "Merge Worktree Back…", run: () => mergeWorktree(thread) },
          { label: "Open Terminal in Worktree", run: () => openWorktreeTerminal(thread) },
          { label: "Discard Worktree…", run: () => discardWorktree(thread) },
        ]
      : []),
    "-",
    ...(place === "harness" ? [{ label: "Close Lane", run: () => closeLane(thread) }] : []),
    { label: place === "harness" ? "Delete Thread…" : "Delete…", run: () => deleteThread(thread) },
  ]);
}

async function addDropped(thread: AgentSession, place: ComposerPlace, paths: readonly string[], data: DataTransfer): Promise<void> {
  // All of it has to be taken before this waits for something.
  const entries = [...data.items].filter((item) => item.kind === "file");
  const folder = entries.some((item) => item.webkitGetAsEntry()?.isDirectory);
  const files = paths.length || folder ? [] : [...data.files];
  if (folder && !paths.length) notifications.info("A folder can be added from the Explorer, or with @ in the message.");
  attach(thread, paths.length ? await pathAttachments(paths) : await droppedAttachments(files));
  focusComposer(place);
}

/** Files that are dropped on an element go along with the next message. */
export function useDrop(thread: AgentSession, place: ComposerPlace) {
  const [over, setOver] = useState(false);
  useDragEnd(useCallback(() => setOver(false), []));
  return {
    over,
    onDragOver(e: DragEvent) {
      const types = e.dataTransfer?.types ?? [];
      if (!types.includes(RESOURCES_DRAG_TYPE) && !types.includes("Files")) return;
      e.preventDefault();
      // Or the editor area offers to open it there.
      e.stopPropagation();
      e.dataTransfer!.dropEffect = "copy";
      setOver(true);
    },
    onDragLeave(e: DragEvent) {
      if (!(e.relatedTarget instanceof Node && (e.currentTarget as Node).contains(e.relatedTarget))) setOver(false);
    },
    onDrop(e: DragEvent) {
      setOver(false);
      const data = e.dataTransfer;
      if (!data) return;
      const paths = data.getData(RESOURCES_DRAG_TYPE);
      if (!paths && !data.types.includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      void addDropped(thread, place, paths ? (JSON.parse(paths) as string[]) : [], data);
    },
  };
}

const PLAN_STATUS = {
  pending: { icon: "circle-outline", label: "To do" },
  in_progress: { icon: "arrow-right", label: "In progress" },
  completed: { icon: "check", label: "Done" },
} as const;

/** Whether the user opened or closed the plan, by thread. */
const planChoices = new WeakMap<AgentSession, boolean>();

/** What the agent is about to do and how far it is (AP-9). It is open while the agent works, unless the user closes it. */
export function PlanView({ thread }: { thread: AgentSession }) {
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
export function ProblemView({ problem, thread, place }: { problem: Problem; thread: AgentSession; place: ComposerPlace }) {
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
            <button class="button" onClick={() => void (place === "harness" ? addLane(thread.agentId) : newThread(thread.agentId))}>
              {place === "harness" ? "New Lane" : "New Thread"}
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
