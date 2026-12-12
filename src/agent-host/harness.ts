// The Harness (SRS HAR-1 to HAR-12): several threads of the workspace side by
// side, as lanes. A lane is a thread and nothing else (HAR-7, ARC-5): here is
// only which threads are lanes, what they are called, which one the user is
// talking to, and where they get in each other's way.

import { batch, computed, signal, type ReadonlySignal } from "@preact/signals";
import type { AgentSession } from "./session";

export interface Lane {
  /** Unique, such as "Claude-1". Agents use it too. */
  readonly name: string;
  readonly thread: AgentSession;
}

/** A lane as it is kept, to bring it back. */
export interface KeptLane {
  thread: string;
  name: string;
}

/** Another lane changed a file. */
export interface OtherChange {
  lane: string;
  /** When the turn ended in which it did; undefined if that turn still runs. */
  time?: number;
}

export class Harness {
  private readonly ids = signal<readonly string[]>([]);
  private readonly activeId = signal<string | undefined>(undefined);
  /** By thread. A lane that was closed gets its name back, and nobody else gets it: others may have spoken of it. */
  private readonly names = new Map<string, string>();
  /** The last number given, by the name before it. */
  private readonly numbers = new Map<string, number>();

  /** The lanes, from left to right. */
  readonly lanes: ReadonlySignal<readonly Lane[]>;
  /** The lane that gets what the user writes (HAR-3). There is one whenever there are lanes. */
  readonly active: ReadonlySignal<Lane | undefined>;
  /** The lanes that work in the same files, if there is more than one: those without a worktree of their own (HAR-11). */
  readonly sharing: ReadonlySignal<readonly Lane[]>;

  /** `baseOf` is what a lane of an agent is called, without its number. */
  constructor(
    threads: ReadonlySignal<readonly AgentSession[]>,
    private readonly baseOf: (agentId: string) => string,
  ) {
    this.lanes = computed(() => {
      const known = new Map(threads.value.map((thread) => [thread.id, thread]));
      return this.ids.value.flatMap((id) => {
        const thread = known.get(id);
        return thread ? [{ name: this.names.get(id)!, thread }] : [];
      });
    });
    this.active = computed(() => this.lanes.value.find((lane) => lane.thread.id === this.activeId.value) ?? this.lanes.value[0]);
    this.sharing = computed(() => {
      const here = this.lanes.value.filter((lane) => !lane.thread.worktree.value);
      return here.length > 1 ? here : [];
    });
  }

  laneOf(thread: Pick<AgentSession, "id">): Lane | undefined {
    return this.lanes.peek().find((lane) => lane.thread.id === thread.id);
  }

  /** Agents may not write a name quite as it is. */
  find(name: string): Lane | undefined {
    const wanted = name.trim().toLowerCase();
    return this.lanes.peek().find((lane) => lane.name.toLowerCase() === wanted);
  }

  /** Shows a thread as a lane, at the right end, and makes it the active one. `name` is one that it had before. */
  add(thread: AgentSession, name?: string): void {
    batch(() => {
      if (!this.names.has(thread.id)) this.names.set(thread.id, name !== undefined && this.isFree(name) ? this.take(name) : this.newName(thread.agentId));
      if (!this.ids.peek().includes(thread.id)) this.ids.value = [...this.ids.peek(), thread.id];
      this.activeId.value = thread.id;
    });
  }

  private newName(agentId: string): string {
    const base = this.baseOf(agentId).trim().replace(/\s+/g, "-") || "Agent";
    return this.take(`${base}-${(this.numbers.get(base) ?? 0) + 1}`);
  }

  private isFree(name: string): boolean {
    return /^\S+-\d+$/.test(name) && ![...this.names.values()].includes(name);
  }

  private take(name: string): string {
    const [, base, number] = /^(.*)-(\d+)$/.exec(name)!;
    this.numbers.set(base, Math.max(this.numbers.get(base) ?? 0, Number(number)));
    return name;
  }

  /** Takes a lane out. Its thread goes on as it is. */
  remove(thread: Pick<AgentSession, "id">): void {
    const lanes = this.lanes.peek();
    const at = lanes.findIndex((lane) => lane.thread.id === thread.id);
    if (at < 0) return;
    batch(() => {
      if (this.active.peek()?.thread.id === thread.id) this.activeId.value = (lanes[at + 1] ?? lanes[at - 1])?.thread.id;
      this.ids.value = this.ids.peek().filter((id) => id !== thread.id);
    });
  }

  activate(thread: Pick<AgentSession, "id">): void {
    this.activeId.value = thread.id;
  }

  /** Puts a lane one place further to the left or right. */
  move(thread: Pick<AgentSession, "id">, by: -1 | 1): void {
    const ids = this.lanes.peek().map((lane) => lane.thread.id);
    const at = ids.indexOf(thread.id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= ids.length) return;
    [ids[at], ids[to]] = [ids[to], ids[at]];
    this.ids.value = ids;
  }

  kept(): KeptLane[] {
    return this.lanes.value.map(({ name, thread }) => ({ thread: thread.id, name }));
  }

  /** The other lane that changed one of these files last, and did not take it back. Follows signals. */
  changedBy(thread: Pick<AgentSession, "id">, paths: readonly string[]): OtherChange | undefined {
    let last: OtherChange | undefined;
    for (const { name, thread: other } of this.lanes.value) {
      if (other.id === thread.id) continue;
      // Read to hear of the end of a turn.
      void other.transcript.figures.value;
      const turn = [...other.transcript.changes.turns.value].findLast(([, changes]) => !changes.undone && changes.files.some((file) => paths.includes(file.path)));
      if (!turn) continue;
      const time = other.transcript.endOf(turn[0]);
      if (!last || (last.time !== undefined && (time ?? Infinity) > last.time)) last = { lane: name, ...(time === undefined ? {} : { time }) };
    }
    return last;
  }
}
