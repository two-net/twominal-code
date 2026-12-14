// What the user does in the Harness (SRS HAR-1 to HAR-7): opening it, adding
// and closing lanes, and going from one to the other. Which threads are lanes
// is in src/agent-host/harness.ts; the page is in HarnessPage.tsx.

import { computed, effect, signal } from "@preact/signals";
import type { KeptLane, Lane } from "../../../agent-host/harness";
import type { AgentSession } from "../../../agent-host/session";
import { t } from "../../../base/l10n";
import { errorMessage } from "../../../platform/ipc";
import { editors, type CustomInput } from "../../editor/editors";
import { notifications } from "../../notifications/notifications";
import { quickInput, type QuickPickItem } from "../../quickinput/quickinput";
import { workspaceMemento } from "../../session/session";
import { agentHost, agentItem, chooseFolder, HARNESS_PAGE_ID, openAgentsPage, showThread, surface } from "../agentsService";
import { ago, STATUS } from "../agentText";
import { draftOf, focusComposer } from "../Composer";
import { isEmpty } from "../worktree";

const KEPT = "agents.harness.lanes";

// ---- The page ----

/** Set by the contribution, which knows the page. */
let pageInput: () => CustomInput;
export function setHarnessPage(input: () => CustomInput): void {
  pageInput = input;
}

const pageOpen = computed(() => editors.groups.value.some((group) => group.editors.value.some((entry) => entry.input.id === HARNESS_PAGE_ID)));
/** It is the tab that a group shows. */
export const harnessVisible = computed(() => editors.groups.value.some((group) => group.active.value?.input.id === HARNESS_PAGE_ID));

export function openHarness(): void {
  surface.value = "harness";
  editors.openInput(pageInput(), { preview: false });
  focusComposer("harness");
}

const harness = () => agentHost().harness;

/** Whether a thread can be seen in the Harness now: its lane may be out of view to the side. */
export function laneInView(thread: AgentSession): boolean {
  if (!harnessVisible.value) return false;
  const lane = laneElement(thread);
  const box = lane?.parentElement?.getBoundingClientRect();
  const { left, right } = lane?.getBoundingClientRect() ?? { left: 0, right: 0 };
  return !!box && left < box.right - 40 && right > box.left + 40;
}

export function laneElement(thread: Pick<AgentSession, "id">): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>("[data-lane]")].find((lane) => lane.dataset.lane === thread.id);
}

/** Shows a thread where it is worked with: as a lane if it is one and the Harness is open, or else in the Agents view. */
export function reveal(thread: AgentSession, focus = true): void {
  if (!harness().laneOf(thread) || !pageOpen.peek()) return showThread(thread, focus);
  harness().activate(thread);
  openHarness();
}

// ---- Lanes ----

function load(thread: AgentSession): void {
  void thread.load().catch((error) => notifications.error(t("Cannot read the thread: {0}", errorMessage(error))));
}

/** Any thread can be a lane (HAR-7). It is the same one: what it does is seen in both places. */
export function openAsLane(thread: AgentSession): void {
  load(thread);
  harness().add(thread);
  openHarness();
}

/** A new lane with an agent that is installed. An agent can have several. */
export async function addLane(agentId: string): Promise<Lane | undefined> {
  const folder = await chooseFolder();
  if (!folder) return undefined;
  const thread = agentHost().create(agentId, folder);
  openAsLane(thread);
  // Its models and modes are known only once it runs.
  void thread.start();
  return harness().laneOf(thread);
}

interface LaneItem extends QuickPickItem {
  run(): unknown;
}

/** The lane picker (HAR-2). */
export async function pickLane(): Promise<void> {
  const { catalog, threads } = agentHost();
  const ready = catalog.ready.peek();
  const others = threads.peek().filter((thread) => !harness().laneOf(thread));
  const items: LaneItem[] = [
    ...ready.map((entry) => ({ ...agentItem(entry), run: () => addLane(entry.id) })),
    ...others.map((thread, index) => ({
      label: thread.title.peek() || t("New Thread"),
      description: `${thread.agentName} · ${ago(thread.updated.peek())}`,
      icon: STATUS[thread.status.peek()].icon,
      ...(index === 0 ? { separator: t("Threads") } : {}),
      run: () => openAsLane(thread),
    })),
    { label: t("Manage Agents…"), icon: "gear", separator: "", run: openAgentsPage },
  ];
  if (!ready.length && !others.length) return openAgentsPage();
  const picked = await quickInput.pick(items, { placeholder: t("Add a lane: a new one of an agent, or a thread that there is"), matchOnDescription: true, keepOrder: true });
  await picked?.run();
}

/** Takes a lane out of the Harness. Its thread and its agent go on, unless nothing was said in it. */
export function closeLane(thread: AgentSession): void {
  harness().remove(thread);
  if (isEmpty(thread) && !draftOf(thread).peek().trim()) void agentHost().delete(thread).catch((error) => notifications.error(errorMessage(error)));
  focusComposer("harness");
}

function goTo(lane: Lane | undefined): void {
  if (!lane) return;
  harness().activate(lane.thread);
  focusComposer("harness");
}

/** The lane to the right of the active one, or to the left. The row goes round. */
export function stepLane(step: 1 | -1): void {
  const lanes = harness().lanes.peek();
  const at = lanes.findIndex((lane) => lane.thread === harness().active.peek()?.thread);
  goTo(lanes[(at + step + lanes.length) % lanes.length]);
}

/** `number` is counted from 1. */
export function goToLane(number: number): void {
  goTo(harness().lanes.peek()[number - 1]);
}

/** The lanes after the active one, and then those before it. */
function others(): Lane[] {
  const lanes = harness().lanes.peek();
  const at = lanes.findIndex((lane) => lane.thread === harness().active.peek()?.thread);
  return [...lanes.slice(at + 1), ...lanes.slice(0, at)];
}

/** The next lane that cannot go on without the user: one that asks, then one with a problem, then one that is done. */
export function nextWaiting(): void {
  for (const status of ["permission", "error", "idle"] as const) {
    const lane = others().find(({ thread }) => thread.status.peek() === status);
    if (lane) return goTo(lane);
  }
  notifications.info(t("No other lane waits for you."));
}

// ---- Last time ----

/** The lanes there were last, as far as their threads are still there. Follows the threads. */
export function lastLanes(): KeptLane[] {
  const known = new Set(agentHost().threads.value.map((thread) => thread.id));
  return (workspaceMemento.get<KeptLane[]>(KEPT) ?? []).filter((lane) => known.has(lane.thread));
}

/** Nothing starts by itself (HAR-2): each agent starts with the next message to it. */
export function bringBack(): void {
  const lanes = lastLanes();
  for (const { thread: id, name } of lanes) {
    const thread = agentHost().thread(id);
    if (!thread) continue;
    load(thread);
    harness().add(thread, name);
  }
  if (lanes.length) goToLane(1);
}

export function startHarness(): void {
  effect(() => {
    const lanes = harness().kept();
    // Those of last time are kept until there are new ones.
    if (lanes.length) workspaceMemento.set(KEPT, lanes);
  });
  effect(() => {
    if (!pageOpen.value) surface.value = "view";
  });
}

// ---- Conflicts (HAR-11) ----

/** The lanes for which the user has seen that they share their files. */
const seen = signal<ReadonlySet<string>>(new Set());
export const sharingIsNews = computed(() => harness().sharing.value.some(({ thread }) => !seen.value.has(thread.id)));
export function dismissSharing(): void {
  seen.value = new Set([...seen.peek(), ...harness().sharing.peek().map(({ thread }) => thread.id)]);
}
