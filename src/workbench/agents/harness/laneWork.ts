// What lanes do for each other when the user asks for it: one reviews what
// another changed (SRS HAR-9), and one goes on from where another stood
// (HAR-10). How that is done is in src/agent-host; this asks who and what.

import { handoffText, type Handoff } from "../../../agent-host/handoffs";
import type { OpenChanges } from "../../../agent-host/laneReview";
import type { AgentSession } from "../../../agent-host/session";
import { plural, t } from "../../../base/l10n";
import { errorMessage } from "../../../platform/ipc";
import { notifications } from "../../notifications/notifications";
import { quickInput, type QuickPickItem } from "../../quickinput/quickinput";
import { agentHost, agentItem, chooseFolder, confirm, currentThread, openPath } from "../agentsService";
import { ago, STATUS } from "../agentText";
import { draftOf, focusComposer } from "../Composer";
import { attach } from "../context";
import { openAsLane, openHarness } from "./harnessService";

interface TargetItem extends QuickPickItem {
  thread(): AgentSession;
}

const laneItem = (thread: AgentSession): TargetItem => ({
  label: agentHost().harness.laneOf(thread)?.name ?? (thread.title.peek() || t("New Thread")),
  description: `${thread.agentName} · ${STATUS[thread.status.peek()].label}`,
  icon: STATUS[thread.status.peek()].icon,
  thread: () => thread,
});

/** A lane that there is, or a new one of any agent. `folder` is where a new one works. */
async function pickTarget(threads: readonly AgentSession[], folder: string, placeholder: string): Promise<AgentSession | undefined> {
  const { catalog } = agentHost();
  const fresh = catalog.ready.peek().map((entry, index): TargetItem => ({ ...agentItem(entry), ...(index === 0 ? { separator: t("New lane") } : {}), thread: () => agentHost().create(entry.id, folder) }));
  const items = [...threads.map(laneItem), ...fresh];
  if (!items.length) return undefined;
  return (await quickInput.pick(items, { placeholder, matchOnDescription: true, keepOrder: true }))?.thread();
}

// ---- Review ----

/** Asks which lane reviews what this one changed. What it finds comes back here. */
export async function reviewLane(asker: AgentSession): Promise<void> {
  const host = agentHost();
  const lane = host.harness.laneOf(asker);
  if (!lane) return;
  if (["starting", "busy", "permission", "waiting"].includes(asker.status.peek())) return void notifications.info(t("{0} is not done yet. What it changed can be reviewed when it is.", lane.name));
  let changes: OpenChanges;
  try {
    changes = await host.openChanges(asker);
  } catch (error) {
    return void notifications.info(errorMessage(error));
  }
  const count = changes.files + changes.left.length;
  const others = host.harness.lanes.peek().flatMap((other) => (other === lane ? [] : [other.thread]));
  const reviewer = await pickTarget(others, asker.home, plural(count, "Who reviews the file that {1} changed?", "Who reviews the {0} files that {1} changed?", lane.name));
  if (!reviewer) return;
  if (!host.harness.laneOf(reviewer)) host.harness.add(reviewer);
  // What is found comes here.
  host.harness.activate(asker);
  try {
    host.review(asker, reviewer, changes);
  } catch (error) {
    notifications.warn(errorMessage(error));
  }
}

// ---- Handoff ----

export async function saveHandoff(thread: AgentSession): Promise<void> {
  if (!thread.transcript.items.length) return void notifications.info(t("Nothing was said in this thread yet, so there is nothing to hand over."));
  try {
    const handoff = await agentHost().handoffs.save(thread);
    if (!handoff) return;
    notifications.info(t("Handoff saved: “{0}”", handoff.title), {
      actions: [
        { label: t("Resume…"), run: () => void resumeFrom(handoff) },
        { label: t("Open"), run: () => void openPath(handoff.path) },
      ],
    });
  } catch (error) {
    notifications.warn(t("No handoff was saved. {0}", errorMessage(error)));
  }
}

async function pickHandoff(placeholder: string): Promise<Handoff | undefined> {
  const list = await agentHost().handoffs.list();
  if (!list.length) {
    notifications.info(t("There is no handoff yet. “Save Handoff” in the menu of a lane or a thread makes one."));
    return undefined;
  }
  const items = list.map((handoff) => ({
    label: handoff.title,
    description: [handoff.by, handoff.created !== undefined && ago(handoff.created)].filter(Boolean).join(" · "),
    detail: handoff.text.split("\n").find((line) => /\w/.test(line) && !line.startsWith("#"))?.slice(0, 200) ?? "",
    icon: "note",
    handoff,
  }));
  return (await quickInput.pick(items, { placeholder, matchOnDescription: true, keepOrder: true }))?.handoff;
}

export async function resumeFromHandoff(): Promise<void> {
  try {
    const handoff = await pickHandoff(t("Select the handoff to go on from"));
    if (handoff) await resumeFrom(handoff);
  } catch (error) {
    notifications.error(t("Cannot read the handoffs: {0}", errorMessage(error)));
  }
}

/** Puts a handoff into the message box of a lane. The user sends it, and can say more. */
async function resumeFrom(handoff: Handoff): Promise<void> {
  const { harness } = agentHost();
  // The one the user works with comes first. It may be a thread that is no lane.
  const current = currentThread.peek();
  const threads = [...new Set([...(current ? [current] : []), ...harness.lanes.peek().map((lane) => lane.thread)])];
  const folder = current?.home ?? (await chooseFolder());
  if (folder === undefined) return;
  const thread = await pickTarget(threads, folder, t("Who goes on from “{0}”?", handoff.title));
  if (!thread) return;
  attach(thread, [{ kind: "text", from: "handoff", name: t("Handoff: {0}", handoff.title), text: handoffText(handoff) }]);
  const draft = draftOf(thread);
  if (!draft.peek().trim()) draft.value = t("Go on from this handoff.");
  if (harness.laneOf(thread)) {
    harness.activate(thread);
    openHarness();
  } else if (thread === current) {
    focusComposer("view");
  } else {
    openAsLane(thread);
    // Its models and modes are known only once it runs.
    void thread.start();
  }
}

export async function deleteHandoff(): Promise<void> {
  try {
    const handoff = await pickHandoff(t("Select the handoff to delete"));
    if (handoff && (await confirm(`Delete the handoff “${handoff.title}”?\n\nThis cannot be undone.`, "Delete"))) await agentHost().handoffs.delete(handoff);
  } catch (error) {
    notifications.error(t("Cannot delete the handoff: {0}", errorMessage(error)));
  }
}
