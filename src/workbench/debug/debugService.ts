// The debug service (SRS WB-13): reads launch.json, starts sessions as VS
// Code does (save, resolve variables, preLaunchTask, adapter), keeps the
// focused session, thread and frame, sends breakpoint changes to every
// session, and ends sessions with their postDebugTask.

import { batch, computed, effect, signal } from "@preact/signals";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message } from "@tauri-apps/plugin-dialog";
import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import { os } from "../../base/os";
import { join } from "../../base/paths";
import { textFiles } from "../../editor-core/textFiles";
import { writeFileThroughEditor } from "../../editor-core/workspaceEdit";
import { dapSend, dapStart, dapStop, errorMessage, readTextFile, type AdapterLaunch } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { saveFile } from "../editor/editorActions";
import { editors, inputFile, inputPath } from "../editor/editors";
import { MarkerSeverity, PROBLEMS_VIEW_ID, readMarkers } from "../markers/markers";
import { notifications } from "../notifications/notifications";
import { activeOutputChannel, getOutputChannel } from "../output/output";
import { product } from "../product";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { workspaceMemento } from "../session/session";
import type { InputConfig, Os, TaskFolder } from "../tasks/taskConfig";
import { configureTasks, launchVariableContext, runTaskForDebug } from "../tasks/taskService";
import { resolveVariables, VariableCancelled, VariableError } from "../tasks/variables";
import type { TerminalInstance, TerminalLaunch } from "../terminal/terminalInstance";
import { automationShell, createTerminal, setActiveTerminal, TERMINAL_VIEW_ID } from "../terminal/terminalService";
import { requestTrust } from "../trust/trust";
import { openPanel, openViewContainer } from "../views/views";
import { workspaceData, workspaceFile, workspaceFolders } from "../workspace";
import { pickWorkspaceFolder } from "../workspacePicker";
import { debuggerFor, debuggers, unsupportedType, type Debugger } from "./adapters";
import { BreakpointModel, type SavedBreakpoints } from "./breakpoints";
import type { DapTransport } from "./dapClient";
import { DebugSession, type SessionHost, type ThreadModel } from "./debugSession";
import { configProblem, parseLaunchFile, taskName, visibleAndSorted, type Compound, type CompoundEntry, type LaunchConfig, type LaunchEntry } from "./launchConfig";
import type { OutputEventBody, RunInTerminalArguments, StackFrame, StartDebuggingArguments, StoppedEventBody, Variable } from "./protocol";
import { repl } from "./repl";

export const DEBUG_VIEW_ID = "workbench.view.debug";
export const REPL_VIEW_ID = "workbench.panel.repl";
const BREAKPOINTS_KEY = "debug.breakpoints";
const WATCH_KEY = "debug.watchExpressions";
const SELECTED_KEY = "debug.selectedConfiguration";

// ---- State ----

export const breakpoints = new BreakpointModel();
export const sessions = signal<readonly DebugSession[]>([]);
export const focusedSession = signal<DebugSession | undefined>(undefined);
export const focusedThread = signal<ThreadModel | undefined>(undefined);
export const focusedFrame = signal<StackFrame | undefined>(undefined);
/** Bumped on each stop and focus change: variables and watches load again. */
export const inspectionVersion = signal(0);
/** A session has started in this window (for `debug.showInStatusBar` and the console). */
export const hadSession = signal(false);

/** VS Code's debugState: the focused session's, else initializing while one starts, else inactive. */
export const debugState = computed(() => {
  const session = focusedSession.value;
  if (session && !session.ended.value) return session.state.value;
  return sessions.value.some((s) => s.state.value === "initializing") ? "initializing" : "inactive";
});

export interface WatchExpression {
  id: number;
  expression: string;
}

let nextWatch = 1;
export const watchExpressions = signal<readonly WatchExpression[]>([]);

const osName = (): Os => (os() === "macos" ? "osx" : os() === "windows" ? "windows" : "linux");
const adapterChannel = () => getOutputChannel("debugAdapters", "Debug Adapters");

// ---- launch.json ----

export interface LaunchSet {
  configurations: LaunchEntry[];
  compounds: CompoundEntry[];
  /** Inputs by the file that defines them: a folder path, or "workspace". */
  inputs: Map<string, InputConfig[]>;
  issues: string[];
}

