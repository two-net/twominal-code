// Output channels (SRS WB-14): named logs shown in the Output panel. The
// "Main" channel carries the app's own log, Rust side included.

import { signal, type Signal } from "@preact/signals";
import { attachLogger, error as logError, info as logInfo, warn as logWarn } from "@tauri-apps/plugin-log";

const MAX_LINES = 20_000;

export interface OutputChannel {
  id: string;
  name: string;
  lines: Signal<string[]>;
  append(text: string): void;
  appendLine(line: string): void;
  /** Has only this text from now on. */
  replace(text: string): void;
  clear(): void;
  /** Takes the channel out of the list. */
  dispose(): void;
}

export const outputChannels = signal<OutputChannel[]>([]);
export const activeOutputChannel = signal<string>("main");

export function getOutputChannel(id: string, name = id): OutputChannel {
  const existing = outputChannels.value.find((c) => c.id === id);
  if (existing) return existing;
  const lines = signal<string[]>([]);
  let partial = "";
  const push = (newLines: string[]) => {
    const next = lines.value.concat(newLines);
    lines.value = next.length > MAX_LINES ? next.slice(next.length - MAX_LINES) : next;
  };
  const channel: OutputChannel = {
    id,
    name,
    lines,
    append(text) {
      const parts = (partial + text).split(/\r?\n/);
      partial = parts.pop() ?? "";
      if (parts.length) push(parts);
    },
    appendLine(line) {
      push([partial + line]);
      partial = "";
    },
    replace(text) {
      partial = "";
      const parts = text.split(/\r?\n/);
      partial = parts.pop() ?? "";
      lines.value = parts.slice(-MAX_LINES);
    },
    clear() {
      lines.value = [];
      partial = "";
    },
    dispose() {
      outputChannels.value = outputChannels.peek().filter((c) => c !== channel);
      if (activeOutputChannel.peek() === id) activeOutputChannel.value = "main";
    },
  };
  outputChannels.value = [...outputChannels.value, channel].sort((a, b) => a.name.localeCompare(b.name));
  return channel;
}

const LEVEL = ["", "trace", "debug", "info", "warning", "error"];

function timestamp(): string {
  const d = new Date();
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** Writes to the app log. Lines reach the Main channel back through `attachLogger`. */
export const mainLog = {
  info: (message: string) => void logInfo(message),
  warn: (message: string) => void logWarn(message),
  error: (message: string) => void logError(message),
};

export async function startMainLog(): Promise<void> {
  const channel = getOutputChannel("main", "Main");
  await attachLogger(({ level, message }) => {
    channel.appendLine(`${timestamp()} [${LEVEL[level] ?? "info"}] ${message}`);
  });
}
