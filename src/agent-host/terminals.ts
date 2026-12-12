// Commands that agents run through this app (ACP `terminal/*`). Each has a
// terminal of its own; its output is kept as plain text, for the agent and
// for the transcript.

import { signal, type ReadonlySignal } from "@preact/signals";
import type { TerminalExit, TerminalRequest } from "./protocol/types";
import type { TerminalRecord } from "./transcript";

/** Runs a program in a terminal. The workbench provides it. */
export type RunInTerminal = (
  options: { command: string; args: string[]; cwd: string; env: Record<string, string> },
  on: { data(text: string): void; exit(code: number | null): void },
) => Promise<{ kill(): void }>;

/** Kept of a command's output if the agent names no limit. */
const DEFAULT_LIMIT = 1024 * 1024;

const ESCAPE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|[ -/]*[0-~])/g;
const OPEN_ESCAPE = /\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?|[PX^_][^\x1b]*\x1b?|[ -/]*)?$/;

/**
 * Turns what a program writes to a terminal into text: colours and cursor
 * movements go, and a line that is drawn over (a progress bar) keeps its last
 * state. At most `limit` bytes are kept, the last ones.
 */
export class PlainOutput {
  private body = "";
  private held = "";
  private cut = false;

  constructor(private readonly limit = DEFAULT_LIMIT) {}

  push(data: string): void {
    let text = this.held + data;
    this.held = "";
    // An escape sequence, or a line end, may be split between two reads.
    const open = OPEN_ESCAPE.exec(text) ?? /\r$/.exec(text);
    if (open && text.length - open.index < 4096) {
      this.held = text.slice(open.index);
      text = text.slice(0, open.index);
    }
    text = text.replace(ESCAPE, "").replace(/\r+\n/g, "\n");
    for (const [index, line] of text.split("\n").entries()) {
      if (index > 0) this.body += "\n";
      for (const [pass, part] of line.split("\r").entries()) {
        if (pass > 0) this.body = this.body.slice(0, this.body.lastIndexOf("\n") + 1);
        this.write(part);
      }
    }
    if (this.body.length > this.limit * 2) this.trim();
  }

  private write(part: string): void {
    // The other control characters, backspace first: it takes a character back.
    for (const [index, piece] of part.split("\b").entries()) {
      if (index > 0 && !this.body.endsWith("\n")) this.body = this.body.slice(0, -1);
      this.body += piece.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
    }
  }

  private trim(): void {
    // A character takes at most three bytes for each of its UTF-16 units.
    if (this.body.length * 3 <= this.limit) return;
    const bytes = new TextEncoder().encode(this.body);
    if (bytes.length <= this.limit) return;
    let start = bytes.length - this.limit;
    // Not in the middle of a character.
    while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
    this.body = new TextDecoder().decode(bytes.subarray(start));
    this.cut = true;
  }

  get text(): string {
    this.trim();
    return this.body;
  }

  get truncated(): boolean {
    this.trim();
    return this.cut;
  }
}

export interface AgentTerminal {
  readonly id: string;
  /** The command line, to show. */
  readonly command: string;
  readonly output: ReadonlySignal<string>;
  readonly exit: ReadonlySignal<TerminalExit | undefined>;
}

class Running implements AgentTerminal {
  readonly output = signal("");
  readonly exit = signal<TerminalExit | undefined>(undefined);
  readonly plain: PlainOutput;
  readonly done: Promise<TerminalExit>;
  process?: { kill(): void };
  killed = false;
  private finish: (exit: TerminalExit) => void = () => undefined;
  private shown: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly id: string,
    readonly command: string,
    private readonly onEnd: (record: TerminalRecord) => void,
    limit = DEFAULT_LIMIT,
  ) {
    this.plain = new PlainOutput(limit);
    this.done = new Promise((resolve) => (this.finish = resolve));
  }

  push(text: string): void {
    this.plain.push(text);
    // A program can write far more often than anyone can read.
    this.shown ??= setTimeout(() => this.show(), 50);
  }

  private show(): void {
    clearTimeout(this.shown);
    this.shown = undefined;
    this.output.value = this.plain.text;
  }

  end(exit: TerminalExit): void {
    if (this.exit.peek()) return;
    this.show();
    this.exit.value = exit;
    this.onEnd({ id: this.id, output: this.plain.text, truncated: this.plain.truncated, exit });
    this.finish(exit);
  }
}

export class AgentTerminals {
  private readonly terminals = new Map<string, Running>();
  private readonly count = signal(0);
  private next = 1;

  constructor(
    private readonly run: RunInTerminal,
    private readonly onEnd: (record: TerminalRecord) => void,
  ) {}

  get(id: string): AgentTerminal | undefined {
    // Read to hear of new ones.
    void this.count.value;
    return this.terminals.get(id);
  }

  private needed(id: string): Running {
    const terminal = this.terminals.get(id);
    if (!terminal) throw new Error(`There is no terminal ${id}.`);
    return terminal;
  }

  private add(terminal: Running): void {
    this.terminals.set(terminal.id, terminal);
    this.count.value = this.terminals.size;
  }

  async create(request: TerminalRequest, cwd: string): Promise<string> {
    // Unique also in the transcript of a session that is resumed.
    const id = `terminal-${Date.now().toString(36)}-${this.next++}`;
    const terminal = new Running(id, [request.command, ...request.args].join(" "), this.onEnd, Math.max(0, request.outputLimit ?? DEFAULT_LIMIT));
    terminal.process = await this.run(
      { command: request.command, args: request.args, cwd, env: request.env },
      { data: (text) => terminal.push(text), exit: (code) => terminal.end({ code, signal: terminal.killed ? "SIGKILL" : null }) },
    );
    this.add(terminal);
    return id;
  }

  /** The agent tells of a command that it runs itself. */
  told(id: string, { data, exit }: { data?: string; exit?: TerminalExit }): void {
    let terminal = this.terminals.get(id);
    // Of the commands run here, this app knows better.
    if (terminal?.process || terminal?.exit.peek()) return;
    if (!terminal) this.add((terminal = new Running(id, "", this.onEnd)));
    if (data) terminal.push(data);
    if (exit) terminal.end(exit);
  }

  /** The agent will tell no more of this command. */
  toldAll(id: string): void {
    const terminal = this.terminals.get(id);
    if (terminal && !terminal.process) terminal.end({ code: null, signal: null });
  }

  output(id: string): { output: string; truncated: boolean; exit?: TerminalExit } {
    const { plain, exit } = this.needed(id);
    const ended = exit.peek();
    return { output: plain.text, truncated: plain.truncated, ...(ended ? { exit: ended } : {}) };
  }

  wait(id: string): Promise<TerminalExit> {
    return this.needed(id).done;
  }

  kill(id: string): void {
    const terminal = this.needed(id);
    if (terminal.exit.peek()) return;
    if (!terminal.process) return terminal.end({ code: null, signal: null });
    terminal.killed = true;
    terminal.process.kill();
  }

  /** The agent is done with it. It stays to be shown. */
  release(id: string): void {
    this.kill(id);
  }

  killAll(): void {
    for (const id of this.terminals.keys()) this.kill(id);
  }
}
