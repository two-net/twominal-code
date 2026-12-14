// What the Agents view and the Harness both show of a thread: its plan, what
// went wrong in it, its menu, and taking what is dropped on it.

import { signal } from "@preact/signals";
import { useCallback, useState } from "preact/hooks";
import type { AgentSession } from "../../agent-host/session";
import type { Problem } from "../../agent-host/problems";
import { list, t } from "../../base/l10n";
import { RESOURCES_DRAG_TYPE } from "../editor/Tabs";
import { notifications } from "../notifications/notifications";
import { showContextMenu } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { canPlace, isNamed, pathsOfDrop } from "../ui/systemDrop";
import { useDragEnd } from "../ui/useDragEnd";
import { agentHost, chooseMethod, newThread, openAgentsPage } from "./agentsService";
import { focusComposer, type ComposerPlace } from "./Composer";
import { attach, droppedAttachments, isPicture, pathAttachments, picturesAt } from "./context";
import { addLane } from "./harness/harnessService";
import { duration } from "./agentText";
import { OfflineReason, useSeconds } from "./parts";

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
    <section class="agent-wait" aria-label={t("Waiting")}>
      <Codicon name="watch" />
      <span class="agent-wait-text">
        <span role="status">{t("Waiting for {0}", list(lanes))}</span>
        <span class="agent-wait-time"> · {duration(Date.now() - Math.min(...waits.map((wait) => wait.since)))}</span>
      </span>
      <button
        class="link-button"
        title={t("It does not go on by itself then. What it asked for is done all the same.")}
        onClick={() => {
          messages.stopWaiting(thread);
          back();
        }}
      >
        {t("Stop Waiting")}
      </button>
    </section>
  );
}

/** `place` is where the menu opens: each surface leads to the other. `listed`: the thread is only a row there. */
export function threadMenu(thread: AgentSession, place: ComposerPlace, listed = false): void {
  const status = thread.status.peek();
  const { harness } = agentHost();
  const lane = harness.laneOf(thread);
  const last = harness.lanes.peek().length - 1;
  const at = harness.lanes.peek().findIndex((other) => other.thread === thread);
  const args = [thread];
  const item = (label: string, command: string, enabled = true) => ({ label, enabled, command: `twominal.${command}`, args });
  void showContextMenu([
    ...(listed ? [item(t("Open"), "agents.openThread")] : []),
    place === "harness" ? item(t("Open in the Agents View"), "agents.openInView") : item(lane ? t("Go to the Lane {0}", lane.name) : t("Open as a Lane in the Harness"), "agents.openAsLane"),
    ...(place === "harness" ? [item(t("Move Left"), "harness.moveLaneLeft", at > 0), item(t("Move Right"), "harness.moveLaneRight", at < last)] : []),
    "-",
    ...(place === "harness" ? [item(t("Let Another Lane Review the Changes…"), "harness.review")] : []),
    item(t("Save Handoff"), "agents.saveHandoff", hasBegun(thread)),
    "-",
    item(t("Rename…"), "agents.renameThread"),
    item(t("Stop Agent"), "agents.stopAgent", status !== "stopped" && status !== "error"),
    ...(thread.worktree.peek() ? ["-" as const, item(t("Merge Worktree Back…"), "agents.mergeWorktree"), item(t("Open Terminal in Worktree"), "agents.openWorktreeTerminal"), item(t("Discard Worktree…"), "agents.discardWorktree")] : []),
    "-",
    ...(place === "harness" ? [item(t("Close Lane"), "harness.closeLane")] : []),
    item(place === "harness" ? t("Delete Thread…") : t("Delete…"), "agents.deleteThread"),
  ]);
}

async function addDropped(thread: AgentSession, place: ComposerPlace, paths: readonly string[], data: DataTransfer): Promise<void> {
  // All of it has to be taken before this waits for something.
  const entries = [...data.items].filter((item) => item.kind === "file");
  const folder = entries.some((item) => item.webkitGetAsEntry()?.isDirectory);
  let files = [...data.files];
  const places = paths.length ? paths : await pathsOfDrop(data);
  if (!files.length && !paths.length) files = await picturesAt(places);
  // A picture goes along itself, so that the agent sees it.
  const pictures = paths.length ? [] : files.filter(isPicture);
  if (places.length) attach(thread, [...(await droppedAttachments(pictures)), ...(await pathAttachments(places.filter((path) => !pictures.some(({ name }) => isNamed(path, name)))))]);
  else if (folder) notifications.info(t("A folder can be added from the Explorer, or with @ in the message."));
  else attach(thread, await droppedAttachments(files));
  focusComposer(place);
}

/** Files that are dropped on an element go along with the next message. */
export function useDrop(thread: AgentSession, place: ComposerPlace) {
  const [over, setOver] = useState(false);
  useDragEnd(useCallback(() => setOver(false), []));
  return {
    over,
    onDragOver(e: DragEvent) {
      if (!e.dataTransfer?.types.includes(RESOURCES_DRAG_TYPE) && !canPlace(e.dataTransfer)) return;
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
      if (!paths && !canPlace(data)) return;
      e.preventDefault();
      e.stopPropagation();
      void addDropped(thread, place, paths ? (JSON.parse(paths) as string[]) : [], data);
    },
  };
}

const PLAN_STATUS = {
  pending: { icon: "circle-outline", label: t("To do") },
  in_progress: { icon: "arrow-right", label: t("In progress") },
  completed: { icon: "check", label: t("Done") },
} as const;

/** Whether the user opened or closed the plan, by thread. */
const planChoices = signal<ReadonlyMap<AgentSession, boolean>>(new Map());
const planOpen = (thread: AgentSession) => planChoices.value.get(thread) ?? (thread.status.value === "busy" || thread.status.value === "permission");
export const togglePlan = (thread: AgentSession): void => void (planChoices.value = new Map(planChoices.peek()).set(thread, !planOpen(thread)));

/** What the agent is about to do and how far it is (AP-9). It is open while the agent works, unless the user closes it. */
export function PlanView({ thread }: { thread: AgentSession }) {
  const plan = thread.transcript.plan.value;
  const open = planOpen(thread);
  if (!plan.length) return null;
  const done = plan.filter((entry) => entry.status === "completed").length;
  const current = plan.find((entry) => entry.status === "in_progress");
  return (
    <div class="agent-plan">
      <button class="agent-disclosure" aria-expanded={open} onClick={() => togglePlan(thread)}>
        <Codicon name={open ? "chevron-down" : "chevron-right"} />
        <span class="agent-tool-title">
          {t("Plan, {0} of {1} done", done, plan.length)}
          {!open && current ? `: ${current.content}` : ""}
        </span>
      </button>
      {open && (
        <ul role="list">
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
        <OfflineReason problem={problem} />
        <div class="agent-problem-actions">
          {kind === "signIn" && methods?.length ? (
            <button class="button" onClick={() => void signIn()}>
              {t("Sign In")}
            </button>
          ) : null}
          {(kind === "install" || kind === "update" || kind === "node") && (
            <button class="button" onClick={openAgentsPage}>
              {t("Open Agents Page")}
            </button>
          )}
          {kind === "cannotResume" ? (
            <button class="button" onClick={() => void (place === "harness" ? addLane(thread.agentId) : newThread(thread.agentId))}>
              {place === "harness" ? t("New Lane") : t("New Thread")}
            </button>
          ) : (
            <button class="button secondary" onClick={() => void thread.restart()}>
              {kind === "ended" ? t("Restart") : t("Try Again")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
