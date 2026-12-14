// What can be done with the answer of a chat participant (SRS EXT-15): the
// buttons that the extension gave it, what to ask next, and to say whether
// it helped.

import { signal } from "@preact/signals";
import type { AgentSession } from "../../agent-host/session";
import { t } from "../../base/l10n";
import type { FollowupData } from "../../extension-host/protocol/ai";
import { errorMessage } from "../../platform/ipc";
import { notifications } from "../notifications/notifications";
import { quickInput } from "../quickinput/quickinput";
import { Codicon } from "../ui/labels";
import { newThread } from "./agentsService";
import { agentOfParticipant, extrasOf, participants, type AnswerExtras } from "./participants";

async function follow(thread: AgentSession, { prompt, command, participant }: FollowupData): Promise<void> {
  const other = participant === undefined ? undefined : participants.peek().find(({ id }) => id === participant);
  const agent = other && agentOfParticipant(other.id);
  const to = agent && agent !== thread.agentId ? await newThread(agent) : thread;
  try {
    await to?.submit([{ type: "text", text: `${command ? `/${command} ` : ""}${prompt}` }]);
  } catch (error) {
    notifications.error(errorMessage(error));
  }
}

type Rate = NonNullable<AnswerExtras["rate"]>;
/** What the user said of each answer. It can be said once, and the other way after that. */
const said = signal<ReadonlyMap<Rate, boolean>>(new Map());
function say(rate: Rate, helpful: boolean): void {
  if (said.peek().get(rate) === helpful) return;
  said.value = new Map(said.peek()).set(rate, helpful);
  rate(helpful);
}

/** All that the bar offers, to choose from. */
export async function chooseAnswerAction(thread: AgentSession): Promise<void> {
  const { buttons, followups, rate } = extrasOf(thread).peek();
  const items = [
    ...buttons.map(({ title, tooltip, run }) => ({ label: title, description: tooltip, run })),
    ...followups.map((one) => ({ label: one.label ?? one.prompt, description: one.label && one.prompt, icon: "sparkle", run: () => void follow(thread, one) })),
    ...(rate ? [{ label: t("This Helped"), icon: "thumbsup", run: () => say(rate, true) }, { label: t("This Did Not Help"), icon: "thumbsdown", run: () => say(rate, false) }] : []),
  ];
  if (!items.length) return void notifications.info(t("Nothing is offered for the last answer."));
  (await quickInput.pick(items, { placeholder: t("What to do with the answer"), keepOrder: true }))?.run();
}

export function AnswerBar({ thread }: { thread: AgentSession }) {
  const extras = extrasOf(thread).value;
  const { buttons, followups, rate } = extras;
  if (!buttons.length && !followups.length && !rate) return null;
  return (
    <div class="agent-answer" role="group" aria-label={t("About this answer")}>
      {buttons.map(({ title, tooltip, run }, index) => (
        <button key={`b${index}`} class="button secondary" title={tooltip} onClick={run}>
          {title}
        </button>
      ))}
      {followups.map((one, index) => (
        <button key={`f${index}`} class="link-button agent-followup" title={one.prompt} onClick={() => void follow(thread, one)}>
          <Codicon name="sparkle" />
          {one.label ?? one.prompt}
        </button>
      ))}
      {rate && <Rating rate={rate} />}
    </div>
  );
}

function Rating({ rate }: { rate: Rate }) {
  const now = said.value.get(rate);
  const button = (helpful: boolean, icon: string, label: string) => (
    <button
      class={`action-button${now === helpful ? " checked" : ""}`}
      title={label}
      aria-label={label}
      aria-pressed={now === helpful}
      onClick={() => say(rate, helpful)}
    >
      <Codicon name={icon} />
    </button>
  );
  return (
    <span class="agent-rating">
      {button(true, "thumbsup", t("This Helped"))}
      {button(false, "thumbsdown", t("This Did Not Help"))}
    </span>
  );
}
