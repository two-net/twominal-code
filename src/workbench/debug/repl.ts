// The Debug Console's content (SRS WB-13): program and adapter output, and
// what the person evaluated with its results. Text that arrives without a
// line end continues the last line, as in VS Code.

import { signal } from "@preact/signals";
import { stripAnsi } from "../tasks/problemMatcher";
import type { DebugSession } from "./debugSession";
import type { OutputEventBody } from "./protocol";

export interface ReplItem {
  id: number;
  kind: "output" | "input" | "result" | "error";
  text: string;
  /** stdout, stderr, console, important. */
  category?: string;
  /** Children to expand, from the session that made the item. */
  variablesReference?: number;
  session?: DebugSession;
  /** Nesting from output groups. */
  depth: number;
}

const LIMIT = 10_000;
let nextId = 1;

export class ReplModel {
  readonly items = signal<readonly ReplItem[]>([]);
  /** Evaluated expressions, oldest first. */
  readonly history: string[] = [];
  private depth = 0;
  /** The last output item did not end its line. */
  private open: ReplItem | undefined;

  private push(item: Omit<ReplItem, "id" | "depth">): ReplItem {
    const full = { ...item, id: nextId++, depth: this.depth };
    const items = [...this.items.peek(), full];
    this.items.value = items.length > LIMIT ? items.slice(items.length - LIMIT) : items;
    return full;
  }

  output(session: DebugSession | undefined, body: OutputEventBody): void {
    const category = body.category ?? "console";
    if (body.group === "end") {
      this.depth = Math.max(0, this.depth - 1);
      this.open = undefined;
      if (!body.output) return;
    }
    const text = stripAnsi(body.output ?? "");
    if (body.variablesReference) {
      this.open = undefined;
      this.push({ kind: "output", text: text.replace(/\n$/, ""), category, variablesReference: body.variablesReference, session });
    } else {
      this.appendText(session, text, category);
    }
    if (body.group === "start" || body.group === "startCollapsed") {
      this.open = undefined;
      this.depth++;
    }
  }

  private appendText(session: DebugSession | undefined, text: string, category: string): void {
    if (!text) return;
    let rest = text;
    // Continue the open line.
    if (this.open && this.open.category === category && this.open.session === session && this.items.peek().at(-1) === this.open) {
      const newline = rest.indexOf("\n");
      const head = newline < 0 ? rest : rest.slice(0, newline);
      const updated = { ...this.open, text: this.open.text + head };
      this.items.value = [...this.items.peek().slice(0, -1), updated];
      this.open = newline < 0 ? updated : undefined;
      if (newline < 0) return;
      rest = rest.slice(newline + 1);
    }
    const lines = rest.split("\n");
    const last = lines.pop()!;
    for (const line of lines) this.push({ kind: "output", text: line.replace(/\r$/, ""), category, session });
    this.open = last ? this.push({ kind: "output", text: last, category, session }) : undefined;
  }

  input(text: string): void {
    this.open = undefined;
    if (text.trim() && this.history.at(-1) !== text) this.history.push(text);
    this.push({ kind: "input", text });
  }

  result(session: DebugSession, text: string, variablesReference: number): void {
    this.open = undefined;
    this.push({ kind: "result", text, variablesReference: variablesReference || undefined, session });
  }

  error(text: string): void {
    this.open = undefined;
    this.push({ kind: "error", text });
  }

  clear(): void {
    this.open = undefined;
    this.depth = 0;
    this.items.value = [];
  }
}

export const repl = new ReplModel();
