// The debug service (SRS WB-13): reads launch.json, starts sessions as VS
// Code does (save, resolve variables, preLaunchTask, adapter), keeps the
// focused session, thread and frame, sends breakpoint changes to every
// session, and ends sessions with their postDebugTask.

import { batch, computed, effect, signal } from "@preact/signals";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message } from "@tauri-apps/plugin-dialog";
import { parse, printParseErrorCode, type ParseError } from "jsonc-parser";
import { Emitter } from "../../base/event";
import { plural, t } from "../../base/l10n";
import { os } from "../../base/os";
import { basename, endsIn, isEqualOrParent, join, samePath } from "../../base/paths";
import { runsLine } from "../../base/shells";
import { until } from "../../base/until";
import { textFiles } from "../../editor-core/textFiles";
import { writeFileThroughEditor } from "../../editor-core/workspaceEdit";
import { dapSend, dapStart, dapStop, errorMessage, readTextFile, type AdapterLaunch } from "../../platform/ipc";
import { announce } from "../accessibility/announce";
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
import { setJsonSchema } from "../jsonSchemas";
import { resolveVariables, VariableCancelled, VariableError } from "../tasks/variables";
import type { TerminalInstance, TerminalLaunch } from "../terminal/terminalInstance";
import { automationShell, createTerminal, setActiveTerminal, TERMINAL_VIEW_ID } from "../terminal/terminalService";
import { requestTrust } from "../trust/trust";
import { openPanel, openViewContainer } from "../views/views";
import { workspaceData, workspaceFile, workspaceFolders } from "../workspace";
import { pickWorkspaceFolder } from "../workspacePicker";
import { executeCommand } from "../commands";
import { insertIn } from "../snippets/snippets";
import { debuggerFor, debuggers, offeredDebuggers, unsupportedType, type Debugger } from "./adapters";
import { BreakpointModel, type SavedBreakpoints } from "./breakpoints";
import { isCell } from "./cellBreakpoints";
import type { DapTransport } from "./dapClient";
import { debugExtensions } from "./debugExtensions";
import { DebugSession, type SessionHost, type SessionOptions, type ThreadModel } from "./debugSession";
import { configProblem, parseLaunchFile, taskName, visibleAndSorted, type Compound, type CompoundEntry, type LaunchConfig, type LaunchEntry } from "./launchConfig";
import type { OutputEventBody, RunInTerminalArguments, StackFrame, StartDebuggingArguments, StoppedEventBody, Variable } from "./protocol";
import { launchSchema, placeForConfiguration, snippetsOf, snippetText } from "./launchSnippets";
import { repl } from "./repl";
import { forgetSources, sourceUri, startDebugSources } from "./sources";

export const DEBUG_VIEW_ID = "workbench.view.debug";
export const REPL_VIEW_ID = "workbench.panel.repl";
const BREAKPOINTS_KEY = "debug.breakpoints";
const WATCH_KEY = "debug.watchExpressions";
const SELECTED_KEY = "debug.selectedConfiguration";
/** How long an editor may take to be drawn, in ms. */
const SHOW_LIMIT = 2000;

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

/** For those who follow the sessions. */
const started = new Emitter<DebugSession>();
const ended = new Emitter<DebugSession>();
const customEvents = new Emitter<{ session: DebugSession; event: string; body: unknown }>();
export const sessionEvents = { onDidStart: started.event, onDidEnd: ended.event, onDidReceiveCustom: customEvents.event };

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
    if (errors.length) set.issues.push(t("{0}: the file has syntax errors ({1} at offset {2}).", path, printParseErrorCode(errors[0]!.error), errors[0]!.offset));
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
  /** It is in no file: an extension made it for the workspace as it was. */
  config?: LaunchConfig;
}

export const launchChoices = signal<readonly LaunchChoice[]>([]);
export const selectedChoice = signal<{ name: string; source: string } | undefined>(undefined);
/** The last one that an extension made. It can be started again. */
const madeChoice = signal<LaunchChoice | undefined>(undefined);

const sourceOf = (entry: { folder?: TaskFolder; inWorkspaceFile: boolean }) => (entry.inWorkspaceFile ? "workspace" : (entry.folder?.path ?? ""));

