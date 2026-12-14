// What happened in a session, in order: messages, what the agent did, what it
// was allowed to do. It is kept as a log of records, each one line of JSON in
// `<thread>.jsonl` (SRS ACP-17, SEC-6). Showing a session as it runs and
// reading one back go through the same `apply`, so they cannot differ.

import { signal, type ReadonlySignal, type Signal } from "@preact/signals";
import { ChangeLog, type ChangeRecord } from "./changes";
import type { ContentPart, PlanEntry, SessionEvent, StopReason, TerminalExit, ToolCall, ToolKind, ToolPatch } from "./protocol/types";

/** How much an agent may do without asking (ACP-13). */
export type PermissionMode = "ask" | "acceptEdits" | "bypass";

interface EntryBase {
  id: string;
  /** Milliseconds since the epoch. */
  time: number;
}

/** Who a message came from, if not from the user: another lane of the Harness (SRS HAR-8). */
export interface Sender {
  /** The id of its session. */
  thread: string;
  /** Its name at that time. */
  lane: string;
  /**
   * "answer": it answers what this thread asked it; "failure": it cannot.
   * Without this it asks. "handoff" is no other lane: the user wants this one
   * to sum up its work (HAR-10).
   */
  kind?: "answer" | "failure" | "handoff";
  /** The user wanted it to look at what the lane that asks has changed (HAR-9). */
  review?: true;
  /** The turn may do no more than this, whatever the mode of the thread. */
  mode?: PermissionMode;
}

export interface MessageEntry extends EntryBase {
  type: "user" | "agent" | "thought";
  parts: ContentPart[];
  /** Said while the agent worked, and taken into that turn. */
  steered?: boolean;
  /** Not the user's, but another lane's. */
  from?: Sender;
}

export interface ToolEntry extends EntryBase {
  type: "tool";
  call: ToolCall;
  /** Paths outside the workspace that it touched without having asked. */
  strayed?: string[];
  /** It changed files, which the mode said to ask for, and did not ask. */
  unasked?: boolean;
}

/** A decision about what the agent may do, and who made it. */
export interface PermissionEntry extends EntryBase {
  type: "permission";
  toolCallId?: string;
  title: string;
  kind: ToolKind;
  command?: string;
  paths: string[];
  /** Those of `paths` that are outside the workspace. */
  outside: string[];
  decision: "allowed" | "rejected" | "cancelled";
  /** The user now, the user earlier in the turn, or the session's mode. */
  by: "user" | "turn" | "mode";
  mode: PermissionMode;
  /** The agent's own option, when the user chose one of those. */
  option?: string;
}

/** Something the agent had this app do: read or write a file, run a command, use a tool of the app's own. */
export interface AccessEntry extends EntryBase {
  type: "access";
  access: "read" | "write" | "terminal" | "tool";
  /** The path, the command, or the name of the tool. */
  target: string;
  /** What a tool got. */
  input?: object;
  /** The file it wanted to read is not there. */
  absent?: true;
  error?: string;
}

export interface NoticeEntry extends EntryBase {
  type: "notice";
  level: "info" | "warning" | "error";
  text: string;
}

export interface TurnEntry extends EntryBase {
  type: "turn";
  stopReason: StopReason | "error";
  /** The id of the message that began it. */
  began?: string;
}

export type Entry = MessageEntry | ToolEntry | PermissionEntry | AccessEntry | NoticeEntry | TurnEntry;

/** An entry that is not in a transcript yet. */
export type NewEntry = Entry extends infer E ? (E extends Entry ? Omit<E, "id" | "time"> : never) : never;

/** The output of a command, kept when the command ends. */
export interface TerminalRecord {
  id: string;
  output: string;
  truncated: boolean;
  exit?: TerminalExit;
}

/** One line of the log. */
export type Record_ =
  | { entry: Entry }
  /** More text at the end of a message. */
  | { id: string; text: string }
  | { id: string; part: ContentPart }
  | { id: string; tool: Partial<ToolPatch> }
  | { id: string; strayed: string[] }
  | { id: string; unasked: true }
  | { plan: PlanEntry[] }
  | { terminal: TerminalRecord }
  | ChangeRecord;

/** One entry on screen. It changes in place, so that only it is drawn again. */
export interface Item {
  readonly id: string;
  readonly entry: ReadonlySignal<Entry>;
}

/** The turn that runs, or the last one that did (SRS HAR-12). */
export interface TurnFigures {
  start: number;
  end?: number;
  /** How many tool calls it made. */
  calls: number;
}

type WritableItem = { readonly id: string; readonly entry: Signal<Entry> };

