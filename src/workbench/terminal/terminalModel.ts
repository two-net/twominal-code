// The integrated terminal's rules that need no terminal: profiles, starting
// folders, titles, which keys skip the shell, colours and pane sizes. The
// defaults are VS Code's (MIT), so imported settings mean the same here.

import type { OS } from "../../base/os";
import skipShellDefaults from "./skipShellDefaults.json";

export type PlatformKey = "osx" | "linux" | "windows";

export function platformKey(os: OS): PlatformKey {
  return os === "macos" ? "osx" : os;
}

/** A `terminal.integrated.profiles.*` entry. */
export interface TerminalProfile {
  /** A program, or candidates tried in turn. */
  path?: string | string[];
  /** Windows-only: a shell found by name ("PowerShell", "Git Bash"). */
  source?: "PowerShell" | "Git Bash";
  args?: string | string[];
  env?: Record<string, string | null>;
  icon?: string;
  overrideName?: boolean;
}

export interface NamedProfile {
  name: string;
  profile: TerminalProfile;
}

/** VS Code's default `terminal.integrated.profiles.*`. */
export const DEFAULT_PROFILES: Record<PlatformKey, Record<string, TerminalProfile>> = {
  osx: {
    bash: { path: "bash", args: ["-l"], icon: "terminal-bash" },
    zsh: { path: "zsh", args: ["-l"] },
    fish: { path: "fish", args: ["-l"] },
    tmux: { path: "tmux", icon: "terminal-tmux" },
    pwsh: { path: "pwsh", icon: "terminal-powershell" },
  },
  linux: {
    bash: { path: "bash", icon: "terminal-bash" },
    zsh: { path: "zsh" },
    fish: { path: "fish" },
    tmux: { path: "tmux", icon: "terminal-tmux" },
    pwsh: { path: "pwsh", icon: "terminal-powershell" },
  },
  windows: {
    PowerShell: { source: "PowerShell", icon: "terminal-powershell" },
    "Command Prompt": {
      path: ["${env:windir}\\Sysnative\\cmd.exe", "${env:windir}\\System32\\cmd.exe"],
      args: [],
      icon: "terminal-cmd",
    },
    "Git Bash": { source: "Git Bash", icon: "terminal-git-bash" },
  },
};

const SOURCES: Record<NonNullable<TerminalProfile["source"]>, string[]> = {
  PowerShell: ["pwsh.exe", "powershell.exe"],
  "Git Bash": [
    "${env:ProgramW6432}\\Git\\bin\\bash.exe",
    "${env:ProgramFiles}\\Git\\bin\\bash.exe",
    "${env:LocalAppData}\\Programs\\Git\\bin\\bash.exe",
  ],
};

/** The profiles a setting defines; `null` entries hide a default. */
export function profileList(setting: unknown): NamedProfile[] {
  if (!setting || typeof setting !== "object" || Array.isArray(setting)) return [];
  const list: NamedProfile[] = [];
  for (const [name, value] of Object.entries(setting as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const profile = value as TerminalProfile;
    if (profileCandidates(profile).length === 0) continue;
    list.push({ name, profile });
  }
  return list;
}

/** The programs a profile may run, in the order to try them. */
export function profileCandidates(profile: TerminalProfile): string[] {
  if (profile.path !== undefined) {
    const paths = Array.isArray(profile.path) ? profile.path : [profile.path];
    return paths.filter((p): p is string => typeof p === "string" && p.trim() !== "");
  }
  return profile.source ? SOURCES[profile.source] ?? [] : [];
}

export function profileArgs(profile: TerminalProfile): string[] | undefined {
  if (profile.args === undefined) return undefined;
  if (typeof profile.args === "string") return [profile.args];
  return profile.args.filter((a): a is string => typeof a === "string");
}

/** The basename of a program path without ".exe": "/bin/zsh" is "zsh". */
export function programName(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.exe$/i, "");
}

/**
 * The folder a new terminal starts in: `terminal.integrated.cwd` (relative
 * to the workspace folder), else the workspace folder, else home.
 */
export function startingFolder(setting: unknown, workspaceFolder: string | undefined, home: string | undefined): string | undefined {
  const value = typeof setting === "string" ? substitute(setting.trim(), workspaceFolder, home) : "";
  if (value) {
    if (isAbsolute(value)) return value;
    const base = workspaceFolder ?? home;
    if (base) return joinPath(base, value);
  }
  return workspaceFolder ?? home;
}

function substitute(value: string, workspaceFolder: string | undefined, home: string | undefined): string {
  return value.replace(/\$\{(workspaceFolder|workspaceRoot|workspaceFolderBasename|userHome)\}/g, (match, name: string) => {
    if (name === "userHome") return home ?? match;
    if (!workspaceFolder) return match;
    return name === "workspaceFolderBasename" ? programName(workspaceFolder) : workspaceFolder;
  }).replace(/^~(?=$|[\\/])/, home ?? "~");
}

function isAbsolute(path: string): boolean {
  return path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
}

function joinPath(base: string, rel: string): string {
  const sep = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  const parts = base.replace(/[\\/]+$/, "").split(/[\\/]/);
  for (const part of rel.split(/[\\/]+/)) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length > 1) parts.pop();
    } else parts.push(part);
  }
  return parts.join(sep) || sep;
}

export interface TitleValues {
  process?: string;
  cwd?: string;
  workspaceFolder?: string;
  sequence?: string;
  task?: string;
  local?: string;
}

/**
 * Fills a `terminal.integrated.tabs.title`-style template. `${separator}`
 * shows only between two parts that have text.
 */
