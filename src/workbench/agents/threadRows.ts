// Which thread a command is about: the one that a menu gives, that of the
// focused row in the list of threads, or the one that the user works with.

import { AgentSession } from "../../agent-host/session";
import { rowKind } from "../ui/rowKind";
import { currentThread } from "./agentsService";

export const threadRows = rowKind<AgentSession>("twominal.agents.threadFocused");

export const threadOf = (given: unknown): AgentSession | undefined => (given instanceof AgentSession ? given : (threadRows.focused() ?? currentThread.peek()));

/** For the `run` of a command that does something with a thread. */
export const onThread = (run: (thread: AgentSession) => unknown) => (given?: unknown) => {
  const thread = threadOf(given);
  return thread && run(thread);
};
