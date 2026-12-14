// Says so when a thread that the user does not look at is done, has failed or
// needs an answer (SRS AP-11): in the window, and through the system if
// the user is in another program.

import { effect, untracked } from "@preact/signals";
import type { AgentSession, SessionStatus } from "../../agent-host/session";
import type { TurnEntry } from "../../agent-host/transcript";
import { t } from "../../base/l10n";
import { announce } from "../accessibility/announce";
import { settingValue } from "../config/settingValue";
import { notifications } from "../notifications/notifications";
import { notifyOutside } from "../notifications/systemNotifications";
import { viewContainerVisible } from "../views/views";
import { agentHost, AGENTS_VIEW_ID, shownThread } from "./agentsService";
import { harnessVisible, laneInView, reveal } from "./harness/harnessService";

export const NOTIFICATIONS_SETTING = "twominal.agents.notifications";

type News = "permission" | "finished" | "failed";

const inView = (thread: AgentSession) => (shownThread.value === thread && viewContainerVisible(AGENTS_VIEW_ID)) || laneInView(thread);

/** What a change of the status means to somebody who does not look. */
export function newsOf(before: SessionStatus | undefined, now: SessionStatus, stopReason: string | undefined): News | undefined {
  if (before === undefined || before === now) return undefined;
  if (now === "permission") return "permission";
  if (now === "error") return "failed";
  if (now !== "idle" || (before !== "busy" && before !== "permission")) return undefined;
  // Who stopped it knows.
  if (stopReason === "cancelled") return undefined;
  return stopReason === "error" ? "failed" : "finished";
}

const HEADLINE: Record<News, (agent: string) => string> = {
  permission: (agent) => t("{0} needs your permission", agent),
  finished: (agent) => t("{0} has finished", agent),
  failed: (agent) => t("{0} has a problem", agent),
};

function lastTurn(thread: AgentSession): TurnEntry | undefined {
  const last = thread.transcript.items.at(-1)?.entry.peek();
  return last?.type === "turn" ? last : undefined;
}

/** So much of an answer is announced. The rest is in the transcript. */
const SAID = 500;

/** What the agent wrote last in the turn that just ended, without the signs of Markdown. */
function answerOf({ transcript }: AgentSession): string {
  for (let i = transcript.items.length - 1; i >= 0; i--) {
    const entry = transcript.items[i].entry.peek();
    if (entry.type === "user") break;
    if (entry.type !== "agent") continue;
    const text = entry.parts.flatMap((part) => (part.type === "text" ? part.text : [])).join("\n");
    const plain = text.replace(/^```.*$/gm, "").replace(/[`*_#]+/g, "").trim();
    return plain.length > SAID ? `${plain.slice(0, SAID)}…` : plain;
  }
  return "";
}

/** The user hears of it in another way: the lane that it was for goes on and is done later, and a handoff is saved. */
function toldElsewhere(thread: AgentSession, turn: TurnEntry | undefined): boolean {
  const from = turn?.began === undefined ? undefined : thread.transcript.senderOf(turn.began);
  return from !== undefined && (from.kind === undefined || from.kind === "handoff");
}

export function startNotifying(): void {
  const before = new Map<string, SessionStatus>();
  const toasts = new Map<string, { id: number; news: News }>();
  const close = (thread: string) => {
    const toast = toasts.get(thread);
    if (!toast) return;
    toasts.delete(thread);
    notifications.close(toast.id);
  };

  const tell = async (thread: AgentSession, news: News) => {
    const headline = HEADLINE[news](agentHost().harness.laneOf(thread)?.name ?? thread.agentName);
    // Who sees the thread sees it there. What it asks, its card says.
    if (news !== "permission" && untracked(() => inView(thread))) announce([headline, news === "finished" && answerOf(thread)].filter(Boolean).join(". "));
    const wanted = settingValue<string>(NOTIFICATIONS_SETTING, "all");
    if (wanted === "off") return;
    const title = thread.title.peek() || t("New Thread");
    if (!untracked(() => inView(thread))) {
      close(thread.id);
      const id = notifications.notify(news === "finished" ? "info" : "warning", `${headline}: “${title}”`, { actions: [{ label: t("Show"), run: () => reveal(thread) }] });
      toasts.set(thread.id, { id, news });
    }
    if (wanted !== "all") return;
    // By then it may be deleted.
    const show = () => agentHost().threads.peek().includes(thread) && reveal(thread);
    await notifyOutside(headline, title, show).catch(() => undefined);
  };

  effect(() => {
    const threads = agentHost().threads.value;
    const changed: [AgentSession, SessionStatus | undefined, SessionStatus][] = [];
    for (const thread of threads) {
      const now = thread.status.value;
      if (before.get(thread.id) !== now) changed.push([thread, before.get(thread.id), now]);
      before.set(thread.id, now);
    }
    const ids = new Set(threads.map((thread) => thread.id));
    for (const id of before.keys()) if (!ids.has(id)) before.delete(id);
    untracked(() => {
      for (const id of [...toasts.keys()]) if (!ids.has(id)) close(id);
      for (const [thread, was, now] of changed) {
        // It was answered, or goes on.
        if (toasts.get(thread.id)?.news === "permission" || now === "busy") close(thread.id);
        // How the turn ended is written down right after the status.
        queueMicrotask(() => {
          const turn = lastTurn(thread);
          const news = newsOf(was, now, turn?.stopReason);
          if (!news || thread.status.peek() !== now || (news === "finished" && (thread.goesOn || toldElsewhere(thread, turn)))) return;
          void tell(thread, news);
        });
      }
    });
  });
  // Seen: there is no need to say it any more.
  effect(() => {
    const thread = shownThread.value;
    if (thread && inView(thread)) untracked(() => close(thread.id));
  });
  effect(() => {
    // Going to a lane brings it into view.
    const lane = agentHost().harness.active.value;
    if (lane && harnessVisible.value) untracked(() => close(lane.thread.id));
  });
}
