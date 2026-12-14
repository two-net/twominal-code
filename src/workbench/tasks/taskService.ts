// Running tasks (SRS WB-12): reads the tasks of every folder's
// .vscode/tasks.json and of the workspace file, runs them in terminals as
// VS Code does (the shell's command line, reused terminals, the "Executing
// task" and "Terminal will be reused" notices), runs their dependencies
// first, and feeds their output to problem matchers, whose markers show in
// Problems. Extensions have tasks that are in no file, and say what those of
// their types in the files run (SRS EXT-6); they are asked when one is wanted.

import { computed, signal, type Signal } from "@preact/signals";
import { applyEdits, modify, parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import { matchGlob } from "../../base/glob";
import { t } from "../../base/l10n";
import { os } from "../../base/os";
import { basename, dirname, isAbsolutePath, join, resolvePath } from "../../base/paths";
import { runsLine } from "../../base/shells";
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
import { product } from "../product";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { runForOthers } from "../commands";
import { workspaceMemento } from "../session/session";
import type { PseudoProgram, TerminalInstance, TerminalLaunch } from "../terminal/terminalInstance";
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
  shellCommandLine,
  type CommandString,
  type InputConfig,
  type Os,
  type Task,
  type TaskFolder,
  type TaskGroup,
  type TaskReference,
} from "./taskConfig";
import { taskFinished } from "./taskNotice";
import { resolveString, resolveVariables, VariableCancelled, VariableError, type VariableContext } from "./variables";

export interface TaskSet {
  tasks: Task[];
  /** Inputs by the file that defines them. */
  inputs: Map<string, InputConfig[]>;
  issues: string[];
}

/** Tasks that come from somewhere else than the files. */
export interface TaskProviders {
  /** The types there are. Nothing is started for that. */
  types(): string[];
  provide(type: string): Promise<Task[]>;
  /** What a task from a file runs. */
  resolve(task: Task): Promise<Task | undefined>;
}
let providers: TaskProviders | undefined;
export function setTaskProviders(all: TaskProviders): void {
  providers = all;
}

