// What was filled in in a PDF, step by step, to undo it, and whether it is
// saved. It knows nothing of PDF.js, which has the values themselves.

import { computed, signal } from "@preact/signals";

/** A text, whether something is ticked, or what is chosen in a list. */
export type FieldValue = string | boolean | null | readonly string[];
/** The fields that are not as in the file, by their ids. */
export type FieldValues = ReadonlyMap<string, FieldValue>;

interface Change {
  /** Undefined: as in the file. */
  before: FieldValue | undefined;
  after: FieldValue | undefined;
}
/** It never changes: one that goes on is another one. So it also says what was saved. */
interface Step {
  changes: ReadonlyMap<string, Change>;
  /** The field that somebody types in. */
  typing?: string;
}
/** A moment, to say later that this is what was saved. */
export type FormState = object;

const same = (a: FieldValue | undefined, b: FieldValue | undefined): boolean => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((one, i) => one === b[i]));

function changesBetween(before: FieldValues, after: FieldValues): Map<string, Change> {
  const changes = new Map<string, Change>();
  for (const id of new Set([...before.keys(), ...after.keys()])) if (!same(before.get(id), after.get(id))) changes.set(id, { before: before.get(id), after: after.get(id) });
  return changes;
}

export class FormHistory {
  /** What it starts with. */
  private readonly start: FormState = {};
  private readonly done = signal<readonly Step[]>([]);
  private readonly undone = signal<readonly Step[]>([]);
  private readonly saved = signal<FormState | undefined>(this.start);
  /** Somebody may still type in the field of the last step. */
  private open = false;
  private values: FieldValues = new Map();

  readonly canUndo = computed(() => this.done.value.length > 0);
  readonly canRedo = computed(() => this.undone.value.length > 0);
  readonly dirty = computed(() => (this.done.value.at(-1) ?? this.start) !== this.saved.value);

  /** The values are these without anybody having changed them: drawing a form can note some. */
  settle(values: FieldValues): void {
    this.values = values;
  }

  /** The user has changed something. What is typed in one field, `typing`, is one step. Says whether there was a change. */
  record(values: FieldValues, typing?: string): boolean {
    const changes = changesBetween(this.values, values);
    this.values = values;
    if (!changes.size) return false;
    const steps = this.done.peek();
    const last = steps.at(-1);
    // What was saved stays a step of its own, to come back to.
    if (last && this.open && typing !== undefined && last.typing === typing && last !== this.saved.peek()) {
      const all = new Map(last.changes);
      for (const [id, { before, after }] of changes) all.set(id, { before: all.has(id) ? all.get(id)!.before : before, after });
      this.done.value = [...steps.slice(0, -1), { changes: all, typing }];
    } else {
      this.done.value = [...steps, { changes, typing }];
    }
    this.undone.value = [];
    this.open = true;
    return true;
  }
  /** The user has left the field: what comes is another step. */
  close(): void {
    this.open = false;
  }

  /** Gives the values that change with it. Undefined: as in the file. */
  undo(): Map<string, FieldValue | undefined> | undefined {
    const step = this.done.peek().at(-1);
    if (!step) return undefined;
    this.done.value = this.done.peek().slice(0, -1);
    this.undone.value = [...this.undone.peek(), step];
    return this.go(step, "before");
  }
  redo(): Map<string, FieldValue | undefined> | undefined {
    const step = this.undone.peek().at(-1);
    if (!step) return undefined;
    this.undone.value = this.undone.peek().slice(0, -1);
    this.done.value = [...this.done.peek(), step];
    return this.go(step, "after");
  }
  private go({ changes }: Step, to: "before" | "after"): Map<string, FieldValue | undefined> {
    this.open = false;
    const values = new Map(this.values);
    const changed = new Map<string, FieldValue | undefined>();
    for (const [id, change] of changes) {
      const value = change[to];
      changed.set(id, value);
      if (value === undefined) values.delete(id);
      else values.set(id, value);
    }
    this.values = values;
    return changed;
  }

  get state(): FormState {
    return this.done.peek().at(-1) ?? this.start;
  }
  markSaved(state: FormState = this.state): void {
    this.saved.value = state;
  }
  /** It is another one than the file, whatever is undone. */
  markUnsaved(): void {
    this.saved.value = undefined;
  }
}
