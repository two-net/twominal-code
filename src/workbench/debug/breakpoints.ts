// Breakpoints (SRS WB-13): line breakpoints with conditions, hit counts and
// log messages; function breakpoints; exception filters. They belong to the
// workspace and are kept with its state. What an adapter says about one
// (verified, the line it moved to) is kept apart from what the person set.

import { computed, signal } from "@preact/signals";
import { t } from "../../base/l10n";
import type { Breakpoint as DapBreakpoint, ExceptionBreakpointsFilter, SourceBreakpointArgs } from "./protocol";

export interface SourceBreakpoint {
  id: string;
  /** Of a file, or a whole address of something else. */
  path: string;
  line: number;
  column?: number;
  enabled: boolean;
  condition?: string;
  hitCondition?: string;
  logMessage?: string;
}

export interface FunctionBreakpoint {
  id: string;
  name: string;
  enabled: boolean;
  condition?: string;
  hitCondition?: string;
}

export interface ExceptionBreakpoint extends ExceptionBreakpointsFilter {
  enabled: boolean;
  condition?: string;
}

/** What the adapter reported for a breakpoint. */
export interface BreakpointStatus {
  verified: boolean;
  line?: number;
  message?: string;
  /** The adapter's id, for `breakpoint` events. */
  adapterId?: number;
}

export interface SavedBreakpoints {
  source: SourceBreakpoint[];
  functions: FunctionBreakpoint[];
  exceptions: { filter: string; label: string; enabled: boolean; condition?: string }[];
  activated: boolean;
}

let nextId = 1;
const newId = () => `bp${nextId++}`;

export class BreakpointModel {
  readonly source = signal<readonly SourceBreakpoint[]>([]);
  readonly functions = signal<readonly FunctionBreakpoint[]>([]);
  readonly exceptions = signal<readonly ExceptionBreakpoint[]>([]);
  /** Off: none of them stops a program (Toggle Activate Breakpoints). */
  readonly activated = signal(true);
  readonly status = signal<ReadonlyMap<string, BreakpointStatus>>(new Map());
  readonly count = computed(() => this.source.value.length + this.functions.value.length);
  /**
   * Called with the paths whose breakpoints changed, and for function or
   * exception breakpoints. `moved`: edits moved them; sessions hear of it
   * when the file is saved, as in VS Code.
   */
  onChange: (change: { paths?: string[]; functions?: boolean; exceptions?: boolean; moved?: boolean }) => void = () => {};

  forPath(path: string): SourceBreakpoint[] {
    return this.source.peek().filter((b) => b.path === path);
  }

  at(path: string, line: number, column?: number): SourceBreakpoint | undefined {
    return this.source.peek().find((b) => b.path === path && b.line === line && (column === undefined || b.column === column));
  }

