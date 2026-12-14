// tasks.json version 2 (SRS WB-12): the tasks of a folder's
// .vscode/tasks.json and of a workspace file's "tasks" section, read with
// VS Code's rules: per-OS overrides, top-level defaults, groups, dependsOn,
// background tasks and problem matchers. "npm" and "typescript" tasks, which
// VS Code's built-in extensions provide, become the shell commands those
// extensions run. What other kinds of tasks run, their extension says.

import type { Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import type { PseudoProgram } from "../terminal/terminalInstance";
import { NAMED_MATCHERS, parseMatcher, type MatcherConfig, type ProblemMatcher } from "./problemMatcher";

export type Os = "osx" | "windows" | "linux";

/** A command or argument; an object says how to quote it. */
export type CommandString = string | { value: string | string[]; quoting?: "escape" | "strong" | "weak" };

export interface ShellOptions {
  executable?: string;
  args?: string[];
}

export interface CommandOptions {
  cwd?: string;
  env?: Record<string, string>;
  shell?: ShellOptions;
}

export interface Presentation {
  echo: boolean;
  reveal: "always" | "silent" | "never";
  revealProblems: "never" | "onProblem" | "always";
  focus: boolean;
  panel: "shared" | "dedicated" | "new";
  showReuseMessage: boolean;
  clear: boolean;
  close: boolean;
  /** Tasks with the same group share a terminal split. */
  group?: string;
}

export const DEFAULT_PRESENTATION: Presentation = {
  echo: true,
  reveal: "always",
  revealProblems: "never",
  focus: false,
  panel: "shared",
  showReuseMessage: true,
  clear: false,
  close: false,
};

export interface TaskGroup {
  kind: "build" | "test";
  /** True, or a glob: the default for files that match it. */
  isDefault: boolean | string;
}

/** dependsOn: a label, or an npm or typescript task's identity. */
export type TaskReference = string | { type: string; [key: string]: unknown };

export interface TaskFolder {
  path: string;
  name: string;
}

export interface Task {
  label: string;
  /** The type written in tasks.json: shell, process, npm, typescript, or one of an extension. */
  type: string;
  /** How it runs: through the shell, the command as a process, or as whatever fills the terminal (`open`). */
  runtime: "shell" | "process" | "custom";
  /** The folder whose tasks.json has it; for a workspace file's task, the first folder. */
  folder?: TaskFolder;
  /** Defined in the workspace file rather than a folder's tasks.json. */
  inWorkspaceFile: boolean;
  /** Its place in the file's "tasks" array; -1 if it is in no file. */
  index: number;
  command?: CommandString;
  args: CommandString[];
  options: CommandOptions;
  group?: TaskGroup;
  dependsOn: TaskReference[];
  dependsOrder: "parallel" | "sequence";
  isBackground: boolean;
  problemMatchers: ProblemMatcher[];
  presentation: Presentation;
  detail?: string;
  hide: boolean;
  /** Tasks run automatically when the folder opens. */
  runOn: "default" | "folderOpen";
  instanceLimit: number;
  reevaluateOnRerun: boolean;
  /** What tells it from others of its type, such as an npm task's script and package folder. */
  identity?: Record<string, unknown>;
  /** Why it cannot run. */
  unsupported?: string;
  /** It is in a file, and only an extension can say what it runs. */
  needsProvider?: boolean;
  /** Where it comes from, if it is in no file. */
  provided?: { source: string; name: string };
  /** The matchers by name, as a file has them. */
  matcherNames?: string[];
  /** Whoever provides it, or says what it runs, knows it by this. */
  handle?: number;
  /** Starts what fills the terminal. */
  open?(identity: Record<string, unknown>): Promise<PseudoProgram>;
}

export interface InputConfig {
  id: string;
  type: "promptString" | "pickString" | "command";
  description?: string;
  default?: string;
  password?: boolean;
  options?: (string | { label?: string; value: string })[];
  command?: string;
  args?: unknown;
}

export interface TaskFile {
  tasks: Task[];
  inputs: InputConfig[];
  /** Problems found reading it, worded as VS Code's. */
  issues: string[];
}

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const asString = (v: unknown) => (typeof v === "string" ? v : undefined);
const asBoolean = (v: unknown) => (typeof v === "boolean" ? v : undefined);

function commandString(value: unknown): CommandString | undefined {
  if (typeof value === "string") return value;
  if (isObject(value) && (typeof value.value === "string" || (Array.isArray(value.value) && value.value.every((v) => typeof v === "string")))) {
    const quoting = value.quoting === "escape" || value.quoting === "strong" || value.quoting === "weak" ? value.quoting : undefined;
    return { value: value.value as string | string[], quoting };
  }
  return undefined;
}

function optionsOf(value: unknown, issues: string[]): CommandOptions | undefined {
  if (!isObject(value)) return undefined;
  const result: CommandOptions = {};
  if (value.cwd !== undefined) {
    if (typeof value.cwd === "string") result.cwd = value.cwd;
    else issues.push(t("Warning: options.cwd must be of type string. Ignoring value {0}", JSON.stringify(value.cwd)));
  }
  if (isObject(value.env)) result.env = Object.fromEntries(Object.entries(value.env).map(([k, v]) => [k, String(v)]));
  if (isObject(value.shell)) {
    const shell: ShellOptions = {};
    if (typeof value.shell.executable === "string") shell.executable = value.shell.executable;
    if (Array.isArray(value.shell.args)) shell.args = value.shell.args.filter((a): a is string => typeof a === "string");
    result.shell = shell;
  }
  return result;
}

/** VS Code's assignProperties: `source` wins; env and shell merge. */
function assignOptions(target: CommandOptions | undefined, source: CommandOptions | undefined): CommandOptions | undefined {
  if (!source) return target;
  if (!target) return { ...source };
  return {
    cwd: source.cwd ?? target.cwd,
    env: target.env && source.env ? { ...target.env, ...source.env } : (source.env ?? target.env),
    shell: target.shell && source.shell ? { ...target.shell, ...source.shell } : (source.shell ?? target.shell),
  };
}

/** VS Code's fillProperties: only what `target` leaves unset. */
function fillOptions(target: CommandOptions | undefined, source: CommandOptions | undefined): CommandOptions | undefined {
  if (!source) return target;
  if (!target) return { ...source };
  return {
    cwd: target.cwd ?? source.cwd,
    env: target.env ?? source.env,
    shell: target.shell && source.shell ? { ...source.shell, ...target.shell } : (target.shell ?? source.shell),
  };
}

function presentationOf(value: Json): Partial<Presentation> {
  const result: Partial<Presentation> = {};
  // The 0.1.0 names, still read by VS Code.
  if (typeof value.echoCommand === "boolean") result.echo = value.echoCommand;
  if (value.showOutput === "always" || value.showOutput === "silent" || value.showOutput === "never") result.reveal = value.showOutput;
  const p = isObject(value.presentation) ? value.presentation : undefined;
  if (!p) return result;
  if (typeof p.echo === "boolean") result.echo = p.echo;
  if (p.reveal === "always" || p.reveal === "silent" || p.reveal === "never") result.reveal = p.reveal;
  if (p.revealProblems === "never" || p.revealProblems === "onProblem" || p.revealProblems === "always") result.revealProblems = p.revealProblems;
  if (typeof p.focus === "boolean") result.focus = p.focus;
  if (p.panel === "shared" || p.panel === "dedicated" || p.panel === "new") result.panel = p.panel;
  if (typeof p.showReuseMessage === "boolean") result.showReuseMessage = p.showReuseMessage;
  if (typeof p.clear === "boolean") result.clear = p.clear;
  if (typeof p.close === "boolean") result.close = p.close;
  if (typeof p.group === "string") result.group = p.group;
  return result;
}

interface CommandPart {
  type?: string;
  command?: CommandString;
  args?: CommandString[];
  options?: CommandOptions;
  presentation: Partial<Presentation>;
}

function commandPart(value: Json, issues: string[]): CommandPart {
  const result: CommandPart = { presentation: presentationOf(value) };
  if (typeof value.type === "string") result.type = value.type;
  const command = commandString(value.command);
  if (command !== undefined) result.command = command;
  if (Array.isArray(value.args)) {
    result.args = [];
    for (const arg of value.args) {
      const converted = commandString(arg);
      if (converted !== undefined) result.args.push(converted);
      else issues.push(t("Error: command argument must either be a string or a quoted string. Provided value is:\n{0}", JSON.stringify(arg, undefined, 4)));
    }
  }
  const options = optionsOf(value.options, issues);
  if (options) result.options = options;
  return result;
}

/** A part with its OS section applied over it; an OS's args replace the others. */
function withOs(value: Json, os: Os, issues: string[]): CommandPart {
  const base = commandPart(value, issues);
  const specific = isObject(value[os]) ? commandPart(value[os], issues) : undefined;
  if (!specific) return base;
  return {
    type: specific.type ?? base.type,
    command: specific.command ?? base.command,
    args: specific.args ?? base.args,
    options: assignOptions(base.options, specific.options),
    presentation: { ...base.presentation, ...specific.presentation },
  };
}

function groupOf(value: unknown): TaskGroup | undefined {
  if (value === "build" || value === "test") return { kind: value, isDefault: false };
  if (isObject(value) && (value.kind === "build" || value.kind === "test")) {
    const isDefault = typeof value.isDefault === "boolean" || typeof value.isDefault === "string" ? value.isDefault : false;
    return { kind: value.kind, isDefault };
  }
  return undefined;
}

function matchersOf(value: unknown, issues: string[]): ProblemMatcher[] {
  if (value === undefined) return [];
  const list = Array.isArray(value) ? value : [value];
  const result: ProblemMatcher[] = [];
  for (const item of list) {
    if (typeof item !== "string" && !isObject(item)) continue;
    const matcher = parseMatcher(item as string | MatcherConfig, (m) => issues.push(m));
    if (matcher) result.push(matcher);
  }
  return result;
}

function dependsOf(value: unknown): TaskReference[] {
  const list = value === undefined ? [] : Array.isArray(value) ? value : [value];
  return list.filter((d): d is TaskReference => typeof d === "string" || (isObject(d) && typeof d.type === "string"));
}

const BUILT_IN_TYPES = new Set(["shell", "process", "npm", "typescript"]);

/** A type of tasks that an extension has. */
export interface TaskType {
  type: string;
  /** What tells its tasks apart, by name. */
  properties: readonly string[];
  required: readonly string[];
}
const taskTypes = new Map<string, TaskType>();
export const contributedTypes = (): TaskType[] => [...taskTypes.values()];
/** Adds a type. The first one stays if there are two of the same name. */
export function contributeTaskType(type: TaskType): Disposable {
  if (!taskTypes.has(type.type)) taskTypes.set(type.type, type);
  return { dispose: () => void (taskTypes.get(type.type) === type && taskTypes.delete(type.type)) };
}

/** What every task may say about itself, whatever its type. */
const COMMON = new Set(["label", "taskName", "identifier", "command", "args", "options", "group", "dependsOn", "dependsOrder", "isBackground", "problemMatcher", "presentation", "detail", "hide", "icon", "runOptions", "promptOnClose", "osx", "windows", "linux"]);
/** What tells a task of an extension's type from the others of it. */
function identityOf(type: string, item: Json): Record<string, unknown> {
  const own = taskTypes.get(type)?.properties ?? [];
  return { type, ...Object.fromEntries(Object.entries(item).filter(([key]) => key !== "type" && (own.includes(key) || !COMMON.has(key)))) };
}

/** The label VS Code's npm and TypeScript extensions give their tasks. */
function providedLabel(type: string, task: Json): string | undefined {
  if (type === "npm" && typeof task.script === "string") {
    const path = typeof task.path === "string" && task.path ? ` - ${task.path.replace(/\/+$/, "")}` : "";
    return `npm: ${task.script}${path}`;
  }
  if (type === "typescript" && typeof task.tsconfig === "string") {
    return `tsc: ${task.option === "watch" ? "watch" : "build"} - ${task.tsconfig}`;
  }
  if (!BUILT_IN_TYPES.has(type)) {
    const { type: _, ...own } = identityOf(type, task);
    const values = Object.values(own).filter((value) => typeof value === "string" || typeof value === "number");
    return values.length ? `${type}: ${values.join(" ")}` : undefined;
  }
  return undefined;
}

export interface ParseContext {
  os: Os;
  /** The folder of a folder's tasks.json; for a workspace file, its first folder. */
  folder?: TaskFolder;
  inWorkspaceFile: boolean;
}

/** Reads one tasks.json (or a workspace file's "tasks" section), already parsed from JSONC. */
export function parseTaskFile(json: unknown, context: ParseContext): TaskFile {
  const issues: string[] = [];
  if (!isObject(json)) return { tasks: [], inputs: [], issues };
  if (json.version !== undefined && json.version !== "2.0.0") {
    issues.push(t("Task version {0} is not supported; only version 2.0.0 tasks are read.", String(json.version)));
  }
  const globals = withOs(json, context.os, issues);
  const globalMatchers = matchersOf(json.problemMatcher, issues);
  const tasks: Task[] = [];
  const list = Array.isArray(json.tasks) ? json.tasks : [];
  for (const [index, item] of list.entries()) {
    if (!isObject(item)) continue;
    const part = withOs(item, context.os, issues);
    const type = part.type ?? (typeof item.isShellCommand === "boolean" ? (item.isShellCommand ? "shell" : "process") : undefined) ?? globals.type ?? "process";
    const label = asString(item.label) ?? asString(item.taskName) ?? providedLabel(type, item) ?? (typeof part.command === "string" ? part.command : undefined);
    if (!label) {
      issues.push(t("Error: a task must have a label. The task is ignored:\n{0}", JSON.stringify(item, undefined, 4)));
      continue;
    }
    // Top-level command, args and options are defaults for tasks.
    const command = part.command ?? (part.type === undefined || BUILT_IN_TYPES.has(type) ? globals.command : undefined);
    const args = part.command === undefined && globals.args ? [...globals.args, ...(part.args ?? [])] : (part.args ?? []);
    let options = fillOptions(part.options, globals.options) ?? {};
    options = { ...options, cwd: options.cwd ?? "${workspaceFolder}" };
    const run = isObject(item.runOptions) ? item.runOptions : {};
    const task: Task = {
      label,
      type,
      runtime: type === "process" ? "process" : "shell",
      folder: context.folder,
      inWorkspaceFile: context.inWorkspaceFile,
      index,
      command,
      args,
      options,
      group: groupOf(item.group),
      dependsOn: dependsOf(item.dependsOn),
      dependsOrder: item.dependsOrder === "sequence" ? "sequence" : "parallel",
      isBackground: asBoolean(item.isBackground) ?? false,
      problemMatchers: item.problemMatcher !== undefined ? matchersOf(item.problemMatcher, issues) : globalMatchers,
      presentation: { ...DEFAULT_PRESENTATION, ...globals.presentation, ...part.presentation },
      detail: asString(item.detail),
      hide: asBoolean(item.hide) ?? false,
      runOn: run.runOn === "folderOpen" ? "folderOpen" : "default",
      instanceLimit: typeof run.instanceLimit === "number" && run.instanceLimit > 0 ? run.instanceLimit : 1,
      reevaluateOnRerun: asBoolean(run.reevaluateOnRerun) ?? true,
    };
    if (type === "npm") {
      const script = asString(item.script);
      if (!script) task.unsupported = t("An npm task needs a script.");
      task.identity = { type, script, path: asString(item.path) ?? "" };
      // The npm extension's groups, by the script's name.
      if (item.group === undefined && script) {
        if (["build", "compile", "watch"].some((n) => script.toLowerCase().includes(n))) task.group = { kind: "build", isDefault: false };
        else if (script.toLowerCase().includes("test")) task.group = { kind: "test", isDefault: false };
      }
    } else if (type === "typescript") {
      const tsconfig = asString(item.tsconfig);
      if (!tsconfig) task.unsupported = t("A typescript task needs a tsconfig.");
      const watch = item.option === "watch";
      task.identity = { type, tsconfig, option: asString(item.option) };
      // What the TypeScript extension gives its tasks, unless tasks.json says otherwise.
      if (item.isBackground === undefined) task.isBackground = watch;
      if (item.group === undefined) task.group = { kind: "build", isDefault: false };
      if (item.problemMatcher === undefined) task.problemMatchers = [{ ...NAMED_MATCHERS[watch ? "tsc-watch" : "tsc"]! }];
    } else if (!BUILT_IN_TYPES.has(type)) {
      task.identity = identityOf(type, item);
      task.needsProvider = true;
    } else if (command === undefined && task.dependsOn.length === 0) {
      issues.push(t("Error: the task '{0}' neither specifies a command nor a dependsOn property. The task will be ignored.", label));
      continue;
    }
    tasks.push(task);
  }
  const inputs: InputConfig[] = [];
  for (const input of Array.isArray(json.inputs) ? json.inputs : []) {
    if (!isObject(input) || typeof input.id !== "string") continue;
    if (input.type !== "promptString" && input.type !== "pickString" && input.type !== "command") {
      issues.push(t("Input '{0}' has an unknown type.", input.id));
      continue;
    }
    inputs.push({
      id: input.id,
      type: input.type,
      description: asString(input.description),
      default: asString(input.default),
      password: asBoolean(input.password),
      options: Array.isArray(input.options) ? (input.options.filter((o) => typeof o === "string" || (isObject(o) && typeof o.value === "string")) as InputConfig["options"]) : undefined,
      command: asString(input.command),
      args: input.args,
    });
  }
  return { tasks, inputs, issues };
}

/** Whether `reference` (from dependsOn) names `task`. */
export function refersTo(reference: TaskReference, task: Task): boolean {
  if (typeof reference === "string") return reference === task.label;
  if (!task.identity || reference.type !== task.identity.type) return false;
  return Object.entries(reference).every(([key, value]) => key === "type" || JSON.stringify(task.identity![key]) === JSON.stringify(value) || (key === "path" && String(value).replace(/\/+$/, "") === String(task.identity![key]).replace(/\/+$/, "")));
}

/** The default task of a group: the one marked default (a glob default when it matches the file), else none. */
export function defaultTask(tasks: readonly Task[], kind: "build" | "test", matches: (glob: string) => boolean): Task | undefined {
  const inGroup = tasks.filter((t) => t.group?.kind === kind);
  const globDefault = inGroup.find((t) => typeof t.group!.isDefault === "string" && matches(t.group!.isDefault as string));
  return globDefault ?? inGroup.find((t) => t.group!.isDefault === true);
}

// ---- Command lines ----

export interface ShellQuoting {
  escape: { escapeChar: string; charsToEscape: string } | string;
  strong: string;
  weak: string;
}

/** VS Code's quoting for each shell family. */
export function quotingFor(shell: string): ShellQuoting {
  const name = shell.replace(/\\/g, "/").split("/").pop()!.toLowerCase().replace(/\.exe$/, "");
  if (name === "cmd") return { escape: { escapeChar: "^", charsToEscape: ' "' }, strong: '"', weak: '"' };
  if (name === "pwsh" || name === "powershell") return { escape: { escapeChar: "`", charsToEscape: " \"'()" }, strong: "'", weak: '"' };
  return { escape: { escapeChar: "\\", charsToEscape: " \"'" }, strong: "'", weak: '"' };
}

/** Whether a plain argument needs quotes: it has a space outside quotes, as VS Code decides. */
function needsQuotes(value: string, q: ShellQuoting): boolean {
  if (value.length >= 2) {
    const first = value[0] === q.strong ? q.strong : value[0] === q.weak ? q.weak : undefined;
    if (first && first === value[value.length - 1]) return false;
  }
  const escape = typeof q.escape === "string" ? q.escape : q.escape.escapeChar;
  let quote: string | undefined;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === quote) quote = undefined;
    else if (quote !== undefined) continue;
    else if (ch === escape) i++;
    else if (ch === q.strong || ch === q.weak) quote = ch;
    else if (ch === " ") return true;
  }
  return false;
}

