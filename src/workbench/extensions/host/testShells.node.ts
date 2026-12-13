// Programs in terminals, for tests: the test says what they write and when
// they end.

import { world } from "./testWindow.node";
import { h, render } from "preact";
import type { TerminalSpawnOptions } from "../../../platform/ipc";

export interface Shell {
  id: number;
  options: TerminalSpawnOptions;
  /** What was typed so far. */
  typed: string;
  say(text: string): void;
  exit(code: number | null): void;
}

/** All that were started, the last one last. */
export const shells: Shell[] = [];
export const lastShell = () => shells.at(-1)!;

/** Draws the panel's terminals, which start once they are seen. */
export async function showTerminals(): Promise<void> {
  const { TerminalView } = await import("../../terminal/TerminalView");
  render(h(TerminalView, {}), document.body.appendChild(document.createElement("div")));
}

/** Has terminals start such programs. There is none at "/not/there". */
export function useTestShells(): void {
  Object.assign(world.handlers, {
    terminal_spawn: ({ args }: { args: { options: TerminalSpawnOptions; onData: { onmessage(data: ArrayBuffer): void }; onExit: { onmessage(code: number | null): void } } }) => {
      const { options, onData, onExit } = args;
      const id = shells.length + 1;
      if (options.shell === "/not/there") throw { code: "ENOENT", message: "It is not there." };
      shells.push({ id, options, typed: "", say: (text) => onData.onmessage(new TextEncoder().encode(text).buffer as ArrayBuffer), exit: (code) => onExit.onmessage(code) });
      return { id, pid: 1000 + id, shell: options.shell ?? "/bin/zsh", args: options.args ?? [], integrated: !!options.integration };
    },
    terminal_write: ({ args }: { args: { id: number; data: string } }) => void (shells[args.id - 1]!.typed += args.data),
    terminal_resize: () => undefined,
    terminal_kill: ({ args }: { args: { id: number } }) => void queueMicrotask(() => shells[args.id - 1]!.exit(null)),
    terminal_process: () => ({ name: null, cwd: null }),
    terminal_which: ({ args }: { args: { programs: string[] } }) => args.programs,
    env_login: () => ({ HOME: "/home" }),
  });
}