/** Every configuration and compound of the window, read afresh. */
export async function loadLaunch(): Promise<LaunchSet> {
  const set: LaunchSet = { configurations: [], compounds: [], inputs: new Map(), issues: [] };
  const os = osName();
  for (const folder of workspaceFolders.peek()) {
    const path = join(folder.path, ".vscode", "launch.json");
    const text = await readTextFile(path).catch(() => undefined);
    if (text === undefined) continue;
    const errors: ParseError[] = [];
    const json = parse(text, errors, { allowTrailingComma: true });
    if (errors.length) set.issues.push(`${path}: the file has syntax errors (${printParseErrorCode(errors[0]!.error)} at offset ${errors[0]!.offset}).`);
    const file = parseLaunchFile(json, os, { folder: { path: folder.path, name: folder.name }, inWorkspaceFile: false });
    set.configurations.push(...file.configurations);
    set.compounds.push(...file.compounds);
    set.inputs.set(folder.path, file.inputs);
    set.issues.push(...file.issues.map((i) => `${path}: ${i}`));
  }
  const section = workspaceFile() ? workspaceData.peek().launch : undefined;
  if (section !== undefined) {
    const first = workspaceFolders.peek()[0];
    const file = parseLaunchFile(section, os, { folder: first && { path: first.path, name: first.name }, inWorkspaceFile: true });
    set.configurations.push(...file.configurations);
    set.compounds.push(...file.compounds);
    set.inputs.set("workspace", file.inputs);
    set.issues.push(...file.issues.map((i) => `${workspaceFile()}: ${i}`));
  }
  return set;
}

/** What the configuration picker offers: configurations and compounds, as presentation orders them. */
export interface LaunchChoice {
  name: string;
  /** The folder's name in a multi-root window, or "workspace". */
  where?: string;
  /** A folder path, or "workspace". */
  source: string;
  compound: boolean;
  /** A configuration's debug type. */
  type?: string;
}

export const launchChoices = signal<readonly LaunchChoice[]>([]);
export const selectedChoice = signal<{ name: string; source: string } | undefined>(undefined);

const sourceOf = (entry: { folder?: TaskFolder; inWorkspaceFile: boolean }) => (entry.inWorkspaceFile ? "workspace" : (entry.folder?.path ?? ""));

export async function refreshLaunchChoices(): Promise<LaunchSet> {
  const set = await loadLaunch();
  const multi = workspaceFolders.peek().length > 1 || !!workspaceFile();
  const where = (e: { folder?: TaskFolder; inWorkspaceFile: boolean }) => (e.inWorkspaceFile ? "workspace" : multi ? e.folder?.name : undefined);
  const items = visibleAndSorted([
    ...set.configurations.map((e) => ({ name: e.config.name, where: where(e), source: sourceOf(e), compound: false, type: e.config.type, presentation: e.config.presentation })),
    ...set.compounds.map((e) => ({ name: e.compound.name, where: where(e), source: sourceOf(e), compound: true, presentation: e.compound.presentation })),
  ]);
  launchChoices.value = items.map(({ presentation: _p, ...rest }) => (void _p, rest));
  const selected = selectedChoice.peek();
  if (!selected || !items.some((c) => c.name === selected.name && c.source === selected.source)) {
    const first = items[0];
    selectedChoice.value = first ? { name: first.name, source: first.source } : undefined;
  }
  return set;
}

export function selectChoice(choice: LaunchChoice | undefined): void {
  selectedChoice.value = choice ? { name: choice.name, source: choice.source } : undefined;
  workspaceMemento.set(SELECTED_KEY, selectedChoice.peek());
}

// ---- Starting ----

type Target = { kind: "config"; entry: LaunchEntry; inputs: readonly InputConfig[] } | { kind: "compound"; entry: CompoundEntry; set: LaunchSet };

function findTarget(set: LaunchSet, name: string, source?: string): Target | undefined {
  const matches = (e: { folder?: TaskFolder; inWorkspaceFile: boolean }) => source === undefined || sourceOf(e) === source;
  const config = set.configurations.find((e) => e.config.name === name && matches(e));
  if (config) return { kind: "config", entry: config, inputs: set.inputs.get(sourceOf(config)) ?? [] };
  const compound = set.compounds.find((e) => e.compound.name === name && matches(e));
  if (compound) return { kind: "compound", entry: compound, set };
  return undefined;
}

/** debug.saveBeforeStart: what to save first. */
async function saveBeforeStart(): Promise<void> {
  const mode = settingValue<string>("debug.saveBeforeStart", "allEditorsInActiveGroup");
  if (mode === "none") return;
  const group = editors.activeGroup.peek();
  for (const entry of group.editors.peek()) {
    const file = inputFile(entry.input);
    if (!file || !file.dirty.peek()) continue;
    if (mode === "nonUntitledEditorsInActiveGroup" && file.isUntitled) continue;
    await saveFile(file);
  }
}

/**
 * F5: starts the selected configuration; with none, offers to debug the
 * active file with a debugger that can, or to create launch.json.
 */
export async function startDebugging(options: { noDebug?: boolean; name?: string; source?: string } = {}): Promise<boolean> {
  if (!(await requestTrust("Debugging runs programs of this workspace."))) return false;
  const set = await refreshLaunchChoices();
  reportIssues(set.issues);
  const wanted = options.name !== undefined ? { name: options.name, source: options.source } : selectedChoice.peek();
  if (wanted) {
    const target = findTarget(set, wanted.name, wanted.source);
    if (!target) {
      notifications.error(`Could not find launch configuration '${wanted.name}' in the workspace.`, { source: "Debug" });
      return false;
    }
    return start(target, !!options.noDebug);
  }
  return startWithoutConfiguration(!!options.noDebug);
}