  add(path: string, line: number, options: Partial<Omit<SourceBreakpoint, "path" | "line">> = {}): SourceBreakpoint {
    const breakpoint: SourceBreakpoint = { id: newId(), path, line, enabled: true, ...options };
    this.source.value = [...this.source.peek(), breakpoint].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || (a.column ?? 0) - (b.column ?? 0));
    this.onChange({ paths: [path] });
    return breakpoint;
  }

  /** F9: removes the line's breakpoints, or adds one. */
  toggle(path: string, line: number, column?: number): SourceBreakpoint | undefined {
    const existing = this.source.peek().filter((b) => b.path === path && b.line === line && (column === undefined || b.column === column));
    if (existing.length) {
      this.remove(existing);
      return undefined;
    }
    return this.add(path, line, column ? { column } : {});
  }

  update(breakpoint: SourceBreakpoint, change: Partial<Omit<SourceBreakpoint, "id" | "path">>): void {
    this.source.value = this.source.peek().map((b) => (b.id === breakpoint.id ? clean({ ...b, ...change }) : b));
    this.onChange({ paths: [breakpoint.path] });
  }

  remove(breakpoints: readonly (SourceBreakpoint | FunctionBreakpoint)[]): void {
    const ids = new Set(breakpoints.map((b) => b.id));
    const paths = [...new Set(breakpoints.filter((b): b is SourceBreakpoint => "path" in b).map((b) => b.path))];
    const functions = breakpoints.some((b) => !("path" in b));
    this.source.value = this.source.peek().filter((b) => !ids.has(b.id));
    this.functions.value = this.functions.peek().filter((b) => !ids.has(b.id));
    const status = new Map(this.status.peek());
    for (const id of ids) status.delete(id);
    this.status.value = status;
    this.onChange({ paths, functions });
  }

  removeAll(): void {
    const paths = [...new Set(this.source.peek().map((b) => b.path))];
    const functions = this.functions.peek().length > 0;
    this.source.value = [];
    this.functions.value = [];
    this.status.value = new Map();
    this.onChange({ paths, functions });
  }

  setEnabled(breakpoints: readonly (SourceBreakpoint | FunctionBreakpoint)[], enabled: boolean): void {
    const ids = new Set(breakpoints.map((b) => b.id));
    this.source.value = this.source.peek().map((b) => (ids.has(b.id) ? { ...b, enabled } : b));
    this.functions.value = this.functions.peek().map((b) => (ids.has(b.id) ? { ...b, enabled } : b));
    this.onChange({ paths: [...new Set(breakpoints.filter((b): b is SourceBreakpoint => "path" in b).map((b) => b.path))], functions: breakpoints.some((b) => !("path" in b)) });
  }

  setAllEnabled(enabled: boolean): void {
    this.setEnabled([...this.source.peek(), ...this.functions.peek()], enabled);
    this.exceptions.value = this.exceptions.peek().map((e) => ({ ...e, enabled }));
    this.onChange({ exceptions: true });
  }

  setActivated(activated: boolean): void {
    this.activated.value = activated;
    this.onChange({ paths: [...new Set(this.source.peek().map((b) => b.path))], functions: true, exceptions: true });
  }

  addFunction(name: string, options: Partial<Omit<FunctionBreakpoint, "name">> = {}): FunctionBreakpoint {
    const breakpoint: FunctionBreakpoint = { id: newId(), name, enabled: true, ...options };
    this.functions.value = [...this.functions.peek(), breakpoint];
    this.onChange({ functions: true });
    return breakpoint;
  }

  updateFunction(breakpoint: FunctionBreakpoint, change: Partial<Omit<FunctionBreakpoint, "id">>): void {
    this.functions.value = this.functions.peek().map((b) => (b.id === breakpoint.id ? clean({ ...b, ...change }) : b));
    this.onChange({ functions: true });
  }

  /** The filters an adapter offers; ones seen before keep their state, new ones start as the adapter says. */
  setExceptionFilters(filters: readonly ExceptionBreakpointsFilter[]): void {
    const previous = new Map(this.exceptions.peek().map((e) => [e.filter, e]));
    this.exceptions.value = filters.map((f) => {
      const old = previous.get(f.filter);
      return { ...f, enabled: old ? old.enabled : !!f.default, condition: old?.condition };
    });
  }

  setException(filter: string, change: { enabled?: boolean; condition?: string }): void {
    this.exceptions.value = this.exceptions.peek().map((e) => (e.filter === filter ? { ...e, ...change } : e));
    this.onChange({ exceptions: true });
  }

  /** Lines moved by an edit: each breakpoint's new line, as the editor tracked it. */
  moveLines(path: string, lines: ReadonlyMap<string, number>): void {
    let changed = false;
    const seen = new Set<string>();
    const next: SourceBreakpoint[] = [];
    for (const b of this.source.peek()) {
      const line = b.path === path ? lines.get(b.id) : undefined;
      const moved = line !== undefined && line !== b.line ? { ...b, line } : b;
      if (moved !== b) changed = true;
      // Two that land on one line become one, as in VS Code.
      const key = `${moved.path}:${moved.line}:${moved.column ?? 0}`;
      if (seen.has(key)) {
        changed = true;
        continue;
      }
      seen.add(key);
      next.push(moved);
    }
    if (!changed) return;
    this.source.value = next;
    this.onChange({ paths: [path], moved: true });
  }

  /** The adapter's answer to setBreakpoints / setFunctionBreakpoints, in the order they were sent. */
  setStatus(sent: readonly { id: string }[], received: readonly DapBreakpoint[]): void {
    const status = new Map(this.status.peek());
    sent.forEach((b, i) => {
      const r = received[i];
      if (r) status.set(b.id, { verified: r.verified, line: r.line, message: r.message, adapterId: r.id });
    });
    this.status.value = status;
  }

  /** A `breakpoint` event: the adapter changed one it had reported. */
  changedByAdapter(breakpoint: DapBreakpoint): void {
    if (breakpoint.id === undefined) return;
    const status = new Map(this.status.peek());
    for (const [id, s] of status) {
      if (s.adapterId === breakpoint.id) status.set(id, { ...s, verified: breakpoint.verified, line: breakpoint.line ?? s.line, message: breakpoint.message });
    }
    this.status.value = status;
  }

  clearStatus(): void {
    if (this.status.peek().size) this.status.value = new Map();
  }

  /** What to send for a file: none when breakpoints are off. */
  sourceArgs(path: string, supports: { conditions: boolean; hitConditions: boolean; logPoints: boolean }): { sent: SourceBreakpoint[]; args: SourceBreakpointArgs[] } {
    const sent = this.activated.peek() ? this.forPath(path).filter((b) => b.enabled) : [];
    const args = sent.map((b) => {
      const arg: SourceBreakpointArgs = { line: b.line };
      if (b.column) arg.column = b.column;
      if (b.condition && supports.conditions) arg.condition = b.condition;
      if (b.hitCondition && supports.hitConditions) arg.hitCondition = b.hitCondition;
      if (b.logMessage && supports.logPoints) arg.logMessage = b.logMessage;
      return arg;
    });
    return { sent, args };
  }

  functionArgs(): { sent: FunctionBreakpoint[]; args: { name: string; condition?: string; hitCondition?: string }[] } {
    const sent = this.activated.peek() ? this.functions.peek().filter((b) => b.enabled) : [];
    return { sent, args: sent.map((b) => clean({ name: b.name, condition: b.condition, hitCondition: b.hitCondition })) };
  }

  exceptionArgs(): { filters: string[]; filterOptions: { filterId: string; condition?: string }[] } {
    const on = this.activated.peek() ? this.exceptions.peek().filter((e) => e.enabled) : [];
    return { filters: on.map((e) => e.filter), filterOptions: on.map((e) => clean({ filterId: e.filter, condition: e.condition })) };
  }

  save(): SavedBreakpoints {
    return {
      source: this.source.peek().map((b) => ({ ...b })),
      functions: this.functions.peek().map((b) => ({ ...b })),
      exceptions: this.exceptions.peek().map((e) => clean({ filter: e.filter, label: e.label, enabled: e.enabled, condition: e.condition })),
      activated: this.activated.peek(),
    };
  }

  restore(saved: Partial<SavedBreakpoints> | undefined): void {
    if (!saved) return;
    const ok = (b: unknown): b is Record<string, unknown> => !!b && typeof b === "object";
    this.source.value = (Array.isArray(saved.source) ? saved.source : [])
      .filter((b) => ok(b) && typeof b.path === "string" && typeof b.line === "number")
      .map((b) => clean({ ...b, id: newId(), enabled: b.enabled !== false }));
    this.functions.value = (Array.isArray(saved.functions) ? saved.functions : []).filter((b) => ok(b) && typeof b.name === "string").map((b) => clean({ ...b, id: newId(), enabled: b.enabled !== false }));
    this.exceptions.value = (Array.isArray(saved.exceptions) ? saved.exceptions : []).filter((e) => ok(e) && typeof e.filter === "string").map((e) => ({ ...e, label: e.label ?? e.filter }));
    this.activated.value = saved.activated !== false;
  }
}