export interface RunningTask {
  /** Another one for each run. */
  id: string;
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
export const taskKey = (task: Task) => (task.provided ? `provided:${sourceKey(task)}::${task.label}::${JSON.stringify(task.identity ?? {})}` : `${sourceKey(task)}::${task.label}`);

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
    if (errors.length) set.issues.push(t("{0}: the file has syntax errors ({1} at offset {2}).", path, printParseErrorCode(errors[0]!.error), errors[0]!.offset));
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

/** The tasks of extensions, of one type or of all. One that fails has none; the log says so. */
export async function providedTasks(type?: string): Promise<Task[]> {
  if (!providers) return [];
  const types = providers.types().filter((one) => type === undefined || one === type);
  const found = await Promise.all(
    types.map((one) =>
      providers!.provide(one).catch((error: unknown) => {
        channel().appendLine(`Error: The tasks of type "${one}" could not be listed: ${errorMessage(error)}`);
        return [];
      }),
    ),
  );
  return found.flat();
}

/** A task that only an extension knows, by what names it. */
async function findProvided(reference: TaskReference, folder: string | undefined): Promise<Task | undefined> {
  const types = providers?.types() ?? [];
  // "npm: build" says where to look first.
  const named = typeof reference === "string" ? types.find((type) => reference.startsWith(`${type}: `)) : reference.type;
  const look = async (type?: string) => {
    const found = (await providedTasks(type)).filter((task) => refersTo(reference, task));
    return found.find((task) => task.folder?.path === folder) ?? found[0];
  };
  return (named !== undefined ? await look(named) : undefined) ?? (typeof reference === "string" ? look() : undefined);
}

/** A task from a file with what its extension says that it runs. What the file says counts more. */
async function withProvided(task: Task): Promise<Task> {
  if (!task.needsProvider) return task;
  let found: Task | undefined;
  try {
    found = await providers?.resolve(task);
  } catch (error) {
    throw new TaskFailed(`${task.label}: ${errorMessage(error)}`);
  }
  if (!found) throw new TaskFailed(t('There is no task provider registered for tasks of type "{0}".', task.type));
  const { runtime, command, args, options, open, handle } = found;
  return {
    ...task,
    runtime,
    command,
    args,
    open,
    provided: undefined,
    needsProvider: false,
    options: { cwd: options.cwd ?? task.options.cwd, env: { ...options.env, ...task.options.env }, shell: { ...options.shell, ...task.options.shell } },
    problemMatchers: task.problemMatchers.length ? task.problemMatchers : found.problemMatchers,
    group: task.group ?? found.group,
    isBackground: task.isBackground || found.isBackground,
    detail: task.detail ?? found.detail,
    handle,
  };
}

/** Loads the tasks, saying so when the files have problems. */
async function loadForUser(): Promise<TaskSet> {
  const set = await loadTasks();
  if (set.issues.length) {
    report(set.issues, t("Tasks"));
    notifications.warn(t("There are task errors. See the output for details."), {
      source: t("Tasks"),
      actions: [{ label: t("Show Output"), run: () => showTaskLog() }],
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
    userHome: product.paths.homeDir ?? environment.HOME,
    pathSeparator: os() === "windows" ? "\\" : "/",
    defaultBuildTask: build?.label,
    config: (key, folder) => configuration.get(key, folder ? { resource: folder } : undefined),
    input: (id) => askInput(id, inputs),
    command: async (id, value) => runForOthers(id, value),
  };
}

async function askInput(id: string, inputs: readonly InputConfig[]): Promise<string | undefined> {
  const input = inputs.find((i) => i.id === id);
  if (!input) throw new VariableError(t("Undefined input variable '{0}' encountered. Remove or define '{0}' to continue.", id));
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
      if (!input.command) throw new VariableError(t("Input '{0}' has no command.", id));
      try {
        const value = await runForOthers(input.command, input.args);
        return value === undefined ? undefined : String(value);
      } catch (error) {
        throw new VariableError(t("Input '{0}' could not run the command {1}: {2}", id, input.command, errorMessage(error)));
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
  if (p.panel === "new") return () => t("Press any key to close the terminal.");
  if (p.showReuseMessage) return () => t("Terminal will be reused by tasks, press any key to close it.");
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
let lastRun: { key: string; asked: Map<string, string>; /** If it is in no file. */ task?: Task } | undefined;
let nextRun = 0;

/** One that was run before. Those of extensions are known by more than their key, as listing them takes time. */
type Recent = string | { key: string; label: string; type: string };
const keyOfRecent = (recent: Recent) => (typeof recent === "string" ? recent : recent.key);
const recentTasks = () => workspaceMemento.get<Recent[]>(RECENT_KEY) ?? [];

function remember(task: Task): void {
  const limit = settingValue<number>("task.quickOpen.history", 30);
  const key = taskKey(task);
  const recent = recentTasks().filter((one) => keyOfRecent(one) !== key);
  workspaceMemento.set(RECENT_KEY, limit > 0 ? [task.provided ? { key, label: task.label, type: task.type } : key, ...recent].slice(0, limit) : undefined);
}

async function findDependency(reference: TaskReference, from: Task, set: TaskSet): Promise<Task> {
  const candidates = set.tasks.filter((t) => refersTo(reference, t));
  // The task's own file first, then its folder's, then any.
  const found = candidates.find((t) => sourceKey(t) === sourceKey(from)) ?? candidates.find((t) => t.folder?.path === from.folder?.path) ?? candidates[0] ?? (await findProvided(reference, from.folder?.path));
  if (found) return found;
  const name = typeof reference === "string" ? reference : JSON.stringify(reference);
  throw new TaskFailed(t("Couldn't resolve dependent task '{0}' in workspace folder '{1}'.", name, from.folder?.name ?? ""));
}

/** One run of a task, with those it depends on. */
interface Run {
  /** What the task itself is known by while it runs. */
  id: string;
  set: TaskSet;
  asked: Map<string, string>;
}

/** Runs a task the person chose: saves first (`task.saveBeforeRun`), then runs it and what it depends on. */
export async function runTask(task: Task, options: { set?: TaskSet; asked?: Map<string, string>; id?: string } = {}): Promise<boolean> {
  if (!(await requestTrust(`The task '${task.label}' runs a program that this workspace names.`))) return false;
  const set = options.set ?? (await loadTasks());
  const save = settingValue<string>("task.saveBeforeRun", "always");
  if (unsaved.peek().length) {
    if (save === "always") await saveAll();
    else if (save === "prompt") {
      const answer = await quickInput.pick([{ label: t("Save All") }, { label: t("Don't Save") }], { placeholder: t("Save changes before running the task?") });
      if (!answer) return false;
      if (answer.label === t("Save All")) await saveAll();
    }
  }
  remember(task);
  const asked = options.asked ?? new Map<string, string>();
  lastRun = { key: taskKey(task), asked: task.reevaluateOnRerun ? new Map() : asked, task: task.provided && task };
  env ??= loginEnv().catch(() => ({}));
  loginEnvironment = await env;
  try {
    return await execute(task, { id: options.id ?? `w${++nextRun}`, set, asked }, []);
  } catch (error) {
    if (error instanceof VariableCancelled) {
      lastCancelled = true;
      return false;
    }
    if (error instanceof VariableError || error instanceof TaskFailed) {
      notifications.error(error.message, { source: t("Tasks") });
      channel().appendLine(error.message);
      return false;
    }
    throw error;
  }
}

async function execute(task: Task, run: Run, chain: readonly string[]): Promise<boolean> {
  const key = taskKey(task);
  if (chain.includes(key)) throw new TaskFailed(t("The task '{0}' depends on itself: {1}.", task.label, [...chain, key].map((k) => k.split("::").pop()).join(" → ")));
  const running = runningTasks.peek().find((r) => r.key === key);
  if (running) {
    // A dependency that already runs: wait for it, as VS Code does.
    if (chain.length) return running.ready;
    notifications.info(t("The task '{0}' is already active.", task.label), {
      source: t("Tasks"),
      actions: [
        { label: t("Terminate Task"), run: () => terminate(running) },
        { label: t("Restart Task"), run: () => restart(running) },
      ],
    });
    return false;
  }
  if (task.unsupported) throw new TaskFailed(`${task.label}: ${task.unsupported}`);
  const dependencies: Task[] = [];
  for (const reference of task.dependsOn) dependencies.push(await findDependency(reference, task, run.set));
  const next = [...chain, key];
  const others = { ...run, id: "" };
  if (task.dependsOrder === "sequence") {
    for (const dependency of dependencies) if (!(await execute(dependency, others, next))) return false;
  } else if (!(await Promise.all(dependencies.map((d) => execute(d, others, next)))).every(Boolean)) {
    return false;
  }
  // A task that only groups others.
  if (task.command === undefined && !task.identity && !task.open) return true;
  const started = await start(await withProvided(task), key, run);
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
    const projectDir = dirname(tsconfig);
    const exists = async (p: string) => !!(await stat(p).catch(() => undefined));
    // npm puts a script for Unix shells next to the one for Windows.
    const name = os() === "windows" ? "tsc.cmd" : "tsc";
    const local = [join(projectDir, "node_modules", ".bin", name), join(folder, "node_modules", ".bin", name)];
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
  return { command: task.command ?? "", args: task.args, cwd };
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

/** Resolves a task's variables and starts it in a terminal. */
async function start(task: Task, key: string, { id, set, asked }: Run): Promise<RunningTask> {
  const context = variableContext(task, set, loginEnvironment);
  const planned = await plan(task);
  let cwd = await resolveVariables(planned.cwd, context, asked);
  if (task.folder && !isAbsolutePath(cwd)) cwd = resolvePath(task.folder.path, cwd);
  const cwdStat = await stat(cwd).catch(() => undefined);
  if (cwdStat?.kind !== "directory") throw new TaskFailed(t('The terminal shell CWD "{0}" does not exist', cwd));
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
  let pseudo: PseudoProgram | undefined;
  if (task.runtime === "custom") {
    if (!task.open) throw new TaskFailed(t("The task '{0}' does not say what it runs.", task.label));
    const identity = await resolveVariables(task.identity ?? { type: task.type }, withCwd, asked);
    try {
      pseudo = await task.open(identity);
    } catch (error) {
      throw new TaskFailed(t("The task '{0}' could not be started: {1}", task.label, errorMessage(error)));
    }
    program = "";
    args = [];
    echo = task.label;
  } else if (task.runtime === "shell") {
    const automation = resolved.shell.executable ? undefined : await automationShell();
    program = resolved.shell.executable ?? automation!.shell;
    const configured = resolved.shell.args ?? automation?.args ?? [];
    const commandLine = shellCommandLine(resolved.command, resolved.args, program);
    args = [...runsLine(program, configured), commandLine];
    echo = commandLine;
  } else {
    program = plainString(resolved.command);
    args = resolved.args.map(plainString);
    echo = [program, ...args.map((a) => (/\s/.test(a) ? `'${a}'` : a))].join(" ");
  }
  const multiRoot = workbenchState() === "workspace";
  const presentation = task.presentation;
  const preamble = presentation.echo
    ? formatTerminalMessage(multiRoot && task.folder ? t("Executing task in folder {0}: {1}", task.folder.name, echo) : t("Executing task: {0}", echo), true)
    : undefined;
  const launch: TerminalLaunch = {
    ...(pseudo ? { pseudo } : { shell: program, args }),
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
  return watch(task, id || `w${++nextRun}`, key, terminal, matchers);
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
      if (task.folder && !isAbsolutePath(prefix)) prefix = resolvePath(task.folder.path, prefix);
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
function watch(task: Task, id: string, key: string, terminal: TerminalInstance, matchers: ProblemMatcher[]): RunningTask {
  const collector = new ProblemCollector(matchers, sink);
  const background = task.isBackground && collector.isBackground;
  // Until it is done, or ready for the first time.
  let since: number | undefined = Date.now();
  const finished = (code?: number) => {
    if (since === undefined) return;
    taskFinished(task.label, Date.now() - since, code, () => !terminal.isDisposed && revealTerminal(terminal, true));
    since = undefined;
  };
  const busy = signal(background);
  let ready!: (ok: boolean) => void;
  let exited!: (code: number | null) => void;
  const entry: RunningTask = {
    id,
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
      finished();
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
      // Without a code it was stopped.
      if (code !== null) finished(code);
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
  const task = candidates.find((t) => t.folder?.path === folder && !t.inWorkspaceFile) ?? candidates.find((t) => t.inWorkspaceFile) ?? candidates[0] ?? (await findProvided(reference, folder));
  if (!task) {
    throw new Error(typeof reference === "string" ? t("Could not find the task '{0}'.", reference) : t("Could not find the specified task."));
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

type Choice = (QuickPickItem & { task: Task }) | (QuickPickItem & { /** Gives the task, if there is one in the end. */ choose: () => Promise<Task | undefined | void> | void });

const byLabel = (a: Task, b: Task) => a.label.localeCompare(b.label);
/** Says what begins with the first of the items. */
const under = <T extends QuickPickItem>(separator: string, items: T[]): T[] => items.map((item, i) => (i === 0 ? { ...item, separator } : item));

interface PickTaskOptions {
  /** Those from files; all that are not hidden if none. */
  tasks?: readonly Task[];
  /** The types of extensions are there as well, and the tasks of one once it is chosen. */
  types?: boolean;
  /** Tasks of extensions that are there as well. The list waits for them. */
  provided?: Promise<Task[]>;
  /** What there is to choose without any task. */
  empty?: Choice;
}

/** Run Task's list: recently used, then the rest. */
async function pickTask(set: TaskSet, placeholder: string, { tasks = set.tasks.filter((t) => !t.hide), types, provided, empty }: PickTaskOptions = {}): Promise<Task | undefined> {
  const known = types ? (providers?.types() ?? []) : [];
  const listed = async (): Promise<Choice[]> => {
    const others = (await provided) ?? [];
    const recent = recentTasks().flatMap((one): Choice[] => {
      const key = keyOfRecent(one);
      const task = [...tasks, ...others].find((t) => taskKey(t) === key);
      if (task) return [taskItem(task)];
      if (typeof one === "string" || !known.includes(one.type)) return [];
      return [{ label: one.label, icon: "tools", choose: async () => (await providedTasks(one.type)).find((t) => taskKey(t) === key) }];
    });
    const isRecent = (task: Task) => recent.some((item) => "task" in item && item.task === task);
    const items: Choice[] = [
      ...under(t("recently used"), recent),
      ...under(t("configured"), [...tasks].filter((t) => !isRecent(t)).sort(byLabel).map(taskItem)),
      ...under(t("contributed"), others.filter((t) => !isRecent(t)).sort(byLabel).map(taskItem)),
      ...under(t("contributed"), [...known].sort().map((type): Choice => ({ label: type, icon: "folder", choose: () => pickTask(set, placeholder, { tasks: [], provided: providedTasks(type), empty: { label: t("No {0} tasks found.", type), choose: () => undefined } }) }))),
    ];
    return items.length || !empty ? items : [empty];
  };
  const picked = await quickInput.pick<Choice>(provided ? listed() : await listed(), { placeholder, matchOnDescription: true, keepOrder: true });
  if (!picked) return undefined;
  return "task" in picked ? picked.task : ((await picked.choose()) ?? undefined);
}

/** workbench.action.tasks.runTask: a task by label (from a keybinding's args), or the picker. */
export async function runTaskCommand(arg?: unknown): Promise<void> {
  const set = await loadForUser();
  const wanted = typeof arg === "string" ? arg : arg && typeof arg === "object" && "task" in arg ? String((arg as { task: unknown }).task) : undefined;
  if (wanted !== undefined) {
    const task = set.tasks.find((t) => t.label === wanted) ?? (await findProvided(wanted, undefined));
    if (task) await runTask(task, { set });
    else notifications.warn(t("Task to execute is undefined"), { source: t("Tasks") });
    return;
  }
  const task = await pickTask(set, t("Select the task to run"), { types: true, empty: { label: t("No task to run found. Configure Tasks..."), choose: () => configureTasks() } });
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
  const isIn = (task: Task) => task.group?.kind === kind && !task.hide;
  const task = await pickTask(set, kind === "build" ? t("Select the build task to run") : t("Select the test task to run"), {
    tasks: set.tasks.filter(isIn),
    provided: providedTasks().then((all) => all.filter(isIn)),
    empty: { label: kind === "build" ? t("No build task to run found. Configure Build Task...") : t("No test task to run found. Configure Test Task..."), choose: () => configureDefault(kind) },
  });
  if (task) await runTask(task, { set });
}

async function pickRunning(placeholder: string, all?: string): Promise<RunningTask | "all" | undefined> {
  const running = runningTasks.peek();
  if (running.length === 0) {
    notifications.info(t("No task is currently running."), { source: t("Tasks") });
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
  const picked = await pickRunning(t("Select a task to terminate"), t("All Running Tasks"));
  if (picked === "all") for (const r of runningTasks.peek()) terminate(r);
  else if (picked) terminate(picked);
}

export async function restartCommand(): Promise<void> {
  const picked = await pickRunning(t("Select the task to restart"));
  if (picked && picked !== "all") await restart(picked);
}

export async function showRunningTasks(): Promise<void> {
  const picked = await pickRunning(t("Select the task to show its output"));
  if (picked && picked !== "all") revealTerminal(picked.terminal, true);
}

export async function rerunLastTask(): Promise<void> {
  if (!lastRun) {
    notifications.info(t("There is no task to rerun."), { source: t("Tasks") });
    return;
  }
  const set = await loadForUser();
  const task = set.tasks.find((t) => taskKey(t) === lastRun!.key) ?? lastRun.task;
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
  return (await pickWorkspaceFolder(t("Select a workspace folder")))?.path;
}

/** Configure Task: opens the folder's tasks.json, offering to create one from the template. */
export async function configureTasks(): Promise<void> {
  const folder = await tasksFolder();
  if (!folder) {
    if (workspaceFolders.peek().length === 0) notifications.info(t("Tasks are only available on a workspace folder."), { source: t("Tasks") });
    return;
  }
  const path = join(folder, ".vscode", "tasks.json");
  const exists = (await readTextFile(path).catch(() => undefined)) !== undefined;
  if (providers?.types().length) {
    // What extensions know can be written into the file, to say more about it there.
    const items = providedTasks().then((all): (QuickPickItem & { task?: Task })[] => [
      { label: exists ? t("Open tasks.json file") : t("Create tasks.json file from template") },
      ...under("contributed", all.filter((task) => task.folder?.path === folder).sort(byLabel).map(taskItem)),
    ]);
    const picked = await quickInput.pick(items, { placeholder: t("Select a task to configure"), keepOrder: true });
    if (!picked) return;
    if (picked.task) return void (await writeIntoFile(picked.task, path));
  }
  if (!exists) {
    const picked = providers?.types().length || (await quickInput.pick([{ label: t("Create tasks.json file from template") }], { placeholder: t("Select a task to configure") }));
    if (!picked) return;
    const template = await quickInput.pick([{ label: t("Others"), detail: t("Example to run an arbitrary external command") }], { placeholder: t("Select a Task Template") });
    if (!template) return;
    await writeFileThroughEditor(path, TEMPLATE);
  }
  await editors.openFile(path, { preview: false });
}

/** Indentation for new text in a JSON file: what it already uses, else tabs as VS Code writes. */
export function formattingOf(text: string) {
  const spaces = /^( +)["{[]/m.exec(text)?.[1];
  return spaces ? { insertSpaces: true, tabSize: spaces.length, eol: "\n" } : { insertSpaces: false, tabSize: 4, eol: "\n" };
}

/** Puts a task of an extension into a file, as what names it. */
async function writeIntoFile(task: Task, path: string, group?: TaskGroup): Promise<void> {
  const text = (await readTextFile(path).catch(() => undefined)) ?? '{\n\t"version": "2.0.0",\n\t"tasks": []\n}\n';
  const formattingOptions = formattingOf(text);
  const entry = { ...task.identity, problemMatcher: task.matcherNames ?? [], group: group ?? task.group?.kind, label: task.label, detail: task.detail };
  const { length } = (parse(text, [], { allowTrailingComma: true }) as { tasks?: unknown[] } | undefined)?.tasks ?? [];
  try {
    await writeFileThroughEditor(path, applyEdits(text, modify(text, ["tasks", length], JSON.parse(JSON.stringify(entry)), { formattingOptions, isArrayInsertion: true })));
  } catch (error) {
    notifications.error(t("Cannot write {0}: {1}", path, errorMessage(error)));
    return;
  }
  await editors.openFile(path, { preview: false });
}

/** Configure Default Build (or Test) Task: marks the chosen task as the group's default in its file. */
export async function configureDefault(kind: "build" | "test"): Promise<void> {
  const set = await loadForUser();
  const candidates = set.tasks.filter((t) => !t.hide && !t.unsupported);
  const types = providers?.types() ?? [];
  if (candidates.length === 0 && types.length === 0) {
    await configureTasks();
    return;
  }
  const task = await pickTask(set, t("Select the task to be used as the default {0} task", kind), { tasks: candidates, provided: types.length ? providedTasks() : undefined });
  if (!task) return;
  if (task.provided) {
    if (task.folder) await writeIntoFile(task, join(task.folder.path, ".vscode", "tasks.json"), { kind, isDefault: true });
    return;
  }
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
    notifications.error(t("Cannot write {0}: {1}", file.path, errorMessage(error)));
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
  notifications.notify("info", t("This workspace has tasks ({0}) defined that run automatically when you open this workspace. Do you allow automatic tasks to run when you open this workspace?", names), {
    source: t("Tasks"),
    sticky: true,
    actions: [
      {
        label: t("Allow and Run"),
        run: () => {
          workspaceMemento.set(AUTOMATIC_KEY, true);
          run();
        },
      },
      { label: t("Disallow"), run: () => workspaceMemento.set(AUTOMATIC_KEY, false) },
    ],
  });
}
