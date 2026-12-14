// How shells are spoken to: what an argument has to look like, and how one is
// told to run a line.

import { basename } from "./paths";

/** "pwsh" of "C:\Program Files\PowerShell\7\pwsh.exe". */
export const shellName = (program: string): string => basename(program).toLowerCase().replace(/\.exe$/, "");

const isPowerShell = (name: string) => name === "pwsh" || name === "powershell";

// What each takes for one word as it is.
const PLAIN_FOR_CMD = /^[\w@+:.\\/-]+$/;
const PLAIN_FOR_POWERSHELL = /^(?:[\w+:.\\/][\w+:.\\/-]*|-[\w-]+)$/;
const PLAIN = /^[\w@%+=:,./-]+$/;

/** An argument as a shell takes it. `shell`: its name or its path. */
export function quoted(argument: string, shell = ""): string {
  const name = shellName(shell);
  // A backslash before the last quote would be one of the two to a program.
  if (name === "cmd") return PLAIN_FOR_CMD.test(argument) ? argument : `"${argument.replace(/"/g, '""').replace(/\\+$/, "$&$&")}"`;
  if (isPowerShell(name)) return PLAIN_FOR_POWERSHELL.test(argument) ? argument : `'${argument.replace(/'/g, "''")}'`;
  // Git Bash takes "c:/a/b" too, and a backslash means something in it.
  const text = /^[a-zA-Z]:\\/.test(argument) ? argument.replace(/\\/g, "/") : argument;
  return PLAIN.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;
}

/** `line` so that PowerShell runs what it begins with, also if that is in quotes. Alone that is a text. */
export const runnable = (line: string, shell = ""): string => (isPowerShell(shellName(shell)) && /^['"]/.test(line) ? `& ${line}` : line);

/** A program with its arguments as a line for a shell. */
export const lineOf = (words: readonly string[], shell = ""): string => runnable(words.map((word) => quoted(word, shell)).join(" "), shell);

/** The arguments that have a shell run one line, which comes after them. */
export function runsLine(shell: string, configured: readonly string[]): string[] {
  const name = shellName(shell);
  if (name === "cmd") return [...configured, ...(configured.some((a) => a.toLowerCase() === "/c") ? [] : ["/d", "/c"])];
  if (isPowerShell(name)) return [...configured, ...(configured.some((a) => a.toLowerCase() === "-command") ? [] : ["-Command"])];
  return [...configured, ...(configured.includes("-c") ? [] : ["-c"])];
}

/**
 * The arguments in a command line for Windows, which has only that: a program
 * takes it apart itself, and most do it so. cmd gets the rest of its line as
 * it is.
 */
export function argumentsIn(line: string, shell = ""): string[] {
  if (shellName(shell) === "cmd") {
    const [, switches = "", rest = ""] = /^\s*((?:\/\w\S*\s+)*)([^]*)$/.exec(line)!;
    return [...switches.trim().split(/\s+/), rest.trim()].filter(Boolean);
  }
  const found: string[] = [];
  let word: string | undefined;
  let within = false;
  for (const [piece, slashes] of line.matchAll(/(\\*)"|[^]/g)) {
    if (slashes !== undefined) {
      // Two backslashes before a quote are one, and one alone makes the quote a part of the text.
      word = (word ?? "") + "\\".repeat(slashes.length >> 1);
      if (slashes.length % 2) word += '"';
      else within = !within;
    } else if (within || !/\s/.test(piece)) word = (word ?? "") + piece;
    else if (word !== undefined) {
      found.push(word);
      word = undefined;
    }
  }
  if (word !== undefined) found.push(word);
  return found;
}
