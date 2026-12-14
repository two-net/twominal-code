// What a shell says of itself between its output (shell integration, SRS
// EXT-6): where the prompt is, what is run, and how it ended. The marks are
// those that VS Code documents (`OSC 633`). A script of ours has the shell
// write them (src-tauri/shell/). xterm.js skips them, as it does not know them.

import { signal, type ReadonlySignal } from "@preact/signals";
import { Emitter } from "../../base/event";
import { spelled } from "../../base/paths";

/** One mark: its letter, and what comes after it. */
export interface Mark {
  mark: string;
  values: string[];
}

const START = "\x1b]633;";
/** Longer ones are no marks, but a program that forgot to end one. */
const LIMIT = 1 << 17;

/** Takes the marks out of the output, also when one comes in two pieces. */
export class MarkReader {
  private rest = "";

  read(text: string): (string | Mark)[] {
    text = this.rest + text;
    this.rest = "";
    const found: (string | Mark)[] = [];
    let at = 0;
    for (;;) {
      const start = text.indexOf(START, at);
      if (start < 0) {
        const kept = beginning(text, at);
        if (kept > at) found.push(text.slice(at, kept));
        this.rest = text.slice(kept);
        return found;
      }
      if (start > at) found.push(text.slice(at, start));
      const end = /\x07|\x1b\\/g;
      end.lastIndex = start + START.length;
      const match = end.exec(text);
      if (!match) {
        if (text.length - start > LIMIT) found.push(text.slice(start));
        else this.rest = text.slice(start);
        return found;
      }
      const [mark = "", ...values] = text.slice(start + START.length, match.index).split(";");
      found.push({ mark, values: values.map(unescape) });
      at = match.index + match[0].length;
    }
  }
}

/** Where a mark may begin whose other part is still to come. */
function beginning(text: string, from: number): number {
  for (let length = Math.min(START.length - 1, text.length - from); length > 0; length--) if (text.endsWith(START.slice(0, length))) return text.length - length;
  return text.length;
}

const unescape = (value: string): string => value.replace(/\\(\\|x([0-9a-f]{2}))/gi, (_, whole: string, code?: string) => (code ? String.fromCharCode(parseInt(code, 16)) : whole));

/** A command line that the shell runs. */
export interface Execution {
  readonly line: string;
  /** The shell itself said so, not a program that writes what looks like it. */
  readonly trusted: boolean;
  readonly cwd: string | undefined;
  /** What `run` was given for it, if it came from there. */
  readonly key: string | undefined;
}

export class ShellIntegration {
  private readonly reader = new MarkReader();
  private readonly isReady = signal(false);
  /** The shell says what it runs. */
  readonly ready: ReadonlySignal<boolean> = this.isReady;
  private readonly folder = signal<string | undefined>(undefined);
  readonly cwd: ReadonlySignal<string | undefined> = this.folder;
  private readonly running = signal<Execution | undefined>(undefined);
  readonly execution: ReadonlySignal<Execution | undefined> = this.running;
  private line: { text: string; trusted: boolean } | undefined;
  /** What was typed for somebody, and is to be run next. */
  private readonly asked: string[] = [];

  private readonly started = new Emitter<Execution>();
  readonly onDidStart = this.started.event;
  private readonly written = new Emitter<string>();
  /** What a command writes, as it is, until it has ended. */
  readonly onDidWrite = this.written.event;
  private readonly ended = new Emitter<{ execution: Execution; code: number | undefined }>();
  readonly onDidEnd = this.ended.event;

  constructor(private readonly nonce: string) {}

  /** The output of the terminal, in the order it comes. */
  read(text: string): void {
    for (const piece of this.reader.read(text)) {
      if (typeof piece !== "string") this.take(piece);
      else if (this.running.peek()) this.written.fire(piece);
    }
  }

  /** The next command is the one that was typed for `key`. */
  expect(key: string): void {
    this.asked.push(key);
  }

  private take({ mark, values }: Mark): void {
    switch (mark) {
      case "A":
        // The prompt is there again, whatever became of the command.
        this.end(undefined);
        this.isReady.value = true;
        break;
      case "E":
        this.line = { text: values[0] ?? "", trusted: values[1] === this.nonce };
        break;
      case "C": {
        this.end(undefined);
        const execution: Execution = { line: this.line?.text ?? "", trusted: !!this.line?.trusted, cwd: this.folder.peek(), key: this.asked.shift() };
        this.line = undefined;
        this.running.value = execution;
        this.started.fire(execution);
        break;
      }
      case "D":
        this.end(values[0] ? Number(values[0]) : undefined);
        break;
      case "P": {
        const [, name, value] = /^(\w+)=([^]*)$/.exec(values.join(";")) ?? [];
        if (name === "Cwd" && value) this.folder.value = spelled(value);
        break;
      }
    }
  }

  /** The terminal's program has ended, or the command has. */
  end(code: number | undefined): void {
    const execution = this.running.peek();
    if (!execution) return;
    this.running.value = undefined;
    this.ended.fire({ execution, code });
  }
}

/** Something that only the window and its shell know. */
export const newNonce = (): string => crypto.randomUUID();
