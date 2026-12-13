// Running tasks (SRS WB-12): reads the tasks of every folder's
// .vscode/tasks.json and of the workspace file, runs them in terminals as
// VS Code does (the shell's command line, reused terminals, the "Executing
// task" and "Terminal will be reused" notices), runs their dependencies
// first, and feeds their output to problem matchers, whose markers show in
// Problems.

import { computed, signal, type Signal } from "@preact/signals";
import { applyEdits, modify, parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import { matchGlob } from "../../base/glob";
import { os } from "../../base/os";
import { basename, isWindowsPath, join, resolvePath } from "../../base/paths";
import { textFiles } from "../../editor-core/textFiles";
import { writeFileThroughEditor } from "../../editor-core/workspaceEdit";
import { errorMessage, loginEnv, readTextFile, stat } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { unsaved } from "../editor/documents";
import { saveAll } from "../editor/editorActions";
import { editors, inputPath } from "../editor/editors";
import { markedPaths, PROBLEMS_VIEW_ID, setMarkers } from "../markers/markers";
import { notifications } from "../notifications/notifications";
import { activeOutputChannel, getOutputChannel } from "../output/output";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { commandService } from "../services";
import { workspaceMemento } from "../session/session";
import type { TerminalInstance, TerminalLaunch } from "../terminal/terminalInstance";
import { formatTerminalMessage } from "../terminal/terminalModel";
import { automationShell, createTerminal, focusWhenShown, setActiveTerminal, TERMINAL_VIEW_ID, withTerminalEnv } from "../terminal/terminalService";
import { requestTrust, workspaceTrusted } from "../trust/trust";
import { openPanel } from "../views/views";
import { workbenchState, workspaceData, workspaceFile, workspaceFolders, workspaceRelative } from "../workspace";
import { pickWorkspaceFolder } from "../workspacePicker";
import { LineSplitter, ProblemCollector, stripAnsi, type MarkerSink, type ProblemMatcher } from "./problemMatcher";
import {
  defaultTask,
  parseTaskFile,
  plainString,
  refersTo,
  shellArgs,
  shellCommandLine,
  type CommandString,
  type InputConfig,
  type Os,
  type Task,
  type TaskFolder,
  type TaskReference,
} from "./taskConfig";
import { resolveString, resolveVariables, VariableCancelled, VariableError, type VariableContext } from "./variables";

export interface TaskSet {
  tasks: Task[];
  /** Inputs by the file that defines them. */
  inputs: Map<string, InputConfig[]>;
  issues: string[];
}

export interface RunningTask {
  key: string;
  task: Task;
  terminal: TerminalInstance;
  /** A background task between its begin and end patterns. */
  busy: Signal<boolean>;
  /** Settles when it ended, or (background) when its first cycle ended: whether it succeeded. */
  ready: Promise<boolean>;
  /** Settles with the exit code when its program ends. */
  exited: Promise<number | null>;
}

export const runningTasks = signal<readonly RunningTask[]>([]);
export const busyTasks = computed(() => runningTasks.value.filter((t) => !t.task.isBackground || t.busy.value));

const TASKS_CHANNEL = "tasks";
const channel = () => getOutputChannel(TASKS_CHANNEL, "Tasks");
const RECENT_KEY = "tasks.recent";

const osName = (): Os => (os() === "macos" ? "osx" : os() === "windows" ? "windows" : "linux");

/** The file a task comes from, as a key: the workspace file, or its folder. */
const sourceKey = (task: Task) => (task.inWorkspaceFile ? "workspace" : (task.folder?.path ?? ""));
export const taskKey = (task: Task) => `${sourceKey(task)}::${task.label}`;

/** The tasks.json that defines `task`, and where its "tasks" array is. */
function taskFileOf(task: Task): { path: string; base: (string | number)[] } | undefined {
  if (task.inWorkspaceFile) {
    const file = workspaceFile();
    return file ? { path: file, base: ["tasks", "tasks"] } : undefined;
  }
  return task.folder ? { path: join(task.folder.path, ".vscode", "tasks.json"), base: ["tasks"] } : undefined;
}

function report(issues: string[], source: string): void {
  for (const issue of issues) channel().appendLine(`${source}: ${issue}`);
}

/** Every task of the window, read afresh (files are small, and this follows edits without watching). */
export async function loadTasks(): Promise<TaskSet> {
  const set: TaskSet = { tasks: [], inputs: new Map(), issues: [] };
  const os = osName();
  for (const folder of workspaceFolders.peek()) {
    const path = join(folder.path, ".vscode", "tasks.json");
    const text = await readTextFile(path).catch(() => undefined);
    if (text === undefined) continue;
    const errors: ParseError[] = [];
    const json = parse(text, errors, { allowTrailingComma: true });
    if (errors.length) set.issues.push(`${path}: the file has syntax errors (${printParseErrorCode(errors[0]!.error)} at offset ${errors[0]!.offset}).`);
    const file = parseTaskFile(json, { os, folder: { path: folder.path, name: folder.name }, inWorkspaceFile: false });
    set.tasks.push(...file.tasks);
    set.inputs.set(folder.path, file.inputs);
    set.issues.push(...file.issues.map((i) => `${path}: ${i}`));
  }
  const section = workspaceFile() ? workspaceData.peek().tasks : undefined;
  if (section !== undefined) {
    const first = workspaceFolders.peek()[0];
    const file = parseTaskFile(section, { os, folder: first && { path: first.path, name: first.name }, inWorkspaceFile: true });
    set.tasks.push(...file.tasks);
    set.inputs.set("workspace", file.inputs);
    set.issues.push(...file.issues.map((i) => `${workspaceFile()}: ${i}`));
  }
  return set;
}

/** Loads the tasks, saying so when the files have problems. */
async function loadForUser(): Promise<TaskSet> {
  const set = await loadTasks();
  if (set.issues.length) {
    report(set.issues, "Tasks");
    notifications.warn("There are task errors. See the output for details.", {
      source: "Tasks",
      actions: [{ label: "Show Output", run: () => showTaskLog() }],
    });
  }
  return set;
}

export function showTaskLog(): void {
  channel();
  activeOutputChannel.value = TASKS_CHANNEL;
  openPanel("workbench.panel.output", false);
}

// ---- Variables ----

let env: Promise<Record<string, string>> | undefined;

function activeFile(): string | undefined {
  const input = editors.activeInput;
  const path = input ? inputPath(input) : undefined;
  return path && !path.startsWith("Untitled-") ? path : undefined;
}

function variableContext(task: Task, set: TaskSet, environment: Record<string, string>): VariableContext {
  return contextFor(task.folder, set.inputs.get(sourceKey(task)) ?? [], set, environment);
}

function contextFor(folder: TaskFolder | undefined, inputs: readonly InputConfig[], set: TaskSet, environment: Record<string, string>): VariableContext {
  const editor = editors.activeCodeEditor();
  const selection = editor?.getSelection();
  const model = editor?.getModel();
  const build = defaultTask(set.tasks, "build", () => false);
  return {
    folder,
    folders: workspaceFolders.peek().map((f) => ({ path: f.path, name: f.name })),
    file: activeFile(),
    lineNumber: selection?.positionLineNumber,
    columnNumber: selection?.positionColumn,
    selectedText: selection && model ? model.getValueInRange(selection) : undefined,
    env: environment,
    userHome: environment.HOME,
    pathSeparator: os() === "windows" ? "\\" : "/",
    defaultBuildTask: build?.label,
    config: (key, folder) => configuration.get(key, folder ? { resource: folder } : undefined),
    input: (id) => askInput(id, inputs),
    command: async (id) => commandService().executeCommand(id),
  };
}

async function askInput(id: string, inputs: readonly InputConfig[]): Promise<string | undefined> {
  const input = inputs.find((i) => i.id === id);
  if (!input) throw new VariableError(`Undefined input variable '${id}' encountered. Remove or define '${id}' to continue.`);
  switch (input.type) {
    case "promptString":
      return quickInput.input({ prompt: input.description, value: input.default, password: input.password });
    case "pickString": {
      const items = (input.options ?? []).map((o) => (typeof o === "string" ? { label: o, value: o } : { label: o.label ?? o.value, description: o.label ? o.value : undefined, value: o.value }));
      const active = items.find((i) => i.value === input.default);
      const picked = await quickInput.pick(items, { placeholder: input.description, activeItem: active, keepOrder: true });
      return picked?.value;
    }
    case "command": {
      if (!input.command) throw new VariableError(`Input '${id}' has no command.`);
      try {
        const value = await commandService().executeCommand(input.command, input.args);
        return value === undefined ? undefined : String(value);
      } catch {
        throw new VariableError(`Input '${id}' needs the command ${input.command}, which comes from an extension Twominal Code cannot run yet.`);
      }
    }
  }
}

/** The variables of a launch configuration in `folder`, with the inputs of its launch.json. */
export async function launchVariableContext(folder: TaskFolder | undefined, inputs: readonly InputConfig[]): Promise<VariableContext> {
  env ??= loginEnv().catch(() => ({}));
  return contextFor(folder, inputs, await loadTasks(), await env);
}

// ---- Terminals ----

interface TaskTerminal {
  key: string;
  panel: "shared" | "dedicated" | "new";
  group?: string;
}

const taskTerminals = new Map<TerminalInstance, TaskTerminal>();

function pruneTerminals(): void {
  for (const terminal of taskTerminals.keys()) if (terminal.isDisposed) taskTerminals.delete(terminal);
}

/** An idle terminal this task may run in again: its own dedicated one, or a shared one (its own first). */
function reusableTerminal(task: Task, key: string): TerminalInstance | undefined {
  pruneTerminals();
  const panel = task.presentation.panel;
  if (panel === "new") return undefined;
  const idle = [...taskTerminals].filter(([t, info]) => !t.running && info.panel === panel);
  return (idle.find(([, info]) => info.key === key) ?? (panel === "shared" ? idle[0] : undefined))?.[0];
}

/** VS Code's message when the program ends: how the terminal waits, if it does. */
function waitOnExit(task: Task): TerminalLaunch["waitOnExit"] {
  const p = task.presentation;
  if (p.close) return false;
  if (p.reveal === "never" && task.isBackground) return false;
  if (p.panel === "new") return () => "Press any key to close the terminal.";
  if (p.showReuseMessage) return () => "Terminal will be reused by tasks, press any key to close it.";
  return () => true;
}

function revealTerminal(terminal: TerminalInstance, focus: boolean): void {
  setActiveTerminal(terminal);
  openPanel(TERMINAL_VIEW_ID, false);
  if (focus) focusWhenShown(terminal);
}

// ---- Running ----

class TaskFailed extends Error {}

let loginEnvironment: Record<string, string> = {};
/** How each task's program last ended, by task key. */
const exitCodes = new Map<string, number | null>();
let lastCancelled = false;
let lastRun: { key: string; asked: Map<string, string> } | undefined;

function remember(task: Task): void {
  const limit = settingValue<number>("task.quickOpen.history", 30);
  const key = taskKey(task);
  const recent = (workspaceMemento.get<string[]>(RECENT_KEY) ?? []).filter((k) => k !== key);
  workspaceMemento.set(RECENT_KEY, limit > 0 ? [key, ...recent].slice(0, limit) : undefined);
}

function findDependency(reference: TaskReference, from: Task, set: TaskSet): Task | undefined {
  const candidates = set.tasks.filter((t) => refersTo(reference, t));
  // The task's own file first, then its folder's, then any.
  return candidates.find((t) => sourceKey(t) === sourceKey(from)) ?? candidates.find((t) => t.folder?.path === from.folder?.path) ?? candidates[0];
}

/** Runs a task the person chose: saves first (`task.saveBeforeRun`), then runs it and what it depends on. */
export async function runTask(task: Task, options: { set?: TaskSet; asked?: Map<string, string> } = {}): Promise<boolean> {
  if (!(await requestTrust(`The task '${task.label}' runs a program that this workspace names.`))) return false;
  const set = options.set ?? (await loadTasks());
  const save = settingValue<string>("task.saveBeforeRun", "always");
  if (unsaved.peek().length) {
    if (save === "always") await saveAll();
    else if (save === "prompt") {
      const answer = await quickInput.pick([{ label: "Save All" }, { label: "Don't Save" }], { placeholder: "Save changes before running the task?" });
      if (!answer) return false;
      if (answer.label === "Save All") await saveAll();
    }
  }
  remember(task);
  const asked = options.asked ?? new Map<string, string>();
  lastRun = { key: taskKey(task), asked: task.reevaluateOnRerun ? new Map() : asked };
  env ??= loginEnv().catch(() => ({}));
  loginEnvironment = await env;
  try {
    return await execute(task, set, asked, []);
  } catch (error) {
    if (error instanceof VariableCancelled) {
      lastCancelled = true;
      return false;
    }
    if (error instanceof VariableError || error instanceof TaskFailed) {
      notifications.error(error.message, { source: "Tasks" });
      channel().appendLine(error.message);
      return false;
    }
    throw error;
  }
}

async function execute(task: Task, set: TaskSet, asked: Map<string, string>, chain: readonly string[]): Promise<boolean> {
  const key = taskKey(task);
  if (chain.includes(key)) throw new TaskFailed(`The task '${task.label}' depends on itself: ${[...chain, key].map((k) => k.split("::").pop()).join(" → ")}.`);
  const running = runningTasks.peek().find((r) => r.key === key);
  if (running) {
    // A dependency that already runs: wait for it, as VS Code does.
    if (chain.length) return running.ready;
    notifications.info(`The task '${task.label}' is already active.`, {
      source: "Tasks",
      actions: [
        { label: "Terminate Task", run: () => terminate(running) },
        { label: "Restart Task", run: () => restart(running) },
      ],
    });
    return false;
  }
  if (task.unsupported) throw new TaskFailed(`${task.label}: ${task.unsupported}`);
  const dependencies = task.dependsOn.map((reference) => {
    const found = findDependency(reference, task, set);
    if (!found) {
      const name = typeof reference === "string" ? reference : JSON.stringify(reference);
      throw new TaskFailed(`Couldn't resolve dependent task '${name}' in workspace folder '${task.folder?.name ?? ""}'.`);
    }
    return found;
  });
  const next = [...chain, key];
  if (task.dependsOrder === "sequence") {
    for (const dependency of dependencies) if (!(await execute(dependency, set, asked, next))) return false;
  } else if (!(await Promise.all(dependencies.map((d) => execute(d, set, asked, next)))).every(Boolean)) {
    return false;
  }
  // A task that only groups others.
  if (task.command === undefined && !task.identity) return true;
  const started = await start(task, set, asked);
  return started.ready;
}

interface CommandPlan {
  command: CommandString;
  args: CommandString[];
  cwd: string;
}

/** What an npm or typescript task runs, as VS Code's extensions run it; others as written. */
async function plan(task: Task): Promise<CommandPlan> {
  const cwd = task.options.cwd ?? "${workspaceFolder}";
  const folder = task.folder?.path;
  if (task.type === "npm" && task.identity) {
    const packageFolder = folder ? resolvePath(folder, String(task.identity.path || ".")) : undefined;
    const manager = await packageManager(packageFolder);
    // The npm extension runs scripts in the package's folder.
    return { command: manager, args: ["run", String(task.identity.script)], cwd: packageFolder ?? cwd };
  }
  if (task.type === "typescript" && task.identity && folder) {
    const tsconfig = resolvePath(folder, String(task.identity.tsconfig));
    const projectDir = tsconfig.slice(0, tsconfig.lastIndexOf("/")) || "/";
    const exists = async (p: string) => !!(await stat(p).catch(() => undefined));
    const local = [join(projectDir, "node_modules", ".bin", "tsc"), join(folder, "node_modules", ".bin", "tsc")];
    let tsc = "tsc";
    for (const candidate of local) {
      if (await exists(candidate)) {
        tsc = candidate;
        break;
      }
    }
    const text = await readTextFile(tsconfig).catch(() => undefined);
    const references = text ? !!(parse(text) as { references?: unknown } | undefined)?.references : false;
    const args = [references ? "-b" : "-p", tsconfig, ...(task.identity.option === "watch" ? ["--watch"] : [])];
    return { command: tsc, args, cwd };
  }
  return { command: task.command!, args: task.args, cwd };
}

/** npm.packageManager, or the one the lock file names, as the npm extension decides. */
async function packageManager(folder: string | undefined): Promise<string> {
  const setting = settingValue<string>("npm.packageManager", "auto");
  if (setting !== "auto") return setting;
  if (!folder) return "npm";
  const has = async (name: string) => !!(await stat(join(folder, name)).catch(() => undefined));
  if ((await has("bun.lockb")) || (await has("bun.lock"))) return "bun";
  if (await has("pnpm-lock.yaml")) return "pnpm";
  if (await has("yarn.lock")) return "yarn";
  return "npm";
}

const isAbsolute = (path: string) => path.startsWith("/") || isWindowsPath(path);

/** Resolves a task's variables and starts it in a terminal. */
async function start(task: Task, set: TaskSet, asked: Map<string, string>): Promise<RunningTask> {
  const key = taskKey(task);
  const context = variableContext(task, set, loginEnvironment);
  const planned = await plan(task);
  let cwd = await resolveVariables(planned.cwd, context, asked);
  if (task.folder && !isAbsolute(cwd)) cwd = resolvePath(task.folder.path, cwd);
  const cwdStat = await stat(cwd).catch(() => undefined);
  if (cwdStat?.kind !== "directory") throw new TaskFailed(`The terminal shell CWD "${cwd}" does not exist`);
  const withCwd = { ...context, cwd };
  const resolved = await resolveVariables(
    { command: planned.command, args: planned.args, env: task.options.env ?? {}, shell: task.options.shell ?? {} },
    withCwd,
    asked,
  );
  const matchers = await resolveMatchers(task, withCwd);

  let program: string;
  let args: string[];
  let echo: string;
  if (task.runtime === "shell") {
    const automation = resolved.shell.executable ? undefined : await automationShell();
    program = resolved.shell.executable ?? automation!.shell;
    const configured = resolved.shell.args ?? automation?.args ?? [];
    const commandLine = shellCommandLine(resolved.command, resolved.args, program);
    args = [...shellArgs(program, configured), commandLine];
    echo = commandLine;
  } else {
    program = plainString(resolved.command);
    args = resolved.args.map(plainString);
    echo = [program, ...args.map((a) => (/\s/.test(a) ? `'${a}'` : a))].join(" ");
  }
  const multiRoot = workbenchState() === "workspace";
  const presentation = task.presentation;
  const preamble = presentation.echo
    ? formatTerminalMessage(multiRoot && task.folder ? `Executing task in folder ${task.folder.name}: ${echo}` : `Executing task: ${echo}`, true)
    : undefined;
  const launch: TerminalLaunch = {
    shell: program,
    args,
    cwd,
    env: resolved.env,
    title: multiRoot && task.folder ? `${task.label} (${task.folder.name})` : task.label,
    icon: "tools",
    waitOnExit: waitOnExit(task),
    preamble,
  };

  const reveal = presentation.reveal === "always";
  let terminal = reusableTerminal(task, key);
  if (terminal) {
    taskTerminals.set(terminal, { key, panel: presentation.panel, group: presentation.group });
    if (presentation.clear) terminal.clear();
    if (reveal) revealTerminal(terminal, presentation.focus);
    void terminal.relaunch({ ...launch, env: withTerminalEnv(launch.env) });
  } else {
    pruneTerminals();
    const sibling = presentation.group ? [...taskTerminals].find(([, info]) => info.group === presentation.group)?.[0] : undefined;
    terminal = await createTerminal({ launch, reveal, focus: presentation.focus, splitFrom: sibling });
    taskTerminals.set(terminal, { key, panel: presentation.panel, group: presentation.group });
  }
  return watch(task, key, terminal, matchers);
}

/** The task's matchers with their file prefixes resolved; owners kept apart from the editor's own markers. */
async function resolveMatchers(task: Task, context: VariableContext): Promise<ProblemMatcher[]> {
  const result: ProblemMatcher[] = [];
  for (const matcher of task.problemMatchers) {
    const resolved: ProblemMatcher = { ...matcher, owner: `task.${matcher.owner}` };
    // A task that does not run in the background reads begin and end patterns as plain output.
    if (!task.isBackground) delete resolved.watching;
    if (typeof matcher.filePrefix === "string") {
      let prefix = resolveString(matcher.filePrefix, context);
      if (task.folder && !isAbsolute(prefix)) prefix = resolvePath(task.folder.path, prefix);
      resolved.filePrefix = prefix;
    } else if (matcher.filePrefix) {
      const list = (v: string | string[] | undefined) => (v === undefined ? undefined : (Array.isArray(v) ? v : [v]).map((s) => resolveString(s, context)));
      resolved.filePrefix = { include: list(matcher.filePrefix.include), exclude: list(matcher.filePrefix.exclude) };
    }
    result.push(resolved);
  }
  return result;
}

const sink: MarkerSink = {
  markedPaths: (owner) => markedPaths(owner),
  set: (owner, path, markers) => setMarkers(owner, path, markers),
  isOpen: (path) => !!textFiles.get(path),
  exists: async (path) => !!(await stat(path).catch(() => undefined)),
  async find(name, include) {
    for (const folder of include) {
      const path = resolvePath(folder, name);
      if (await stat(path).catch(() => undefined)) return path;
    }
    return undefined;
  },
};

/** Follows a started task: its output into the matchers, its end, its problems. */
function watch(task: Task, key: string, terminal: TerminalInstance, matchers: ProblemMatcher[]): RunningTask {
  const collector = new ProblemCollector(matchers, sink);
  const background = task.isBackground && collector.isBackground;
  const busy = signal(background);
  let ready!: (ok: boolean) => void;
  let exited!: (code: number | null) => void;
  const entry: RunningTask = {
    key,
    task,
    terminal,
    busy,
    ready: new Promise((resolve) => (ready = resolve)),
    exited: new Promise((resolve) => (exited = resolve)),
  };
  runningTasks.value = [...runningTasks.peek(), entry];

  const presentation = task.presentation;
  const revealProblems = (problems: number) => {
    if (presentation.revealProblems === "always" || (presentation.revealProblems === "onProblem" && problems > 0)) openPanel(PROBLEMS_VIEW_ID, false);
  };
  if (background) {
    collector.onBackgroundBegin = () => (busy.value = true);
    collector.onBackgroundEnd = (problems) => {
      busy.value = false;
      ready(true);
      revealProblems(problems);
    };
    collector.aboutToStart();
  } else if (task.isBackground) {
    channel().appendLine(`The task '${task.label}' runs in the background but has no problem matcher with begin and end patterns; tasks that depend on it start at once.`);
    ready(true);
  }

  const lines = new LineSplitter();
  const stopData = terminal.onData((text) => {
    for (const line of lines.push(text)) collector.processLine(stripAnsi(line));
  });
  const stopExit = terminal.onExit((code) => {
    stopData();
    stopExit();
    for (const line of lines.flush()) collector.processLine(stripAnsi(line));
    void collector.done().then(() => {
      runningTasks.value = runningTasks.peek().filter((r) => r !== entry);
      busy.value = false;
      exitCodes.set(key, code);
      exited(code);
      ready(code === 0);
      revealProblems(collector.problems);
      // A failure with nothing in Problems: show what it printed.
      if (code !== 0 && code !== null && collector.problems === 0 && presentation.reveal !== "never" && !terminal.isDisposed) revealTerminal(terminal, false);
    });
  });
  return entry;
}

/** How a task run for a debug session went; as VS Code's task summary. */
export interface TaskSummary {
  /** Undefined when it did not run to an end. */
  exitCode?: number | null;
  cancelled?: boolean;
}

/**
 * Runs the preLaunchTask or postDebugTask `reference` of a configuration in
 * `folder` and waits for it: until it exits, or for a background task until
 * its first cycle ends. Null when the task already runs and is idle. Throws
 * when there is no such task.
 */
export async function runTaskForDebug(reference: TaskReference, folder: string | undefined): Promise<TaskSummary | null> {
  const set = await loadTasks();
  const candidates = set.tasks.filter((t) => refersTo(reference, t));
  const task = candidates.find((t) => t.folder?.path === folder && !t.inWorkspaceFile) ?? candidates.find((t) => t.inWorkspaceFile) ?? candidates[0];
  if (!task) {
    throw new Error(typeof reference === "string" ? `Could not find the task '${reference}'.` : "Could not find the specified task.");
  }
  const key = taskKey(task);
  const running = runningTasks.peek().find((r) => r.key === key);
  if (running) {
    if (!running.busy.peek()) return null;
    return (await running.ready) ? { exitCode: 0 } : { exitCode: exitCodes.get(key) };
  }
  exitCodes.delete(key);
  lastCancelled = false;
  // Debugging has asked already. If trust went meanwhile, the session ends quietly.
  const ok = await runTask(task, { set });
  if (lastCancelled) return { exitCode: undefined, cancelled: true };
  if (exitCodes.has(key)) return { exitCode: exitCodes.get(key) };
  // A background task whose first cycle ended, or one that only groups others.
  if (ok) return { exitCode: 0 };
  // It did not start: a dependency failed, or it could not run (already said).
  return { exitCode: undefined, cancelled: true };
}

export function terminate(running: RunningTask): void {
  running.terminal.terminate();
}

export async function restart(running: RunningTask): Promise<void> {
  running.terminal.terminate();
  await running.exited;
  const set = await loadTasks();
  const task = set.tasks.find((t) => taskKey(t) === running.key) ?? running.task;
  await runTask(task, { set });
}

// ---- Commands ----

function taskItem(task: Task): QuickPickItem & { task: Task } {
  const multiRoot = workbenchState() === "workspace";
  const description = multiRoot ? (task.inWorkspaceFile ? "workspace" : task.folder?.name) : undefined;
  return { label: task.label, description, detail: task.detail, icon: "tools", task };
}

type Choice = (QuickPickItem & { task: Task }) | (QuickPickItem & { configure: () => unknown });

/** Run Task's list: recently used, then the rest. */
async function pickTask(set: TaskSet, placeholder: string, tasks = set.tasks.filter((t) => !t.hide), empty?: Choice): Promise<Task | undefined> {
  if (tasks.length === 0 && empty) {
    const picked = await quickInput.pick<Choice>([empty], { placeholder });
    if (picked && "configure" in picked) await picked.configure();
    return undefined;
  }
  const recentKeys = workspaceMemento.get<string[]>(RECENT_KEY) ?? [];
  const recent = recentKeys.map((k) => tasks.find((t) => taskKey(t) === k)).filter((t): t is Task => !!t);
  const rest = tasks.filter((t) => !recent.includes(t)).sort((a, b) => a.label.localeCompare(b.label));
  const items: Choice[] = [
    ...recent.map((t, i) => ({ ...taskItem(t), separator: i === 0 ? "recently used" : undefined })),
    ...rest.map((t, i) => ({ ...taskItem(t), separator: i === 0 ? "configured" : undefined })),
  ];
  const picked = await quickInput.pick<Choice>(items, { placeholder, matchOnDescription: true, keepOrder: true });
  if (!picked) return undefined;
  if ("configure" in picked) {
    await picked.configure();
    return undefined;
  }
  return picked.task;
}

/** workbench.action.tasks.runTask: a task by label (from a keybinding's args), or the picker. */
export async function runTaskCommand(arg?: unknown): Promise<void> {
  const set = await loadForUser();
  const wanted = typeof arg === "string" ? arg : arg && typeof arg === "object" && "task" in arg ? String((arg as { task: unknown }).task) : undefined;
  if (wanted !== undefined) {
    const task = set.tasks.find((t) => t.label === wanted);
    if (task) await runTask(task, { set });
    else notifications.warn(`Task to execute is undefined`, { source: "Tasks" });
    return;
  }
  const task = await pickTask(set, "Select the task to run", undefined, {
    label: "No task to run found. Configure Tasks...",
    configure: () => configureTasks(),
  });
  if (task) await runTask(task, { set });
}

/** Run Build Task / Run Test Task: the default, else a choice among the group. */
export async function runGroup(kind: "build" | "test"): Promise<void> {
  const set = await loadForUser();
  const file = activeFile();
  const relative = file ? workspaceRelative(file) : undefined;
  const found = defaultTask(set.tasks, kind, (glob) => !!file && (matchGlob(glob, file) || (!!relative && matchGlob(glob, relative)) || matchGlob(glob, basename(file))));
  if (found) {
    await runTask(found, { set });
    return;
  }
  const name = kind === "build" ? "Build" : "Test";
  const inGroup = set.tasks.filter((t) => t.group?.kind === kind && !t.hide);
  const task = await pickTask(set, `Select the ${kind} task to run`, inGroup, {
    label: `No ${kind} task to run found. Configure ${name} Task...`,
    configure: () => configureDefault(kind),
  });
  if (task) await runTask(task, { set });
}

async function pickRunning(placeholder: string, all?: string): Promise<RunningTask | "all" | undefined> {
  const running = runningTasks.peek();
  if (running.length === 0) {
    notifications.info("No task is currently running.", { source: "Tasks" });
    return undefined;
  }
  if (running.length === 1 && !all) return running[0];
  const items: (QuickPickItem & { running?: RunningTask })[] = [
    ...(all ? [{ label: all }] : []),
    ...running.map((r) => ({ ...taskItem(r.task), running: r })),
  ];
  const picked = await quickInput.pick(items, { placeholder });
  if (!picked) return undefined;
  return picked.running ?? "all";
}

export async function terminateCommand(arg?: unknown): Promise<void> {
  if (arg === "terminateAll") {
    for (const r of runningTasks.peek()) terminate(r);
    return;
  }
  const running = runningTasks.peek();
  if (running.length === 1) {
    terminate(running[0]!);
    return;
  }
  const picked = await pickRunning("Select a task to terminate", "All Running Tasks");
  if (picked === "all") for (const r of runningTasks.peek()) terminate(r);
  else if (picked) terminate(picked);
}

export async function restartCommand(): Promise<void> {
  const picked = await pickRunning("Select the task to restart");
  if (picked && picked !== "all") await restart(picked);
}

export async function showRunningTasks(): Promise<void> {
  const picked = await pickRunning("Select the task to show its output");
  if (picked && picked !== "all") revealTerminal(picked.terminal, true);
}

export async function rerunLastTask(): Promise<void> {
  if (!lastRun) {
    notifications.info("There is no task to rerun.", { source: "Tasks" });
    return;
  }
  const set = await loadForUser();
  const task = set.tasks.find((t) => taskKey(t) === lastRun!.key);
  if (task) await runTask(task, { set, asked: lastRun.asked });
}

// ---- Configuring ----

const TEMPLATE = `{
	// See https://go.microsoft.com/fwlink/?LinkId=733558
	// for the documentation about the tasks.json format
	"version": "2.0.0",
	"tasks": [
		{
			"label": "echo",
			"type": "shell",
			"command": "echo Hello"
		}
	]
}
`;

/** The folder whose tasks.json to open or create; asked for when there are several. */
async function tasksFolder(): Promise<string | undefined> {
  const folders = workspaceFolders.peek();
  if (folders.length <= 1) return folders[0]?.path;
  return (await pickWorkspaceFolder("Select a workspace folder"))?.path;
}

/** Configure Task: opens the folder's tasks.json, offering to create one from the template. */
export async function configureTasks(): Promise<void> {
  const folder = await tasksFolder();
  if (!folder) {
    if (workspaceFolders.peek().length === 0) notifications.info("Tasks are only available on a workspace folder.", { source: "Tasks" });
    return;
  }
  const path = join(folder, ".vscode", "tasks.json");
  if ((await readTextFile(path).catch(() => undefined)) === undefined) {
    const picked = await quickInput.pick([{ label: "Create tasks.json file from template" }], { placeholder: "Select a task to configure" });
    if (!picked) return;
    const template = await quickInput.pick([{ label: "Others", detail: "Example to run an arbitrary external command" }], { placeholder: "Select a Task Template" });
    if (!template) return;
    await writeFileThroughEditor(path, TEMPLATE);
  }
  await editors.openFile(path, { preview: false });
}

/** Indentation for new text in a JSON file: what it already uses, else tabs as VS Code writes. */
function formattingOf(text: string) {
  const spaces = /^( +)["{[]/m.exec(text)?.[1];
  return spaces ? { insertSpaces: true, tabSize: spaces.length, eol: "\n" } : { insertSpaces: false, tabSize: 4, eol: "\n" };
}

/** Configure Default Build (or Test) Task: marks the chosen task as the group's default in its file. */
export async function configureDefault(kind: "build" | "test"): Promise<void> {
  const set = await loadForUser();
  const candidates = set.tasks.filter((t) => !t.hide && !t.unsupported);
  if (candidates.length === 0) {
    await configureTasks();
    return;
  }
  const task = await pickTask(set, `Select the task to be used as the default ${kind} task`, candidates);
  if (!task) return;
  const file = taskFileOf(task);
  if (!file) return;
  let text = (await readTextFile(file.path).catch(() => undefined)) ?? "";
  const formattingOptions = formattingOf(text);
  // The file's other default of this kind is no longer one.
  for (const other of set.tasks) {
    if (other === task || taskFileOf(other)?.path !== file.path || other.group?.kind !== kind || other.group.isDefault !== true) continue;
    text = applyEdits(text, modify(text, [...file.base, other.index, "group"], kind, { formattingOptions }));
  }
  text = applyEdits(text, modify(text, [...file.base, task.index, "group"], { kind, isDefault: true }, { formattingOptions }));
  try {
    await writeFileThroughEditor(file.path, text);
  } catch (error) {
    notifications.error(`Cannot write ${file.path}: ${errorMessage(error)}`);
    return;
  }
  await editors.openFile(file.path, { preview: false });
}

// ---- Automatic tasks ----

const AUTOMATIC_KEY = "tasks.allowAutomatic";

/** Runs the tasks marked `runOn: folderOpen`, once the person has allowed it for this workspace. */
export async function runAutomaticTasks(): Promise<void> {
  if (!workspaceTrusted.peek()) return;
  if (settingValue<string>("task.allowAutomaticTasks", "on") === "off") return;
  const set = await loadTasks();
  const automatic = set.tasks.filter((t) => t.runOn === "folderOpen" && !t.unsupported);
  if (automatic.length === 0) return;
  const allowed = workspaceMemento.get<boolean>(AUTOMATIC_KEY);
  const run = () => {
    for (const task of automatic) void runTask(task, { set });
  };
  if (allowed === true) run();
  if (allowed !== undefined) return;
  const names = automatic.map((t) => `'${t.label}'`).join(", ");
  notifications.notify("info", `This workspace has tasks (${names}) defined that run automatically when you open this workspace. Do you allow automatic tasks to run when you open this workspace?`, {
    source: "Tasks",
    sticky: true,
    actions: [
      {
        label: "Allow and Run",
        run: () => {
          workspaceMemento.set(AUTOMATIC_KEY, true);
          run();
        },
      },
      { label: "Disallow", run: () => workspaceMemento.set(AUTOMATIC_KEY, false) },
    ],
  });
}