export async function refreshLaunchChoices(): Promise<LaunchSet> {
  const set = await loadLaunch();
  const multi = workspaceFolders.peek().length > 1 || !!workspaceFile();
  const where = (e: { folder?: TaskFolder; inWorkspaceFile: boolean }) => (e.inWorkspaceFile ? "workspace" : multi ? e.folder?.name : undefined);
  const items = visibleAndSorted([
    ...set.configurations.map((e) => ({ name: e.config.name, where: where(e), source: sourceOf(e), compound: false, type: e.config.type, presentation: e.config.presentation })),
    ...set.compounds.map((e) => ({ name: e.compound.name, where: where(e), source: sourceOf(e), compound: true, presentation: e.compound.presentation })),
  ]);
  const made = madeChoice.peek();
  const choices: LaunchChoice[] = [...items.map(({ presentation: _p, ...rest }) => (void _p, rest)), ...(made ? [made] : [])];
  launchChoices.value = choices;
  const selected = selectedChoice.peek();
  if (!selected || !choices.some((c) => c.name === selected.name && c.source === selected.source)) {
    const first = choices[0];
    selectedChoice.value = first ? { name: first.name, source: first.source } : undefined;
  }
  return set;
}

export function selectChoice(choice: LaunchChoice | undefined): void {
  selectedChoice.value = choice ? { name: choice.name, source: choice.source } : undefined;
  if (!choice || choice.config) {
    madeChoice.value = choice;
    launchChoices.value = [...launchChoices.peek().filter(({ config }) => !config), ...(choice ? [choice] : [])];
  }
  workspaceMemento.set(SELECTED_KEY, choice?.config ? choice : selectedChoice.peek());
}

/** The debuggers whose extensions make configurations for the workspace as it is. */
export async function dynamicDebuggers(): Promise<Debugger[]> {
  const registered = await debugExtensions.dynamicTypes().catch((): string[] => []);
  return offeredDebuggers().filter((d) => d.extension && (d.dynamic || registered.includes(d.type)));
}

/** Lets the user choose one of the configurations that an extension makes. */
export async function pickDynamic(one: Debugger): Promise<LaunchChoice | undefined> {
  const folder = activeFolder();
  let configurations: LaunchConfig[];
  try {
    configurations = await debugExtensions.provide(one.type, true, folder?.path);
  } catch (error) {
    report(error);
    return undefined;
  }
  if (!configurations.length) {
    notifications.info(t("{0} has no configurations for this workspace.", one.label), { source: t("Debug") });
    return undefined;
  }
  const picked = await quickInput.pick(configurations.map((config) => ({ label: config.name, config })), { placeholder: t("Select Launch Configuration"), keepOrder: true });
  return picked && { name: picked.config.name, where: one.label, source: `extension:${one.type}`, compound: false, type: picked.config.type, config: picked.config };
}

// ---- Starting ----

interface ConfigTarget {
  kind: "config";
  entry: LaunchEntry;
  inputs: readonly InputConfig[];
  /** The debugger that was chosen, if there is no configuration yet. */
  chosen?: Debugger;
}
type Target = ConfigTarget | { kind: "compound"; entry: CompoundEntry; set: LaunchSet };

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

/** How a session is to be. */
export interface StartOptions extends Omit<SessionOptions, "id" | "folder"> {
  noDebug?: boolean;
}

/**
 * F5: starts the selected configuration, or the one that is named or given;
 * with none, offers to debug the active file with a debugger that can, or to
 * create launch.json. Done when the program is on its way.
 */
