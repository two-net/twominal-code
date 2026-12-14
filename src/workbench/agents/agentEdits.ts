// Edits that extensions make for an agent: in a tool that it uses, or as the
// participant that is the agent. The extension host says with each edit for
// which work it is. The thread has it saved, recorded and reviewed as what an
// agent writes itself (ARC-4).

import type { AgentEdits } from "../../agent-host/extensionTools";

const works = new Map<number, AgentEdits>();
let last = 0;

/** Has the extension host do something for an agent. `work` tells it the number. */
export async function workForAgent<T>(edits: AgentEdits, work: (number: number) => Promise<T>): Promise<T> {
  const number = ++last;
  works.set(number, edits);
  try {
    return await work(number);
  } finally {
    works.delete(number);
  }
}

/** How to make an edit of that work. Undefined if it is for no agent, or comes after the work is done: then it is the extension's own. */
export const agentEdits = (work: number | undefined): AgentEdits | undefined => (work === undefined ? undefined : works.get(work));