/** No launch.json: VS Code's "Select debugger", for the active file. */
async function startWithoutConfiguration(noDebug: boolean): Promise<boolean> {
  const available = debuggers.peek();
  if (!available.length) {
    notifications.info("No debugger was found on this machine. Twominal Code can debug with lldb-dap (C, C++, Rust, Swift), debugpy (Python) and Delve (Go), or with an adapter in the \"twominal.debug.adapters\" setting.", {
      source: "Debug",
    });
    return false;
  }
  const language = editors.activeCodeEditor()?.getModel()?.getLanguageId();
  const suggested = available.filter((d) => language && d.languages.includes(language));
  const items = [...suggested, ...available.filter((d) => !suggested.includes(d))].map((d) => ({ label: d.label, debugger: d, description: suggested.includes(d) ? "suggested" : undefined }));
  const picked = items.length === 1 && suggested.length === 1 ? items[0] : await quickInput.pick(items, { placeholder: "Select debugger", keepOrder: true });
  if (!picked) return false;
  const initial = picked.debugger.initialConfiguration?.();
  if (!initial) {
    await createLaunchJson(picked.debugger);
    return false;
  }
  const folder = activeFolder();
  return start({ kind: "config", entry: { config: initial, folder, inWorkspaceFile: false }, inputs: [] }, noDebug);
}

function activeFolder(): TaskFolder | undefined {
  const input = editors.activeInput;
  const path = input ? inputPath(input) : undefined;
  const folders = workspaceFolders.peek();
  const folder = (path && folders.find((f) => path.startsWith(f.path + "/"))) || folders[0];
  return folder && { path: folder.path, name: folder.name };
}

async function start(target: Target, noDebug: boolean, parent?: DebugSession): Promise<boolean> {
  await saveBeforeStart();
  if (target.kind === "compound") return startCompound(target.entry, target.set, noDebug);
  const { entry, inputs } = target;
  const problem = configProblem(entry.config);
  if (problem) {
    notifications.error(problem, { source: "Debug", actions: [{ label: "Open 'launch.json'", run: () => void openLaunchJson(entry.folder?.path) }] });
    return false;
  }
  const asked = new Map<string, string>();
  let config: LaunchConfig;
  try {
    const context = await launchVariableContext(entry.folder, inputs);
    config = await resolveVariables(structuredClone(entry.config), context, asked);
  } catch (error) {
    if (error instanceof VariableCancelled) return false;
    if (error instanceof VariableError) {
      notifications.error(error.message, { source: "Debug" });
      return false;
    }
    throw error;
  }
  if (noDebug) config.noDebug = true;
  const preLaunch = taskName(config.preLaunchTask);
  if (preLaunch && !(await runPreLaunchTask(config.preLaunchTask!, entry.folder?.path))) return false;
  return launchSession(config, entry, parent);
}

/** A compound: its preLaunchTask, then each configuration. */
async function startCompound(entry: CompoundEntry, set: LaunchSet, noDebug: boolean): Promise<boolean> {
  const compound: Compound = entry.compound;
  if (!compound.configurations.length) {
    notifications.error(`Compound must have "configurations" attribute set in order to start multiple configurations.`, { source: "Debug" });
    return false;
  }
  if (compound.preLaunchTask && !(await runPreLaunchTask(compound.preLaunchTask, entry.folder?.path))) return false;
  const root = { stopAll: !!compound.stopAll, sessions: new Set<DebugSession>() };
  const results = await Promise.all(
    compound.configurations.map(async (reference) => {
      const name = typeof reference === "string" ? reference : reference.name;
      const folderName = typeof reference === "string" ? undefined : reference.folder;
      let found = set.configurations.find((c) => c.config.name === name && (folderName ? c.folder?.name === folderName : sourceOf(c) === sourceOf(entry)));
      found ??= folderName ? undefined : set.configurations.filter((c) => c.config.name === name).length === 1 ? set.configurations.find((c) => c.config.name === name) : undefined;
      if (!found) {
        const message = folderName ? `Can not find folder with name '${folderName}' for configuration '${name}' in compound '${compound.name}'.` : `There are multiple launch configurations '${name}' in the workspace. Use folder name to qualify the configuration.`;
        notifications.error(set.configurations.some((c) => c.config.name === name) ? message : `Could not find launch configuration '${name}' in the workspace.`, { source: "Debug" });
        return false;
      }
      compoundRoots.set(found.config.name + "\u0000" + sourceOf(found), root);
      return start({ kind: "config", entry: found, inputs: set.inputs.get(sourceOf(found)) ?? [] }, noDebug);
    }),
  );
  return results.some(Boolean);
}

/** Sessions started together by a compound with stopAll. */
const compoundRoots = new Map<string, { stopAll: boolean; sessions: Set<DebugSession> }>();