/** Drops empty optional fields, so an emptied condition is no condition. */
function clean<T extends object>(value: T): T {
  const out = { ...value } as Record<string, unknown>;
  for (const key of Object.keys(out)) if (out[key] === undefined || out[key] === "") delete out[key];
  return out as T;
}

/** The hover text on a breakpoint's glyph, in VS Code's words. */
export function breakpointMessage(b: SourceBreakpoint, status: BreakpointStatus | undefined, activated: boolean): string {
  if (!b.enabled) return b.logMessage ? t("Disabled Logpoint") : t("Disabled Breakpoint");
  if (!activated) return b.logMessage ? t("Disabled Logpoint") : t("Disabled Breakpoint");
  if (status && !status.verified) return status.message ?? (b.logMessage ? t("Unverified Logpoint") : t("Unverified Breakpoint"));
  const parts: string[] = [];
  if (b.logMessage) parts.push(t("Log Message: {0}", b.logMessage));
  if (b.condition) parts.push(t("Condition: {0}", b.condition));
  if (b.hitCondition) parts.push(t("Hit Count: {0}", b.hitCondition));
  if (status?.message) parts.push(status.message);
  return parts.length ? parts.join("\n") : b.logMessage ? t("Logpoint") : t("Breakpoint");
}

/** The codicon for a breakpoint's glyph. */
export function breakpointIcon(b: { enabled: boolean; logMessage?: string; condition?: string; hitCondition?: string }, status: BreakpointStatus | undefined, activated: boolean, isFunction = false): string {
  const kind = b.logMessage ? "debug-breakpoint-log" : b.condition || b.hitCondition ? "debug-breakpoint-conditional" : isFunction ? "debug-breakpoint-function" : "debug-breakpoint";
  if (!b.enabled || !activated) return `${kind}-disabled`;
  if (status && !status.verified) return `${kind}-unverified`;
  return kind;
}
