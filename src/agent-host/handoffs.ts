// Handoffs (SRS HAR-10): a lane's agent sums up where the work stands, and any
// other agent can go on from that. Agents cannot read each other's sessions,
// so this is made by asking for it, which works with all of them. Each is a
// Markdown file in the workspace's storage, which the user can change.

import { t } from "../base/l10n";
import { basename } from "../base/paths";
import { errorMessage, gitRoot, gitStatus, handoffDelete, handoffList, handoffWrite, type StoredHandoff } from "../platform/ipc";
import type { Harness } from "./harness";
import type { AgentSession } from "./session";
import type { Sender } from "./transcript";

export interface Handoff {
  id: string;
  /** The file. */
  path: string;
  title: string;
  /** Who wrote it, as "Claude-1 (Claude)". */
  by: string;
  /** Undefined if the file does not say so any more. */
  created?: number;
  /** What the agent wrote, or the user made of it. */
  text: string;
}

const REQUEST = "Write a handoff: sum up where this work stands, so that another agent can go on from it.";

/** The lines before the text, between two lines of dashes. The values are JSON, which is YAML, too. */
function read({ id, path, text }: StoredHandoff): Handoff {
  const head = /^---\n([^]*?)\n---\n/.exec(text.replace(/\r\n/g, "\n"));
  const values = new Map<string, unknown>();
  for (const line of head?.[1].split("\n") ?? []) {
    const [, key, value] = /^(\w+): (.*)$/.exec(line) ?? [];
    try {
      if (key) values.set(key, JSON.parse(value));
    } catch {
      // The user has changed it. The rest counts.
    }
  }
  const words = (key: string) => (typeof values.get(key) === "string" ? (values.get(key) as string) : "");
  const created = Date.parse(words("created"));
  return {
    id,
    path,
    title: words("title") || id,
    by: words("by"),
    ...(Number.isNaN(created) ? {} : { created }),
    text: (head ? text.replace(/\r\n/g, "\n").slice(head[0].length) : text).trim(),
  };
}

const slug = (title: string) =>
  title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "") || "handoff";

export class Handoffs {
  constructor(
    private readonly harness: Harness,
    private readonly git: () => Promise<string | undefined>,
  ) {}

  /** The newest first. */
  async list(): Promise<Handoff[]> {
    return (await handoffList()).map(read).sort((a, b) => (b.created ?? 0) - (a.created ?? 0));
  }

  delete(handoff: Handoff): Promise<void> {
    return handoffDelete(handoff.id);
  }

  /**
   * Asks a thread's agent for a handoff, after what it does now, and keeps it.
   * Undefined if the user stopped that; throws if it cannot be had.
   */
  async save(thread: AgentSession): Promise<Handoff | undefined> {
    const lane = this.harness.laneOf(thread)?.name ?? thread.agentName;
    // It has nothing to change for this.
    const from: Sender = { thread: thread.id, lane, kind: "handoff", mode: "ask" };
    const text = await this.ask(thread, from);
    return text === undefined ? undefined : this.keep(thread, lane, text);
  }

  private ask(thread: AgentSession, from: Sender): Promise<string | undefined> {
    return new Promise<string | undefined>((resolve, reject) => {
      const done = (settle: () => void) => {
        ended.dispose();
        removed.dispose();
        settle();
      };
      const ended = thread.onDidEndTurn((turn) => {
        if (turn.from !== from) return;
        if (turn.stopReason === "cancelled") return done(() => resolve(undefined));
        const text = thread.transcript.answerOf(turn.message);
        if (turn.stopReason !== "error" && text) return done(() => resolve(text));
        done(() => reject(new Error(thread.problem.peek()?.message ?? t("{0} wrote nothing.", from.lane))));
      });
      const removed = thread.queue.onDidRemove((item) => {
        if (item.from === from) done(() => resolve(undefined));
      });
      thread.submit([{ type: "text", text: REQUEST }], { from }).then(
        (sent) => sent || done(() => reject(new Error(thread.problem.peek()?.message ?? t("{0} does not start.", thread.agentName)))),
        (error: unknown) => done(() => reject(error as Error)),
      );
    });
  }

  private async keep(thread: AgentSession, lane: string, text: string): Promise<Handoff> {
    const title = thread.title.peek() || t("New Thread");
    const created = new Date();
    const by = lane === thread.agentName ? lane : `${lane} (${thread.agentName})`;
    const head = { title, by, created: created.toISOString(), folder: thread.folder, ...(await this.commitOf(thread)) };
    const content = `---\n${Object.entries(head)
      .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
      .join("\n")}\n---\n\n${text}\n`;
    const name = `${slug(title)}-${created.toISOString().slice(0, 19).replace(/\D/g, "")}`;
    const taken = new Set((await handoffList()).map((other) => other.id));
    let id = name;
    for (let n = 2; taken.has(id); n++) id = `${name}-${n}`;
    const path = await handoffWrite(id, content);
    return read({ id, path, text: content });
  }

  /** Where the work stood, as far as Git knows. */
  private async commitOf(thread: AgentSession): Promise<{ branch?: string; commit?: string }> {
    try {
      const git = await this.git();
      const root = git === undefined ? null : await gitRoot(git, thread.folder);
      if (git === undefined || root === null) return {};
      const { branch, commit } = (await gitStatus(git, root)).head;
      return { ...(branch ? { branch } : {}), ...(commit ? { commit: commit.slice(0, 10) } : {}) };
    } catch (error) {
      console.warn(`Cannot tell the commit of ${basename(thread.folder)}: ${errorMessage(error)}`);
      return {};
    }
  }
}

/** What goes along with a message to the agent that goes on. */
export function handoffText({ by, created, text }: Handoff): string {
  const who = by ? ` by ${by}` : "";
  const when = created === undefined ? "" : ` on ${new Date(created).toLocaleString("en", { dateStyle: "long", timeStyle: "short" })}`;
  return `This is a handoff from another session that worked on this project. It was written${who}${when}. Things may have changed since then, so check what you rely on.\n\n${text}\n`;
}