/** Runs a preLaunchTask, and asks what to do when it failed (`debug.onTaskErrors`). */
async function runPreLaunchTask(reference: NonNullable<LaunchConfig["preLaunchTask"]>, folder: string | undefined): Promise<boolean> {
  const label = taskName(reference) ?? "";
  const taskRef = typeof reference === "string" ? reference : reference.type ? { ...reference, type: reference.type } : reference.task;
  let summary;
  try {
    summary = await runTaskForDebug(taskRef as string, folder);
  } catch (error) {
    const answer = await message(errorMessage(error), {
      title: product.name,
      kind: "error",
      buttons: { yes: "Debug Anyway", no: "Configure Task", cancel: "Cancel" },
    });
    if (answer === "Debug Anyway" || answer === "Yes") return true;
    if (answer === "Configure Task" || answer === "No") await configureTasks();
    return false;
  }
  if (summary && (summary.exitCode === undefined || summary.cancelled)) return false;
  const errors = readMarkers().filter((m) => m.severity === MarkerSeverity.Error).length;
  const onTaskErrors = settingValue<string>("debug.onTaskErrors", "prompt");
  const failed = summary && summary.exitCode !== 0;
  if (summary?.exitCode === 0 || onTaskErrors === "debugAnyway" || (errors === 0 && !failed)) return true;
  if (onTaskErrors === "showErrors") {
    openPanel(PROBLEMS_VIEW_ID, true);
    return false;
  }
  if (onTaskErrors === "abort") return false;
  const text =
    errors > 1
      ? `Errors exist after running preLaunchTask '${label}'.`
      : errors === 1
        ? `Error exists after running preLaunchTask '${label}'.`
        : typeof summary?.exitCode === "number"
          ? `The preLaunchTask '${label}' terminated with exit code ${summary.exitCode}.`
          : `The preLaunchTask '${label}' terminated.`;
  const answer = await message(text, { title: product.name, kind: "warning", buttons: { yes: "Debug Anyway", no: "Show Errors", cancel: "Abort" } });
  if (answer === "Debug Anyway" || answer === "Yes") return true;
  if (answer === "Show Errors" || answer === "No") openPanel(PROBLEMS_VIEW_ID, true);
  return false;
}

/** An adapter for a configuration: its debugServer port, else the registered debugger. */
function adapterFor(config: LaunchConfig): { launch: AdapterLaunch; debugger?: Debugger } | string {
  if (typeof config.debugServer === "number") return { launch: { kind: "server", port: config.debugServer } };
  const found = debuggerFor(config.type);
  if (!found) return unsupportedType(config.type);
  return { launch: found.launch, debugger: found };
}

/** The transport to a started adapter. */
async function connect(launch: AdapterLaunch, label: string): Promise<DapTransport> {
  let onMessage: (text: string) => void = () => {};
  let onClose: (code: number | null) => void = () => {};
  const early: string[] = [];
  let ready = false;
  let closed: number | null | undefined;
  const id = await dapStart(launch, (event) => {
    if (event.kind === "message") {
      if (ready) onMessage(event.body);
      else early.push(event.body);
    } else if (event.kind === "log") {
      adapterChannel().appendLine(`[${label}] ${event.text}`);
    } else {
      closed = event.code;
      if (ready) onClose(event.code);
    }
  });
  return {
    send: (text) => void dapSend(id, text).catch(() => undefined),
    onMessage: (listener) => {
      onMessage = listener;
      ready = true;
      for (const text of early.splice(0)) listener(text);
    },
    onClose: (listener) => {
      onClose = listener;
      if (closed !== undefined) queueMicrotask(() => listener(closed!));
    },
    close: () => void dapStop(id).catch(() => undefined),
  };
}

const sessionFolders = new Map<DebugSession, { entry: LaunchEntry; unresolved: LaunchConfig }>();

async function launchSession(config: LaunchConfig, entry: LaunchEntry, parent?: DebugSession): Promise<boolean> {
  const adapter = adapterFor(config);
  if (typeof adapter === "string") {
    notifications.error(adapter, { source: "Debug" });
    return false;
  }
  let transport: DapTransport;
  try {
    transport = await connect(adapter.launch, config.type);
  } catch (error) {
    notifications.error(errorMessage(error), { source: "Debug" });
    return false;
  }
  const session = new DebugSession(config, transport, host, { parent, folder: entry.folder?.path });
  sessionFolders.set(session, { entry, unresolved: entry.config });
  for (const [key, root] of compoundRoots) {
    if (key === entry.config.name + "\u0000" + sourceOf(entry)) {
      root.sessions.add(session);
      compoundRoots.delete(key);
      sessionRoots.set(session, root);
    }
  }
  batch(() => {
    sessions.value = [...sessions.peek(), session];
    if (!focusedSession.peek() || focusedSession.peek()!.ended.peek()) focus(session);
  });
  const first = !hadSession.peek();
  hadSession.value = true;
  const consoleOption = settingValue<string>("debug.internalConsoleOptions", "openOnFirstSessionStart");
  if (!parent && (consoleOption === "openOnSessionStart" || (consoleOption === "openOnFirstSessionStart" && first))) openPanel(REPL_VIEW_ID, false);
  if (!parent && settingValue<string>("debug.openDebug", "openOnDebugBreak") === "openOnSessionStart") openViewContainer(DEBUG_VIEW_ID, false);
  try {
    await session.start();
    return true;
  } catch (error) {
    if (!session.ended.peek()) {
      notifications.error(errorMessage(error), { source: "Debug", actions: entry.folder ? [{ label: "Open 'launch.json'", run: () => void openLaunchJson(entry.folder?.path) }] : [] });
      await session.disconnect({ terminateDebuggee: true });
      session.client.close();
    }
    // Ended: stopped on purpose, or the adapter died (which `ended` reports).
    return false;
  }
}