export async function startDebugging({ name, source, config, folder, keepUnsaved, mustExist, ...options }: StartOptions & { name?: string; source?: string; config?: LaunchConfig; folder?: string; /** What is not saved stays so. */ keepUnsaved?: boolean; /** Fails without a configuration of this name, instead of telling the user. */ mustExist?: boolean } = {}): Promise<boolean> {
  if (!(await requestTrust("Debugging runs programs of this workspace."))) return false;
  // First, as launch.json may be one of them.
  if (!keepUnsaved) await saveBeforeStart();
  const set = await refreshLaunchChoices();
  if (config) {
    const found = folder === undefined ? activeFolder() : folderAt(folder);
    return start({ kind: "config", entry: { config, folder: found, inWorkspaceFile: false }, inputs: (found && set.inputs.get(found.path)) ?? [] }, options);
  }
  reportIssues(set.issues);
  const wanted = name !== undefined ? { name, source: source ?? folder } : selectedChoice.peek();
  if (!wanted) return startWithoutConfiguration(options);
  const made = madeChoice.peek();
  if (made?.config && wanted.source === made.source && wanted.name === made.name) return start({ kind: "config", entry: { config: made.config, folder: activeFolder(), inWorkspaceFile: false }, inputs: [] }, options);
  const target = findTarget(set, wanted.name, wanted.source) ?? (folder === undefined ? undefined : findTarget(set, wanted.name, "workspace"));
  if (!target) {
    const problem = t("Could not find launch configuration '{0}' in the workspace.", wanted.name);
    if (mustExist) throw new Error(problem);
    notifications.error(problem, { source: t("Debug") });
    return false;
  }
  return start(target, options);
}

/** No launch.json: VS Code's "Select debugger", for the active file. */
async function startWithoutConfiguration(options: StartOptions): Promise<boolean> {
  const available = offeredDebuggers();
  if (!available.length) {
    notifications.info(t('No debugger was found on this machine. Twominal Code can debug with lldb-dap (C, C++, Rust, Swift), debugpy (Python) and Delve (Go), with an extension for other languages, or with an adapter in the "twominal.debug.adapters" setting.'), {
      source: t("Debug"),
      actions: [findExtension("")],
    });
    return false;
  }
  const language = editors.activeCodeEditor()?.getModel()?.getLanguageId();
  const suggested = available.filter((d) => language && d.languages.includes(language));
  const items = [...suggested, ...available.filter((d) => !suggested.includes(d))].map((d) => ({ label: d.label, debugger: d, description: suggested.includes(d) ? t("suggested") : undefined }));
  const picked = items.length === 1 && suggested.length === 1 ? items[0] : await quickInput.pick(items, { placeholder: t("Select debugger"), keepOrder: true });
  if (!picked) return false;
  const chosen = picked.debugger;
  // An extension gets an empty one, and fills in what debugs the active file.
  const config = chosen.extension ? ({} as LaunchConfig) : chosen.initialConfiguration?.();
  if (config) return start({ kind: "config", entry: { config, folder: activeFolder(), inWorkspaceFile: false }, inputs: [], chosen }, options);
  await createLaunchJson(chosen);
  return false;
}

const findExtension = (what: string) => ({ label: t("Find an Extension"), run: () => executeCommand("workbench.extensions.search", what && `${what} @category:debuggers`) });

const folderAt = (path: string): TaskFolder | undefined => {
  const folder = workspaceFolders.peek().find((one) => samePath(one.path, path));
  return folder && { path: folder.path, name: folder.name };
};
function activeFolder(): TaskFolder | undefined {
  const input = editors.activeInput;
  const path = input ? inputPath(input) : undefined;
  const folders = workspaceFolders.peek();
  const folder = (path && folders.find((f) => isEqualOrParent(path, f.path))) || folders[0];
  return folder && { path: folder.path, name: folder.name };
}

/** Has extensions complete a configuration. Undefined: it is not to be started, and the user knows why. */
async function resolveWith(step: "first" | "last", type: string, config: Partial<LaunchConfig>, entry: LaunchEntry, chosen?: Debugger): Promise<Partial<LaunchConfig> | undefined> {
  try {
    const result = await debugExtensions.resolve(step, type, entry.folder?.path, config);
    if (result) return result;
    if (result === null) await (chosen ? createLaunchJson(chosen, entry.folder?.path) : openLaunchJson(entry.folder?.path));
  } catch (error) {
    report(error);
  }
  return undefined;
}

