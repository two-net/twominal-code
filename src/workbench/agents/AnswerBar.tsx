// What can be done with the answer of a chat participant (SRS EXT-15): the
// buttons that the extension gave it, what to ask next, and to say whether
// it helped.

import { useState } from "preact/hooks";
import type { AgentSession } from "../../agent-host/session";
import type { FollowupData } from "../../extension-host/protocol/ai";
import { errorMessage } from "../../platform/ipc";
import { notifications } from "../notifications/notifications";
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

export function AnswerBar({ thread }: { thread: AgentSession }) {
  const extras = extrasOf(thread).value;
  const { buttons, followups, rate } = extras;
  if (!buttons.length && !followups.length && !rate) return null;
  return (
    <div class="agent-answer" role="group" aria-label="About this answer">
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
      {rate && <Rating key={thread.id} rate={rate} />}
    </div>
  );
}

/** Each answer can be rated once, and the other way after that. */
function Rating({ rate }: { rate: NonNullable<AnswerExtras["rate"]> }) {
  const [said, setSaid] = useState<{ rate: typeof rate; helpful: boolean } | undefined>(undefined);
  const now = said?.rate === rate ? said.helpful : undefined;
  const button = (helpful: boolean, icon: string, label: string) => (
    <button
      class={`action-button${now === helpful ? " checked" : ""}`}
      title={label}
      aria-label={label}
      aria-pressed={now === helpful}
      onClick={() => {
        if (now === helpful) return;
        setSaid({ rate, helpful });
        rate(helpful);
      }}
    >
      <Codicon name={icon} />
    </button>
  );
  return (
    <span class="agent-rating">
      {button(true, "thumbsup", "This Helped")}
      {button(false, "thumbsdown", "This Did Not Help")}
    </span>
  );
}