const sessionRoots = new Map<DebugSession, { stopAll: boolean; sessions: Set<DebugSession> }>();

// ---- Focus ----

/** The frame VS Code focuses in a thread: the first with source that is not de-emphasized. */
function topFrame(thread: ThreadModel): StackFrame | undefined {
  const frames = thread.frames.peek();
  return frames.find((f) => f.source?.path && f.source.presentationHint !== "deemphasize" && f.presentationHint !== "subtle") ?? frames[0];
}

export function focus(session: DebugSession | undefined, thread?: ThreadModel, frame?: StackFrame, reveal = false, preserveFocus = true): void {
  if (session && !thread) {
    const threads = session.threads.peek();
    thread = threads.find((t) => t.id === session.focusedThreadId.peek() && t.stopped.peek()) ?? threads.find((t) => t.stopped.peek()) ?? threads[0];
  }
  if (thread && !frame && thread.stopped.peek()) frame = topFrame(thread);
  batch(() => {
    focusedSession.value = session;
    focusedThread.value = thread;
    focusedFrame.value = frame;
    if (session) session.focusedThreadId.value = thread?.id;
    inspectionVersion.value++;
  });
  if (reveal && frame) void openFrame(frame, preserveFocus);
}

export async function openFrame(frame: StackFrame, preserveFocus: boolean): Promise<void> {
  const path = frame.source?.path;
  if (!path) {
    if (frame.source?.sourceReference) notifications.status(`Could not load source '${frame.source.name ?? frame.name}': only sources on disk can be shown.`, 5000);
    return;
  }
  const line = Math.max(1, frame.line);
  const column = Math.max(1, frame.column || 1);
  await editors
    .openFile(path, { selection: { startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: column }, preview: true, preserveFocus })
    .catch((e: unknown) => notifications.error(`Could not load source '${path}': ${errorMessage(e)}.`, { source: "Debug" }));
}

// ---- The session host ----

const debugTerminals = new Map<TerminalInstance, string>();

/** The terminal's process id once it started; undefined if it could not start. */
function waitForPid(terminal: TerminalInstance): Promise<number | undefined> {
  return new Promise((resolve) => {
    let grace: ReturnType<typeof setTimeout> | undefined;
    const stop = effect(() => {
      const pid = terminal.pid.value;
      const code = terminal.exitCode.value;
      if (pid !== null) {
        clearTimeout(grace);
        queueMicrotask(() => stop());
        resolve(pid);
      } else if (code !== null && grace === undefined) {
        // A program that ends at once can report its exit before its start; the id still comes.
        grace = setTimeout(() => {
          stop();
          resolve(terminal.pid.peek() ?? undefined);
        }, 1000);
      }
    });
  });
}