function quote(arg: CommandString, q: ShellQuoting): string {
  if (typeof arg === "string") return needsQuotes(arg, q) ? `${q.strong}${arg}${q.strong}` : arg;
  const value = Array.isArray(arg.value) ? arg.value.join(" ") : arg.value;
  switch (arg.quoting) {
    case "escape": {
      const { escapeChar, charsToEscape } = typeof q.escape === "string" ? { escapeChar: q.escape, charsToEscape: " " } : q.escape;
      return [...value].map((ch) => (charsToEscape.includes(ch) ? escapeChar + ch : ch)).join("");
    }
    case "weak":
      return `${q.weak}${value}${q.weak}`;
    default:
      return `${q.strong}${value}${q.strong}`;
  }
}

/** The line a shell task gives the shell: the command alone as written, or quoted with its arguments. */
export function shellCommandLine(command: CommandString, args: readonly CommandString[], shell: string): string {
  const q = quotingFor(shell);
  if (args.length === 0) return typeof command === "string" ? command : quote(command, q);
  return [quote(command, q), ...args.map((a) => quote(a, q))].join(" ");
}

/** The shell's arguments to run one command line, as VS Code adds them. */
export function shellArgs(shell: string, configured: readonly string[]): string[] {
  const name = shell.replace(/\\/g, "/").split("/").pop()!.toLowerCase().replace(/\.exe$/, "");
  if (name === "cmd") return [...configured, ...(configured.some((a) => a.toLowerCase() === "/c") ? [] : ["/d", "/c"])];
  if (name === "pwsh" || name === "powershell") return [...configured, ...(configured.some((a) => a.toLowerCase() === "-command") ? [] : ["-Command"])];
  return [...configured, ...(configured.includes("-c") ? [] : ["-c"])];
}

/** The plain text of a command string, for a process task. */
export function plainString(value: CommandString): string {
  return typeof value === "string" ? value : Array.isArray(value.value) ? value.value.join(" ") : value.value;
}
