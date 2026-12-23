// The commands by which extensions and links open a chat elsewhere (SRS
// EXT-15). Here that is a thread. "@name" at the beginning goes to the
// participant of that name. Anything else is for an agent, which acts, so it
// is only written into the box: the user sends it.

import type { AgentSession } from "../../agent-host/session";
import { t } from "../../base/l10n";
import { errorMessage } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { notifications } from "../notifications/notifications";
import { hideViewContainer, viewContainerVisible } from "../views/views";
import { AGENTS_VIEW_ID, newThread, openThreads, shownThread, showThread } from "./agentsService";
import { draftOf, focusComposer } from "./Composer";
import { agentOfParticipant, participants } from "./participants";

/** What is asked for, in the forms that extensions use. */
export function readQuery(arg: unknown): { text: string; partial: boolean } {
  if (typeof arg === "string") return { text: arg, partial: false };
  const { query, isPartialQuery } = (arg ?? {}) as { query?: unknown; isPartialQuery?: unknown };
  return { text: typeof query === "string" ? query : "", partial: isPartialQuery === true };
}

async function openChat(arg: unknown): Promise<void> {
  const { text, partial } = readQuery(arg);
  const [mention, name] = /^\s*@(\S+)\s*/.exec(text) ?? [];
  const participant = participants.peek().find((one) => one.name === name);
  if (!participant) return write(shownThread.peek() ?? (text ? await newThread() : undefined), text);
  const agent = agentOfParticipant(participant.id);
  const shown = shownThread.peek();
  const thread = shown?.agentId === agent ? shown : await newThread(agent);
  const rest = text.slice(mention!.length);
  if (!thread || !rest || partial) return write(thread, rest);
  showThread(thread);
  try {
    await thread.submit([{ type: "text", text: rest }]);
  } catch (error) {
    notifications.error(errorMessage(error));
  }
}

function write(thread: AgentSession | undefined, text: string): void {
  if (!thread) return openThreads();
  if (text) draftOf(thread).value = text;
  showThread(thread);
  focusComposer("view");
}

export function registerChatCommands(): void {
  const command = (id: string, title: string, run: (arg?: unknown) => unknown) => registerCommand({ id, title, category: t("Agents"), f1: false, run });
  command("workbench.action.chat.open", t("Open Chat"), openChat);
  command("workbench.action.chat.newChat", t("New Chat"), () => newThread());
  command("workbench.panel.chat.view.copilot.focus", t("Focus on the Chat"), () => openThreads());
  registerCommand({
    id: "workbench.action.chat.toggle",
    title: t("Toggle the Agents View"),
    category: t("Agents"),
    run: () => (viewContainerVisible(AGENTS_VIEW_ID) ? hideViewContainer(AGENTS_VIEW_ID) : openThreads()),
  });
}