const host: SessionHost = {
  breakpoints,
  output(session, body: OutputEventBody) {
    repl.output(session, body);
    if (body.category === "important") notifications.info(body.output.trim(), { source: session.name });
  },
  async runInTerminal(session, args: RunInTerminalArguments) {
    const title = args.title || session.name;
    let launch: TerminalLaunch;
    if (args.argsCanBeInterpretedByShell) {
      const shell = await automationShell();
      launch = { shell: shell.shell, args: [...(shell.args ?? []), "-c", args.args.join(" ")] };
    } else {
      launch = { shell: args.args[0], args: args.args.slice(1) };
    }
    launch = { ...launch, cwd: args.cwd || undefined, env: args.env ?? undefined, title, waitOnExit: () => "Press any key to close the terminal." };
    for (const t of [...debugTerminals.keys()]) if (t.isDisposed) debugTerminals.delete(t);
    const idle = [...debugTerminals].find(([t, name]) => name === title && !t.running)?.[0];
    let terminal: TerminalInstance;
    if (idle) {
      idle.relaunch(launch);
      terminal = idle;
    } else {
      terminal = await createTerminal({ launch });
      debugTerminals.set(terminal, title);
    }
    setActiveTerminal(terminal);
    openPanel(TERMINAL_VIEW_ID, false);
    const pid = await waitForPid(terminal);
    if (pid === undefined) throw new Error(`The terminal process failed to launch (${launch.shell}).`);
    return args.argsCanBeInterpretedByShell ? { shellProcessId: pid } : { processId: pid };
  },
  async startDebugging(parent, args: StartDebuggingArguments) {
    const info = sessionFolders.get(parent);
    const config = { ...(args.configuration as Partial<LaunchConfig>), request: args.request } as LaunchConfig;
    config.type ??= parent.configuration.type;
    config.name ??= parent.name;
    const entry: LaunchEntry = { config, folder: info?.entry.folder, inWorkspaceFile: info?.entry.inWorkspaceFile ?? false };
    if (!(await launchSession(config, entry, parent))) throw new Error("The child session could not start.");
  },
  stopped(session, thread, details: StoppedEventBody) {
    const current = focusedSession.peek();
    // Focus moves to a stop unless the person looks at another stopped thread.
    const keep = current && current !== session && !current.ended.peek() && focusedThread.peek()?.stopped.peek();
    if (!keep) {
      const preserveFocus = details.preserveFocusHint || !settingValue<boolean>("debug.focusEditorOnBreak", true);
      focus(session, thread, undefined, true, !!preserveFocus);
      if (settingValue<string>("debug.openDebug", "openOnDebugBreak") !== "neverOpen") openViewContainer(DEBUG_VIEW_ID, false);
      if (settingValue<boolean>("debug.focusWindowOnBreak", true) && !details.preserveFocusHint) void getCurrentWindow().setFocus().catch(() => undefined);
    } else {
      inspectionVersion.value++;
    }
  },
  continued(session) {
    if (focusedSession.peek() === session) {
      const thread = focusedThread.peek();
      batch(() => {
        if (thread && !thread.stopped.peek()) focusedFrame.value = undefined;
        inspectionVersion.value++;
      });
    }
  },
  restartRequested(session) {
    void restartSession(session);
  },
  ended(session) {
    const code = session.adapterExitCode;
    if (!session.stopRequested && code !== null && code !== 0) {
      notifications.error(`Debug adapter process has terminated unexpectedly (exit code: ${code})`, { source: "Debug" });
    }
    void sessionEnded(session);
  },
  log(session, text) {
    adapterChannel().appendLine(`[${session.configuration.type}] ${text}`);
  },
};

const restarting = new Set<DebugSession>();

async function sessionEnded(session: DebugSession): Promise<void> {
  const remaining = sessions.peek().filter((s) => s !== session);
  batch(() => {
    sessions.value = remaining;
    if (focusedSession.peek() === session) {
      const next = remaining.find((s) => s.state.peek() === "stopped") ?? remaining[0];
      focus(next);
    }
    if (!remaining.length) breakpoints.clearStatus();
  });
  const root = sessionRoots.get(session);
  sessionRoots.delete(session);
  if (root?.stopAll) {
    root.sessions.delete(session);
    for (const other of root.sessions) void other.terminate();
  }
  // Children end with their parent.
  for (const child of remaining.filter((s) => s.parent === session)) void child.terminate();
  const info = sessionFolders.get(session);
  sessionFolders.delete(session);
  if (restarting.has(session)) return;
  const post = taskName(session.configuration.postDebugTask);
  if (post && !session.parent) {
    await runTaskForDebug(post, info?.entry.folder?.path).catch((e: unknown) => notifications.error(errorMessage(e), { source: "Debug" }));
  }
  if (!sessions.peek().length && settingValue<boolean>("debug.openExplorerOnEnd", false)) openViewContainer("workbench.view.explorer", false);
}

// ---- Commands on the focused session ----

/** The session and thread commands act on. */
function current(): { session: DebugSession; thread: ThreadModel | undefined } | undefined {
  const session = focusedSession.peek();
  if (!session || session.ended.peek()) return undefined;
  return { session, thread: focusedThread.peek() ?? session.threads.peek()[0] };
}

function report(error: unknown): void {
  notifications.error(errorMessage(error), { source: "Debug" });
}

export async function continueOrPause(kind: "continue" | "pause"): Promise<void> {
  const target = current();
  if (!target) return;
  const threadId = target.thread?.id ?? 0;
  if (kind === "continue") await target.session.continue(threadId).catch(report);
  else await target.session.pause(threadId).catch(report);
}

export async function step(kind: "next" | "stepIn" | "stepOut"): Promise<void> {
  const target = current();
  if (!target?.thread || !target.thread.stopped.peek()) return;
  await target.session[kind](target.thread.id).catch(report);
}

/** Stop: the focused session's root, and the sessions under it. */
export async function stopSession(session = focusedSession.peek(), disconnect = false): Promise<void> {
  if (!session) return;
  let root = session;
  while (root.parent) root = root.parent;
  if (disconnect) await root.disconnect({ terminateDebuggee: false });
  else await root.terminate();
}

export async function stopAll(): Promise<void> {
  await Promise.all(sessions.peek().filter((s) => !s.parent).map((s) => s.terminate()));
}