function appendText(parts: readonly ContentPart[], text: string): ContentPart[] {
  const last = parts.at(-1);
  return last?.type === "text" ? [...parts.slice(0, -1), { type: "text", text: last.text + text }] : [...parts, { type: "text", text }];
}

const NEW_CALL: Omit<ToolCall, "id"> = { title: "", kind: "other", status: "pending", content: [], locations: [] };

export class Transcript {
  private readonly list: WritableItem[] = [];
  private readonly byId = new Map<string, WritableItem>();
  private readonly lengthSignal = signal(0);
  private readonly planSignal = signal<readonly PlanEntry[]>([]);
  private readonly figuresSignal = signal<TurnFigures | undefined>(undefined);
  private readonly terminals = new Map<string, TerminalRecord>();
  /** Tool calls and messages by the agent's own ids, for this process of it. */
  private toolItems = new Map<string, string>();
  private messageItems = new Map<string, string>();
  private nextId = 1;
  /** What the agent changed in files. */
  readonly changes = new ChangeLog((record) => this.keep(record));
  /** Gets every record that is not read back, to keep it. */
  onRecord: (record: Record_) => void = () => undefined;

  get length(): ReadonlySignal<number> {
    return this.lengthSignal;
  }

  get plan(): ReadonlySignal<readonly PlanEntry[]> {
    return this.planSignal;
  }

  get figures(): ReadonlySignal<TurnFigures | undefined> {
    return this.figuresSignal;
  }

  /** The entries. Read `length` to hear of new ones. */
  get items(): readonly Item[] {
    return this.list;
  }

  terminal(id: string): TerminalRecord | undefined {
    return this.terminals.get(id);
  }

  /** The other lane that a turn was for, by the message that began it. */
  senderOf(began: string): Sender | undefined {
    const entry = this.byId.get(began)?.entry.peek();
    return entry && "from" in entry ? entry.from : undefined;
  }

  /** When the turn ended that this message began; undefined if it has not. */
  endOf(began: string): number | undefined {
    const end = this.list.findLast((item) => {
      const entry = item.entry.peek();
      return entry.type === "turn" && entry.began === began;
    });
    return end?.entry.peek().time;
  }

  /** What the agent said at the end of the turn that this message began: all after the last thing it did. */
  answerOf(began: string): string {
    const start = this.list.findLastIndex((item) => item.id === began);
    if (start < 0) return "";
    let answer: string[] = [];
    let acted = false;
    for (const item of this.list.slice(start + 1)) {
      const entry = item.entry.peek();
      if (entry.type === "turn") break;
      if (entry.type === "tool") acted = true;
      if (entry.type !== "agent") continue;
      if (acted) answer = [];
      acted = false;
      answer.push(entry.parts.map((part) => (part.type === "text" ? part.text : "")).join(""));
    }
    return answer.join("\n\n").trim();
  }

  toolCall(toolCallId: string): ToolCall | undefined {
    const entry = this.byId.get(this.toolItems.get(toolCallId) ?? "")?.entry.peek();
    return entry?.type === "tool" ? entry.call : undefined;
  }

  /** The tool calls that have not ended. */
  openCalls(): ToolCall[] {
    const open: ToolCall[] = [];
    for (const id of this.toolItems.values()) {
      const entry = this.byId.get(id)?.entry.peek();
      if (entry?.type === "tool" && (entry.call.status === "pending" || entry.call.status === "in_progress")) open.push(entry.call);
    }
    return open;
  }

  /** A new agent process: its ids may be ones an earlier one used. */
  startProcess(): void {
    this.toolItems = new Map();
    this.messageItems = new Map();
  }

  add(entry: NewEntry): string {
    const id = `e${this.nextId}`;
    this.keep({ entry: { ...entry, id, time: Date.now() } as unknown as Entry });
    return id;
  }

  notice(level: NoticeEntry["level"], text: string): void {
    this.add({ type: "notice", level, text });
  }

  message(event: Extract<SessionEvent, { type: "message" }>): void {
    const { role, messageId, part } = event;
    const last = this.list.at(-1);
    const known = messageId === undefined ? undefined : this.messageItems.get(`${role} ${messageId}`);
    const id = known ?? (messageId === undefined && last?.entry.peek().type === role ? last.id : undefined);
    if (id !== undefined) {
      this.keep(part.type === "text" ? { id, text: part.text } : { id, part });
      return;
    }
    const added = this.add({ type: role, parts: [part] });
    if (messageId !== undefined) this.messageItems.set(`${role} ${messageId}`, added);
  }