/** A configuration with what extensions know and the values of its variables. Undefined: it cannot be started, or is not to be. */
async function complete({ entry, inputs, chosen }: ConfigTarget, noDebug: boolean | undefined): Promise<LaunchConfig | undefined> {
  const written = structuredClone(entry.config) as Partial<LaunchConfig>;
  if (noDebug) written.noDebug = true;
  const found = await resolveWith("first", written.type ?? chosen?.type ?? "", written, entry, chosen);
  if (!found) return undefined;
  if (chosen && !found.type && !found.request) {
    // Its extension cannot tell from the active file what to do.
    await createLaunchJson(chosen, entry.folder?.path);
    return undefined;
  }
  const config = { ...found, name: found.name ?? chosen?.label ?? found.type } as LaunchConfig;
  const problem = configProblem(config);
  if (problem) {
    notifications.error(problem, { source: t("Debug"), actions: [{ label: t("Open 'launch.json'"), run: () => void openLaunchJson(entry.folder?.path) }] });
    return undefined;
  }
  try {
    const context = await launchVariableContext(entry.folder, inputs);
    // A debugger has names of its own for commands.
    const own = debuggerFor(config.type)?.variables ?? {};
    return await resolveVariables(config, { ...context, command: (id, value) => context.command!(own[id] ?? id, value) });
  } catch (error) {
    if (error instanceof VariableError) notifications.error(error.message, { source: t("Debug") });
    else if (!(error instanceof VariableCancelled)) throw error;
    return undefined;
  }
}

/** Its preLaunchTask, and then what only an extension can say: the task may have built the program. */
async function makeReady(config: LaunchConfig, entry: LaunchEntry): Promise<LaunchConfig | undefined> {
  if (taskName(config.preLaunchTask) && !(await runPreLaunchTask(config.preLaunchTask!, entry.folder?.path))) return undefined;
  return (await resolveWith("last", config.type, config, entry)) as LaunchConfig | undefined;
}

async function start(target: Target, options: StartOptions): Promise<boolean> {
  if (target.kind === "compound") return startCompound(target.entry, target.set, options);
  const config = await complete(target, options.noDebug);
  const ready = config && (await makeReady(config, target.entry));
  return !!ready && launchSession(ready, target.entry, options);
}

/** A compound: its preLaunchTask, then each configuration. */
async function startCompound(entry: CompoundEntry, set: LaunchSet, options: StartOptions): Promise<boolean> {
  const compound: Compound = entry.compound;
  if (!compound.configurations.length) {
    notifications.error(t('Compound must have "configurations" attribute set in order to start multiple configurations.'), { source: t("Debug") });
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
        const message = folderName ? t("Can not find folder with name '{0}' for configuration '{1}' in compound '{2}'.", folderName, name, compound.name) : t("There are multiple launch configurations '{0}' in the workspace. Use folder name to qualify the configuration.", name);
        notifications.error(set.configurations.some((c) => c.config.name === name) ? message : t("Could not find launch configuration '{0}' in the workspace.", name), { source: t("Debug") });
        return false;
      }
      compoundRoots.set(found.config.name + "\u0000" + sourceOf(found), root);
      return start({ kind: "config", entry: found, inputs: set.inputs.get(sourceOf(found)) ?? [] }, options);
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
      buttons: { yes: t("Debug Anyway"), no: t("Configure Task"), cancel: t("Cancel") },
    });
    if (answer === t("Debug Anyway") || answer === "Yes") return true;
    if (answer === t("Configure Task") || answer === "No") await configureTasks();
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
    errors > 0
      ? plural(errors, "Error exists after running preLaunchTask '{1}'.", "Errors exist after running preLaunchTask '{1}'.", label)
      : typeof summary?.exitCode === "number"
        ? t("The preLaunchTask '{0}' terminated with exit code {1}.", label, summary.exitCode)
        : t("The preLaunchTask '{0}' terminated.", label);
  const answer = await message(text, { title: product.name, kind: "warning", buttons: { yes: t("Debug Anyway"), no: t("Show Errors"), cancel: t("Abort") } });
  if (answer === t("Debug Anyway") || answer === "Yes") return true;
  if (answer === t("Show Errors") || answer === "No") openPanel(PROBLEMS_VIEW_ID, true);
  return false;
}