/** Restart: its tasks again, then the adapter's restart if it has one, else stop and start. */
export async function restartSession(session = focusedSession.peek()): Promise<void> {
  if (!session) return;
  let root = session;
  while (root.parent) root = root.parent;
  const info = sessionFolders.get(root);
  if (!info) return;
  const set = await loadLaunch();
  const fresh = set.configurations.find((c) => c.config.name === info.entry.config.name && sourceOf(c) === sourceOf(info.entry)) ?? info.entry;
  let config: LaunchConfig;
  try {
    const context = await launchVariableContext(fresh.folder, set.inputs.get(sourceOf(fresh)) ?? []);
    config = await resolveVariables(structuredClone(fresh.config), context);
  } catch (error) {
    if (!(error instanceof VariableCancelled)) report(error);
    return;
  }
  if (root.configuration.noDebug) config.noDebug = true;
  const folder = fresh.folder?.path;
  const post = taskName(root.configuration.postDebugTask);
  if (post) await runTaskForDebug(post, folder).catch(report);
  if (config.preLaunchTask && !(await runPreLaunchTask(config.preLaunchTask, folder))) return;
  if (root.capabilities.supportsRestartRequest) {
    await root.restart(config).catch(report);
    return;
  }
  restarting.add(root);
  await root.terminate(true);
  await new Promise<void>((resolve) => {
    if (root.ended.peek()) return resolve();
    const stop = effect(() => {
      if (root.ended.value) {
        queueMicrotask(() => stop());
        resolve();
      }
    });
    setTimeout(resolve, 3000);
  });
  restarting.delete(root);
  await launchSession(config, fresh);
}

/** Run to Cursor: a breakpoint here until the next stop, as VS Code does. */
export async function runToCursor(path: string, line: number): Promise<void> {
  const target = current();
  if (!target?.thread) return;
  const { session, thread } = target;
  const temporary = breakpoints.at(path, line) ? undefined : breakpoints.add(path, line);
  if (temporary) await Promise.all(sessions.peek().map((s) => s.sendBreakpoints(path)));
  const removeTemporary = () => {
    if (temporary && breakpoints.source.peek().some((b) => b.id === temporary.id)) breakpoints.remove([temporary]);
  };
  try {
    await session.continue(thread.id);
  } catch (error) {
    removeTemporary();
    report(error);
    return;
  }
  if (!temporary) return;
  // The next stop, wherever it is, or the end takes it away.
  const stop = effect(() => {
    if (session.ended.value || thread.stopped.value) {
      queueMicrotask(() => {
        stop();
        removeTemporary();
      });
    }
  });
}

// ---- Evaluation ----

export async function evaluateInRepl(expression: string): Promise<void> {
  repl.input(expression);
  const session = focusedSession.peek();
  if (!session || session.ended.peek()) {
    repl.error("No active debug session to evaluate in.");
    return;
  }
  try {
    const result = await session.evaluate(expression, focusedFrame.peek()?.id, "repl");
    repl.result(session, result.result, result.variablesReference);
  } catch (error) {
    repl.error(errorMessage(error));
  }
  inspectionVersion.value++;
}

export function addWatch(expression: string): void {
  if (!expression.trim()) return;
  watchExpressions.value = [...watchExpressions.peek(), { id: nextWatch++, expression: expression.trim() }];
}

export function editWatch(watch: WatchExpression, expression: string): void {
  watchExpressions.value = expression.trim() ? watchExpressions.peek().map((w) => (w.id === watch.id ? { ...w, expression: expression.trim() } : w)) : watchExpressions.peek().filter((w) => w.id !== watch.id);
}

export function removeWatch(watch?: WatchExpression): void {
  watchExpressions.value = watch ? watchExpressions.peek().filter((w) => w.id !== watch.id) : [];
}

/** The value to copy for a variable: from `evaluate` with the clipboard context when the adapter offers it. */
export async function copyValue(session: DebugSession, variable: Variable): Promise<string> {
  if (variable.evaluateName && session.capabilities.supportsClipboardContext) {
    const result = await session.evaluate(variable.evaluateName, focusedFrame.peek()?.id, "clipboard").catch(() => undefined);
    if (result) return result.result;
  }
  return variable.value;
}

// ---- launch.json ----

const LAUNCH_TEMPLATE = (configurations: LaunchConfig[]) =>
  `{
	// For more information, visit: https://go.microsoft.com/fwlink/?linkid=830387
	"version": "0.2.0",
	"configurations": ${JSON.stringify(configurations, null, "\t").replace(/\n/g, "\n\t")}
}
`;

async function launchFolder(): Promise<string | undefined> {
  const folders = workspaceFolders.peek();
  if (folders.length <= 1) return folders[0]?.path;
  return (await pickWorkspaceFolder("Select a workspace folder to create a launch.json file in"))?.path;
}