  tool(patch: ToolPatch): void {
    const known = this.toolItems.get(patch.id);
    if (known !== undefined) {
      const { id: _, ...change } = patch;
      // A permission request may name a tool call and say nothing new of it.
      if (Object.keys(change).length) this.keep({ id: known, tool: change });
      return;
    }
    this.toolItems.set(patch.id, this.add({ type: "tool", call: { ...NEW_CALL, ...patch } }));
  }

  strayed(toolCallId: string, paths: string[]): void {
    const id = this.toolItems.get(toolCallId);
    if (id !== undefined) this.keep({ id, strayed: paths });
  }

  unasked(toolCallId: string): void {
    const id = this.toolItems.get(toolCallId);
    if (id !== undefined) this.keep({ id, unasked: true });
  }

  setPlan(plan: PlanEntry[]): void {
    this.keep({ plan });
  }

  keepTerminal(terminal: TerminalRecord): void {
    this.keep({ terminal });
  }

  private keep(record: Record_): void {
    this.apply(record);
    this.onRecord(record);
  }

  private apply(record: Record_): void {
    if ("entry" in record) {
      const { entry } = record;
      const item: WritableItem = { id: entry.id, entry: signal(entry) };
      this.list.push(item);
      this.byId.set(entry.id, item);
      this.nextId = Math.max(this.nextId, Number(entry.id.slice(1)) || 0) + 1;
      this.count(entry);
      this.lengthSignal.value = this.list.length;
      return;
    }
    if ("plan" in record) {
      this.planSignal.value = record.plan;
      return;
    }
    if ("terminal" in record) {
      this.terminals.set(record.terminal.id, record.terminal);
      return;
    }
    if ("change" in record || "reviewed" in record || "reopened" in record || "undone" in record || "redone" in record) {
      this.changes.apply(record);
      return;
    }
    const item = this.byId.get(record.id);
    const entry = item?.entry.peek();
    if (!item || !entry) return;
    if (entry.type === "tool") {
      if ("tool" in record) item.entry.value = { ...entry, call: { ...entry.call, ...record.tool } };
      else if ("strayed" in record) item.entry.value = { ...entry, strayed: record.strayed };
      else if ("unasked" in record) item.entry.value = { ...entry, unasked: true };
    } else if (entry.type === "user" || entry.type === "agent" || entry.type === "thought") {
      if ("text" in record) item.entry.value = { ...entry, parts: appendText(entry.parts, record.text) };
      else if ("part" in record) item.entry.value = { ...entry, parts: [...entry.parts, record.part] };
    }
  }

  private count(entry: Entry): void {
    const now = this.figuresSignal.peek();
    if (entry.type === "user" && !entry.steered) this.figuresSignal.value = { start: entry.time, calls: 0 };
    else if (!now || now.end !== undefined) return;
    else if (entry.type === "tool") this.figuresSignal.value = { ...now, calls: now.calls + 1 };
    else if (entry.type === "turn") this.figuresSignal.value = { ...now, end: entry.time };
  }

  /** Reads a log back. A line that cannot be read costs only itself. */
  read(log: string): void {
    for (const line of log.split("\n")) {
      if (!line) continue;
      try {
        const record = JSON.parse(line) as Record_;
        if (typeof record === "object" && record !== null) this.apply(record);
      } catch {
        console.warn("Skipping a transcript line that is cut short.");
      }
    }
    // Whatever ran then was cut off when the app or the agent ended.
    for (const item of this.list) {
      const entry = item.entry.peek();
      if (entry.type === "tool" && (entry.call.status === "pending" || entry.call.status === "in_progress")) {
        item.entry.value = { ...entry, call: { ...entry.call, status: "cancelled" } };
      }
    }
  }
}

/** What an agent does, not what it says. */
const isAction = (record: Record_) => ("entry" in record ? ["tool", "permission", "access"].includes(record.entry.type) : "strayed" in record || "unasked" in record);

/**
 * Collects records into log lines, joining the text of a message that streams
 * in, and hands them over at most once per `delay`. What the agent does is
 * handed over at once, so that a crash cannot hide it (SEC-6).
 */
export class TranscriptWriter {
  private pending: Record_[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly write: (lines: string) => void,
    private readonly delay = 1000,
  ) {}

  add(record: Record_): void {
    const last = this.pending.at(-1);
    if (last && "text" in record && "text" in last && record.id === last.id) {
      this.pending[this.pending.length - 1] = { id: last.id, text: last.text + record.text };
    } else {
      this.pending.push(record);
    }
    if (isAction(record)) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), this.delay);
  }

  clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = [];
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.pending.length) return;
    const lines = this.pending.map((record) => JSON.stringify(record)).join("\n");
    this.pending = [];
    this.write(lines);
  }
}