export function formatTitle(template: string, values: TitleValues): string {
  const fill = (part: string) =>
    part
      .replace(/\$\{(\w+)\}/g, (_, name: string) => {
        switch (name) {
          case "process":
            return values.process ?? "";
          case "cwd":
            return values.cwd ?? "";
          case "cwdFolder":
            return values.cwd ? programName(values.cwd) : "";
          case "workspaceFolder":
            return values.workspaceFolder ?? "";
          case "workspaceFolderName":
            return values.workspaceFolder ? programName(values.workspaceFolder) : "";
          case "sequence":
            return values.sequence ?? "";
          case "task":
            return values.task ?? "";
          case "local":
            return values.local ?? "";
          default:
            return "";
        }
      })
      .trim();
  return template
    .split("${separator}")
    .map(fill)
    .filter((part) => part !== "")
    .join(" - ");
}

/** What counts as the address of a page, as the xterm.js addon for links has it. */
export const WEB_LINK = /(https?|HTTPS?):[/]{2}[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/;
export const webLinksIn = (text: string): { start: number; url: string }[] => [...text.matchAll(new RegExp(WEB_LINK, "g"))].map(({ index, 0: url }) => ({ start: index, url }));

/** `terminal.integrated.commandsToSkipShell`: adds to the defaults; "-id" takes one away. */
export function commandsToSkipShell(setting: unknown): Set<string> {
  const commands = new Set<string>(skipShellDefaults as string[]);
  if (Array.isArray(setting)) {
    for (const entry of setting) {
      if (typeof entry !== "string") continue;
      if (entry.startsWith("-")) commands.delete(entry.slice(1));
      else commands.add(entry);
    }
  }
  return commands;
}

/** VS Code's ANSI colours (terminalColorRegistry.ts). */
export const ANSI_COLORS = {
  light: ["#000000", "#cd3131", "#107C10", "#949800", "#0451a5", "#bc05bc", "#0598bc", "#555555", "#666666", "#f14c4c", "#14CE14", "#b5ba00", "#3b8eea", "#d670d6", "#29b8db", "#a5a5a5"],
  dark: ["#000000", "#cd3131", "#0DBC79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5", "#666666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#e5e5e5"],
} as const;

const ANSI_NAMES = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

export type AnsiTheme = Record<(typeof ANSI_NAMES)[number], string>;

export function ansiTheme(scheme: "light" | "dark"): AnsiTheme {
  const colors = ANSI_COLORS[scheme];
  return Object.fromEntries(ANSI_NAMES.map((name, i) => [name, colors[i]])) as AnsiTheme;
}

/**
 * Moves the border after pane `index` by `delta` (fractions of the whole),
 * keeping every pane at least `min`. Sizes sum to 1.
 */
export function resizePanes(sizes: readonly number[], index: number, delta: number, min: number): number[] {
  const next = [...sizes];
  if (index < 0 || index >= next.length - 1) return next;
  const left = next[index]!;
  const right = next[index + 1]!;
  const clamped = Math.max(min - left, Math.min(right - min, delta));
  next[index] = left + clamped;
  next[index + 1] = right - clamped;
  return next;
}

/** Even sizes for `count` panes. */
export function evenSizes(count: number): number[] {
  return Array.from({ length: count }, () => 1 / count);
}

export interface PathCandidate {
  text: string;
  path: string;
  line?: number;
  column?: number;
  /** Columns in the line, end exclusive. */
  start: number;
  end: number;
}

/** Things in a line of output that look like file paths, with a line and column after them. */
export function findPathCandidates(text: string): PathCandidate[] {
  const pattern = /(?:~|\.{1,2}|[A-Za-z]:)?(?:[\\/]?[\w.@+-]+)*[\\/]?[\w@+-]+\.[\w]+(?:(?::(\d+)(?::(\d+))?)|(?:\((\d+)(?:,\s*(\d+))?\)))?/g;
  const candidates: PathCandidate[] = [];
  for (const match of text.matchAll(pattern)) {
    const whole = match[0];
    const suffix = whole.search(/(?::\d|\(\d)/);
    const path = suffix >= 0 ? whole.slice(0, suffix) : whole;
    // Skip URLs (the web links addon has them) and numbers like versions.
    const before = text.slice(Math.max(0, match.index! - 12), match.index!);
    if (whole.startsWith("//") || /[\w-]+:\/*$/.test(before)) continue;
    if (!/[\\/]/.test(path) && !/\.[A-Za-z][\w]*$/.test(path)) continue;
    if (/^\d+(\.\d+)+$/.test(path)) continue;
    const line = Number(match[1] ?? match[3]) || undefined;
    const column = Number(match[2] ?? match[4]) || undefined;
    candidates.push({ text: whole, path, line, column, start: match.index!, end: match.index! + whole.length });
  }
  return candidates;
}

/** A path from the output, made absolute against the terminal's folder. */
export function resolveOutputPath(path: string, base: string | undefined): string | undefined {
  if (path.startsWith("/") || /^[A-Za-z]:[\\/]/.test(path)) return path;
  if (path.startsWith("~")) return undefined;
  if (!base) return undefined;
  const parts = base.replace(/[\\/]+$/, "").split(/[\\/]/);
  for (const part of path.split(/[\\/]+/)) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

/** A notice in a terminal, formatted as VS Code writes them: " * " in reverse video, then the text. */
export function formatTerminalMessage(message: string, excludeLeadingNewLine = false): string {
  return `${excludeLeadingNewLine ? "" : "\r\n"}\x1b[0m\x1b[7m * \x1b[0m ${message} \x1b[0m\n\r`;
}