/** Creates a folder's launch.json with a debugger's starter configurations, then opens it. */
async function createLaunchJson(chosen?: Debugger, folder?: string): Promise<void> {
  folder ??= await launchFolder();
  if (!folder) {
    notifications.info("Open a folder to create a launch.json file.", { source: "Debug" });
    return;
  }
  const path = join(folder, ".vscode", "launch.json");
  if ((await readTextFile(path).catch(() => undefined)) === undefined) {
    let picked = chosen;
    if (!picked) {
      const available = debuggers.peek();
      const items: (QuickPickItem & { debugger?: Debugger })[] = available.map((d) => ({ label: d.label, debugger: d }));
      const choice = items.length ? await quickInput.pick(items, { placeholder: "Select debugger" }) : undefined;
      if (items.length && !choice) return;
      picked = choice?.debugger;
    }
    await writeFileThroughEditor(path, LAUNCH_TEMPLATE(picked?.configurationSnippets ?? []));
  }
  await editors.openFile(path, { preview: false });
  void refreshLaunchChoices();
}

/** workbench.action.debug.configure: the selected configuration's launch.json (or the workspace file). */
export async function openLaunchJson(folder?: string): Promise<void> {
  const selected = selectedChoice.peek();
  if (!folder && selected?.source === "workspace" && workspaceFile()) {
    await editors.openFile(workspaceFile()!, { preview: false });
    return;
  }
  folder ??= selected?.source && selected.source !== "workspace" ? selected.source : undefined;
  await createLaunchJson(undefined, folder);
}

/** debug.addConfiguration: the starter configurations of a debugger, added to launch.json. */
export async function addConfiguration(): Promise<void> {
  const folder = await launchFolder();
  if (!folder) return;
  const path = join(folder, ".vscode", "launch.json");
  const text = await readTextFile(path).catch(() => undefined);
  if (text === undefined) return createLaunchJson(undefined, folder);
  const available = debuggers.peek();
  const items = available.flatMap((d) => d.configurationSnippets.map((s) => ({ label: `${d.label}: ${s.name}`, snippet: s })));
  if (!items.length) {
    await editors.openFile(path, { preview: false });
    return;
  }
  const picked = await quickInput.pick(items, { placeholder: "Select a configuration to add" });
  if (!picked) return;
  const { applyEdits, modify } = await import("jsonc-parser");
  const json = parse(text, [], { allowTrailingComma: true }) as { configurations?: unknown[] } | undefined;
  const index = Array.isArray(json?.configurations) ? json!.configurations.length : 0;
  const edits = modify(text, ["configurations", index], picked.snippet, { formattingOptions: { insertSpaces: false, tabSize: 4 }, isArrayInsertion: true });
  await writeFileThroughEditor(path, applyEdits(text, edits));
  await editors.openFile(path, { preview: false });
  void refreshLaunchChoices();
}

function reportIssues(issues: readonly string[]): void {
  if (!issues.length) return;
  for (const issue of issues) adapterChannel().appendLine(issue);
  notifications.warn("There are problems in launch.json. See the output for details.", {
    source: "Debug",
    actions: [
      {
        label: "Show Output",
        run: () => {
          adapterChannel();
          activeOutputChannel.value = "debugAdapters";
          openPanel("workbench.panel.output", false);
        },
      },
    ],
  });
}

// ---- Persistence and sync ----

export function startDebugService(): void {
  breakpoints.restore(workspaceMemento.get<SavedBreakpoints>(BREAKPOINTS_KEY));
  const watches = workspaceMemento.get<string[]>(WATCH_KEY) ?? [];
  watchExpressions.value = watches.filter((w) => typeof w === "string").map((expression) => ({ id: nextWatch++, expression }));
  const selected = workspaceMemento.get<{ name: string; source: string }>(SELECTED_KEY);
  if (selected && typeof selected.name === "string") selectedChoice.value = selected;

  breakpoints.onChange = (change) => {
    workspaceMemento.set(BREAKPOINTS_KEY, breakpoints.save());
    if (change.moved) return;
    for (const session of sessions.peek()) {
      for (const path of change.paths ?? []) void session.sendBreakpoints(path);
      if (change.functions) void session.sendFunctionBreakpoints();
      if (change.exceptions) void session.sendExceptionBreakpoints();
    }
  };
  effect(() => {
    const list = watchExpressions.value.map((w) => w.expression);
    workspaceMemento.set(WATCH_KEY, list.length ? list : undefined);
  });
  // launch.json changes show in the picker.
  effect(() => {
    void workspaceFolders.value;
    void workspaceData.value;
    void refreshLaunchChoices();
  });
  configuration.onDidChange((e) => {
    if (e.affects("launch")) void refreshLaunchChoices();
  });
  // Unsaved edits to an open launch.json show when it is saved; the watcher covers the rest.
  textFiles.onDidSave(({ file }) => {
    if (file.path?.endsWith("/.vscode/launch.json")) void refreshLaunchChoices();
    // Breakpoints that edits moved go to the sessions with the saved file.
    const path = file.path;
    if (path && breakpoints.forPath(path).length) for (const session of sessions.peek()) void session.sendBreakpoints(path);
  });
}

/** For file watcher events. */
export function launchFilesChanged(paths: readonly string[]): void {
  if (paths.some((p) => p.endsWith("/.vscode/launch.json") || p.endsWith("/.vscode"))) void refreshLaunchChoices();
}
