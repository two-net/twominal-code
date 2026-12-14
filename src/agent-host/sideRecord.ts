// The record of what agents do where there is no thread (SRS SEC-6): for
// inline assist, and for extensions that ask them as language models. Only
// the actions are kept, each as one line of JSON, and nothing that was said.

import { AppendLog } from "./appendLog";
import { operationOf, resolveTargets, type Boundary, type Operation } from "./operations";
import type { ToolCall } from "./protocol/types";
import { NotInsideError, onlyReads, readInside, type Also } from "./readOnly";

/** Its name among the transcripts of the workspace. It has no `.json`, so it is not taken for a thread. */
export const SIDE_RECORD = "actions-without-thread";

type Outcome = "allowed" | "refused" | "done" | "failed" | "unfinished" | "done without asking" | "done although refused";

interface SideAction {
  time: string;
  agent: string;
  /** "inline assist", or the id of the extension that asked. */
  for: string;
  action: string;
  /** The files, the command, or else what the agent calls it. */
  target: string[];
  outcome: Outcome;
}

const TITLE_LIMIT = 200;

type NewAction = Omit<SideAction, "time">;

export class SideRecord {
  private readonly log: AppendLog;
  private last: Promise<void> = Promise.resolve();

  constructor(private readonly onFail: (error: unknown) => void) {
    this.log = new AppendLog(SIDE_RECORD, onFail);
  }

  /** It has its time and its place now, also if it takes a moment to find out what it was. Undefined is nothing to record. */
  add(action: NewAction | Promise<NewAction | undefined>): void {
    const time = new Date().toISOString();
    this.last = this.last
      .then(async () => {
        const found = await action;
        if (found) void this.log.append(JSON.stringify({ time, ...found } satisfies SideAction));
      })
      .catch(this.onFail);
  }

  /** Writes what is not written yet. */
  flush(): Promise<void> {
    return this.last.then(() => this.log.append());
  }
}

/** What one conversation does, for the record. */
export class SideActions {
  /** What the tool calls that asked were told. */
  private readonly answers = new Map<string, boolean>();
  private readonly told = new Set<string>();
  /** Files and commands that this app was asked for itself, and refused. */
  private readonly refused = new Set<string>();

  constructor(
    private readonly record: SideRecord,
    private readonly agent: string,
    private readonly asker: string,
    private readonly boundary: () => Boundary,
    private readonly also?: Also,
  ) {}

  /** A tool call asked whether it may. */
  answered(toolCallId: string, operation: Operation, allowed: boolean): void {
    this.answers.set(toolCallId, allowed);
    this.add(operation, allowed ? "allowed" : "refused");
  }

  /** A tool call is over, or the conversation is before it was. */
  ended(call: ToolCall): void {
    if (this.told.has(call.id) || call.kind === "think") return;
    this.told.add(call.id);
    const allowed = this.answers.get(call.id);
    // It was told not to, and did not.
    if (allowed === false && call.status !== "completed") return;
    this.record.add(this.outcomeOf(call, allowed));
  }

  private async outcomeOf(call: ToolCall, allowed: boolean | undefined): Promise<NewAction | undefined> {
    const operation = await operationOf(call, this.boundary());
    const wanted = [...operation.targets.map((target) => target.real), ...(operation.command === undefined ? [] : [operation.command])];
    // It tried that through this app, which refused and has recorded it.
    if (wanted.length && wanted.every((one) => this.refused.has(one))) return undefined;
    if (call.status !== "completed") return this.action(operation, call.status === "failed" ? "failed" : "unfinished");
    if (allowed === false) return this.action(operation, "done although refused");
    return this.action(operation, allowed || (await onlyReads(operation, this.also)) ? "done" : "done without asking");
  }

  /** The agent wants to read a file through this app. */
  async read(request: { path: string; line?: number; limit?: number }): Promise<{ file: string; text: string }> {
    const operation: Operation = { kind: "read", title: request.path, targets: await resolveTargets([request.path], this.boundary()) };
    try {
      const found = await readInside(request, this.boundary(), this.also);
      this.add(operation, "done");
      return found;
    } catch (error) {
      this.add(operation, error instanceof NotInsideError ? "refused" : "failed");
      throw error;
    }
  }

  /** The agent wanted to write a file or run a command through this app, which does neither here. */
  async refuse(wanted: { path: string } | { command: string }): Promise<void> {
    if ("command" in wanted) {
      this.refused.add(wanted.command);
      return this.add({ kind: "execute", title: wanted.command, command: wanted.command, targets: [] }, "refused");
    }
    const targets = await resolveTargets([wanted.path], this.boundary());
    for (const { real } of targets) this.refused.add(real);
    this.add({ kind: "edit", title: wanted.path, targets }, "refused");
  }

  /** The agent uses a tool of whoever asked it, who runs it. */
  used(tool: string): void {
    this.add({ kind: "other", title: tool, targets: [] }, "allowed");
  }

  private add(operation: Operation, outcome: Outcome): void {
    this.record.add(this.action(operation, outcome));
  }

  private action({ kind, title, command, targets }: Operation, outcome: Outcome): NewAction {
    const target = command !== undefined ? [command] : targets.length ? targets.map(({ real }) => real) : [title.split("\n", 1)[0].slice(0, TITLE_LIMIT)];
    return { agent: this.agent, for: this.asker, action: kind, target, outcome };
  }
}