/** How the app reaches the adapter for a configuration: its debugServer port, else its debugger. Undefined: an extension knows. */
function adapterFor(config: LaunchConfig): { launch?: AdapterLaunch } | ReturnType<typeof unsupportedType> {
  if (typeof config.debugServer === "number") return { launch: { kind: "server", port: config.debugServer } };
  const found = debuggerFor(config.type);
  return found ? { launch: found.launch } : unsupportedType(config.type);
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

const sessionFolders = new Map<DebugSession, { entry: LaunchEntry; options: StartOptions }>();

async function launchSession(config: LaunchConfig, entry: LaunchEntry, options: StartOptions): Promise<boolean> {
  const { parent } = options;
  const folder = entry.folder?.path;
  const adapter = adapterFor(config);
  if ("message" in adapter) {
    notifications.error(adapter.message, { source: t("Debug"), actions: adapter.search ? [findExtension(adapter.search)] : [] });
    return false;
  }
  const { launch } = adapter;
  const id = crypto.randomUUID();
  let transport: DapTransport | undefined;
  try {
    transport = (await debugExtensions.connect({ id, type: config.type, name: config.name, parent: parent?.id, folder, configuration: config }, launch)) ?? (launch && (await connect(launch, config.type)));
    if (!transport) throw new Error(t("The debugger '{0}' is from an extension, and extensions do not run now.", config.type));
  } catch (error) {
    report(error);
    return false;
  }
  const session = new DebugSession(config, transport, host, { ...options, id, folder });
  sessionFolders.set(session, { entry, options });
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
  if (!parent && !options.hideView && settingValue<string>("debug.openDebug", "openOnDebugBreak") === "openOnSessionStart") openViewContainer(DEBUG_VIEW_ID, false);
  try {
    await session.start();
    started.fire(session);
    return true;
  } catch (error) {
    if (!session.ended.peek()) {
      notifications.error(errorMessage(error), { source: t("Debug"), actions: entry.folder ? [{ label: t("Open 'launch.json'"), run: () => void openLaunchJson(entry.folder?.path) }] : [] });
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
  return frames.find((f) => sourceUri(thread.session, f.source) && f.source?.presentationHint !== "deemphasize" && f.presentationHint !== "subtle") ?? frames[0];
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
  if (reveal && session && frame) void openFrame(session, frame, preserveFocus);
}

export async function openFrame(session: DebugSession, frame: StackFrame, preserveFocus: boolean): Promise<void> {
  const uri = sourceUri(session, frame.source);
  if (!uri) return;
  const line = Math.max(1, frame.line);
  const column = Math.max(1, frame.column || 1);
  await editors
    .openPlace(uri, { selection: { startLineNumber: line, startColumn: column, endLineNumber: line, endColumn: column }, preview: true, preserveFocus })
    .catch((e: unknown) => notifications.error(t("Could not load source '{0}': {1}.", frame.source?.path ?? frame.source?.name ?? "", errorMessage(e)), { source: t("Debug") }));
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
      launch = { shell: shell.shell, args: [...runsLine(shell.shell, shell.args), args.args.join(" ")] };
    } else {
      launch = { shell: args.args[0], args: args.args.slice(1) };
    }
    launch = { ...launch, cwd: args.cwd || undefined, env: args.env ?? undefined, title, waitOnExit: () => t("Press any key to close the terminal.") };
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
    if (pid === undefined) throw new Error(t("The terminal process failed to launch ({0}).", launch.shell ?? ""));
    return args.argsCanBeInterpretedByShell ? { shellProcessId: pid } : { processId: pid };
  },
  async startDebugging(parent, args: StartDebuggingArguments) {
    const info = sessionFolders.get(parent);
    const config = { ...(args.configuration as Partial<LaunchConfig>), request: args.request } as LaunchConfig;
    config.type ??= parent.configuration.type;
    config.name ??= parent.name;
    const entry: LaunchEntry = { config, folder: info?.entry.folder, inWorkspaceFile: info?.entry.inWorkspaceFile ?? false };
    const { noDebug } = parent.configuration;
    if (!(await start({ kind: "config", entry, inputs: [] }, { parent, managedByParent: true, noDebug: noDebug === true }))) throw new Error(t("The child session could not start."));
  },
  stopped(session, thread, details: StoppedEventBody) {
    const [frame] = thread?.frames.peek() ?? [];
    announce([stoppedLabel(details.reason, details.description), details.text, frame && t("in {0}", frame.name), frame && placeOfFrame(frame)].filter(Boolean).join(", "), { urgent: true });
    const current = focusedSession.peek();
    // Focus moves to a stop unless the person looks at another stopped thread.
    const keep = current && current !== session && !current.ended.peek() && focusedThread.peek()?.stopped.peek();
    if (!keep) {
      const preserveFocus = details.preserveFocusHint || !settingValue<boolean>("debug.focusEditorOnBreak", true);
      focus(session, thread, undefined, true, !!preserveFocus);
      if (!session.options.hideView && settingValue<string>("debug.openDebug", "openOnDebugBreak") !== "neverOpen") openViewContainer(DEBUG_VIEW_ID, false);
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
      notifications.error(t("Debug adapter process has terminated unexpectedly (exit code: {0})", code), { source: t("Debug") });
    }
    void sessionEnded(session);
  },
  custom: (session, event, body) => customEvents.fire({ session, event, body }),
  log(session, text) {
    adapterChannel().appendLine(`[${session.configuration.type}] ${text}`);
  },
};

const restarting = new Set<DebugSession>();

async function sessionEnded(session: DebugSession): Promise<void> {
  forgetSources(session);
  const remaining = sessions.peek().filter((s) => s !== session);
  batch(() => {
    sessions.value = remaining;
    if (focusedSession.peek() === session) {
      const next = remaining.find((s) => s.state.peek() === "stopped") ?? remaining[0];
      focus(next);
    }
    if (!remaining.length) breakpoints.clearStatus();
  });
  ended.fire(session);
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
    await runTaskForDebug(post, info?.entry.folder?.path).catch((e: unknown) => notifications.error(errorMessage(e), { source: t("Debug") }));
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
  notifications.error(errorMessage(error), { source: t("Debug") });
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

/** The session that Stop and Restart are for. */
function managerOf(session: DebugSession): DebugSession {
  let manager = session;
  while (manager.parent && manager.options.managedByParent) manager = manager.parent;
  return manager;
}

/** Stop: the focused session, or the one that manages it, and the sessions under it. */
export async function stopSession(session = focusedSession.peek(), disconnect = false): Promise<void> {
  if (!session) return;
  const root = managerOf(session);
  if (disconnect) await root.disconnect({ terminateDebuggee: false });
  else await root.terminate();
}

export async function stopAll(): Promise<void> {
  await Promise.all(sessions.peek().filter((s) => !s.parent).map((s) => s.terminate()));
}

/** Restart: its tasks again, then the adapter's restart if it has one, else stop and start. */
export async function restartSession(session = focusedSession.peek()): Promise<void> {
  if (!session) return;
  const root = managerOf(session);
  const info = sessionFolders.get(root);
  if (!info) return;
  const set = await loadLaunch();
  const fresh = set.configurations.find((c) => c.config.name === info.entry.config.name && sourceOf(c) === sourceOf(info.entry)) ?? info.entry;
  const completed = await complete({ kind: "config", entry: fresh, inputs: set.inputs.get(sourceOf(fresh)) ?? [] }, root.configuration.noDebug === true);
  if (!completed) return;
  const post = taskName(root.configuration.postDebugTask);
  if (post) await runTaskForDebug(post, fresh.folder?.path).catch(report);
  const config = await makeReady(completed, fresh);
  if (!config) return;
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
  await launchSession(config, fresh, info.options);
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

export const stoppedLabel = (reason: string | undefined, description?: string) => description ?? (reason ? t("Paused on {0}", reason) : t("Paused"));
/** "app.ts, line 12", as far as it is known. */
export const placeOfFrame = ({ source, line }: StackFrame) => [source && (source.name ?? basename(source.path ?? "")), line > 0 && t("line {0}", line)].filter(Boolean).join(", ");

export async function evaluateInRepl(expression: string): Promise<void> {
  repl.input(expression);
  const session = focusedSession.peek();
  if (!session || session.ended.peek()) {
    repl.error(t("No active debug session to evaluate in."));
    return;
  }
  try {
    const result = await session.evaluate(expression, focusedFrame.peek()?.id, "repl");
    repl.result(session, result.result, result.variablesReference);
    announce(result.result || t("No result"), { about: "repl" });
  } catch (error) {
    repl.error(errorMessage(error));
    announce(t("Error: {0}", errorMessage(error)), { about: "repl" });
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
  return (await pickWorkspaceFolder(t("Select a workspace folder to create a launch.json file in")))?.path;
}

/** Creates a folder's launch.json with a debugger's starter configurations, then opens it. */
async function createLaunchJson(chosen?: Debugger, folder?: string): Promise<void> {
  folder ??= await launchFolder();
  if (!folder) {
    notifications.info(t("Open a folder to create a launch.json file."), { source: t("Debug") });
    return;
  }
  const path = join(folder, ".vscode", "launch.json");
  const isNew = (await readTextFile(path).catch(() => undefined)) === undefined;
  let picked = chosen;
  let configurations: LaunchConfig[] = [];
  if (isNew) {
    if (!picked) {
      const items: (QuickPickItem & { debugger?: Debugger })[] = offeredDebuggers().map((d) => ({ label: d.label, debugger: d }));
      const choice = items.length ? await quickInput.pick(items, { placeholder: t("Select debugger") }) : undefined;
      if (items.length && !choice) return;
      picked = choice?.debugger;
    }
    if (picked?.extension) configurations = await debugExtensions.provide(picked.type, false, folder).catch((error: unknown) => (report(error), []));
    if (!configurations.length) configurations = picked?.configurations ?? [];
    await writeFileThroughEditor(path, LAUNCH_TEMPLATE(configurations));
  }
  await editors.openFile(path, { preview: false });
  void refreshLaunchChoices();
  if (isNew && !configurations.length && picked?.snippets?.length) await addConfiguration(picked, folder);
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

/** debug.addConfiguration: a starter configuration of a debugger goes into launch.json, with the cursor at what is to be filled in. */
export async function addConfiguration(one?: Debugger, folder?: string): Promise<void> {
  folder ??= await launchFolder();
  if (!folder) return;
  const path = join(folder, ".vscode", "launch.json");
  if ((await readTextFile(path).catch(() => undefined)) === undefined) return createLaunchJson(one, folder);
  await editors.openFile(path, { preview: false });
  const items = (one ? [one] : offeredDebuggers()).flatMap((d) => snippetsOf(d).map((snippet) => ({ label: snippet.label, description: one ? undefined : d.label, detail: snippet.description, snippet })));
  if (!items.length) return;
  const picked = await quickInput.pick(items, { placeholder: t("Select a configuration to add") });
  if (!picked) return;
  // It is drawn a moment after it was opened.
  const shown = () => {
    const found = editors.activeCodeEditor();
    return found?.getModel()?.uri.fsPath === path ? found : undefined;
  };
  const editor = await until(shown, SHOW_LIMIT);
  const model = editor?.getModel();
  if (!editor || !model) return;
  const place = placeForConfiguration(model.getValue());
  if (!place) {
    notifications.error(t('{0} has no list of "configurations".', path), { source: t("Debug") });
    return;
  }
  editor.setPosition(model.getPositionAt(place.offset));
  await insertIn(editor, place.before + snippetText(picked.snippet.body, "\t") + place.after);
}

function reportIssues(issues: readonly string[]): void {
  if (!issues.length) return;
  for (const issue of issues) adapterChannel().appendLine(issue);
  notifications.warn(t("There are problems in launch.json. See the output for details."), {
    source: t("Debug"),
    actions: [
      {
        label: t("Show Output"),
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
  const selected = workspaceMemento.get<LaunchChoice>(SELECTED_KEY);
  if (selected && typeof selected.name === "string") {
    selectedChoice.value = { name: selected.name, source: selected.source };
    if (selected.config) madeChoice.value = selected;
  }
  startDebugSources(() => sessions.peek());
  // What debuggers say about their configurations completes and checks launch.json.
  effect(() => {
    void debuggers.value;
    setJsonSchema("vscode://schemas/launch", [".vscode/launch.json"], () => launchSchema(debuggers.peek()));
  });

  breakpoints.onChange = (change) => {
    const saved = breakpoints.save();
    // A cell has another address the next time.
    workspaceMemento.set(BREAKPOINTS_KEY, { ...saved, source: saved.source.filter(({ path }) => !isCell(path)) });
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
    if (file.path && endsIn(file.path, ".vscode/launch.json")) void refreshLaunchChoices();
    // Breakpoints that edits moved go to the sessions with the saved file.
    const path = file.path;
    if (path && breakpoints.forPath(path).length) for (const session of sessions.peek()) void session.sendBreakpoints(path);
  });
}

/** For file watcher events. */
export function launchFilesChanged(paths: readonly string[]): void {
  if (paths.some((p) => endsIn(p, ".vscode/launch.json") || endsIn(p, ".vscode"))) void refreshLaunchChoices();
}
