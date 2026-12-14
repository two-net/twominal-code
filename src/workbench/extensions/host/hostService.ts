// The extension host of this window (SRS EXT-1, EXT-7, EXT-8): when it runs,
// which extensions it has, and what the user hears about it.

import { effect, signal, untracked } from "@preact/signals";
import { monaco } from "../../../editor-core/monaco";
import { MONACO_SERVICES, setMonacoServices, type MonacoService } from "../../../editor-core/monacoServices";
import { language, t } from "../../../base/l10n";
import { join } from "../../../base/paths";
import type { ExtensionEntry } from "../../../extension-host/client/catalog";
import { ExtensionHostClient, type HostProcess, type HostRun } from "../../../extension-host/client/hostClient";
import { windowTypes } from "../../../extension-host/client/sharedTypes";
import type { ExtensionData, ExtensionStats, InitData } from "../../../extension-host/protocol/services";
import { resources } from "../../../editor-core/resources";
import { errorMessage, extensionHostSend, extensionHostStart, extensionHostStop, terminalDefaultShell } from "../../../platform/ipc";
import { executeCommand } from "../../commands";
import { otherDocuments } from "../../editor/documents";
import { notifications } from "../../notifications/notifications";
import { mainLog } from "../../output/output";
import { product } from "../../product";
import { setDebugExtensions } from "../../debug/debugExtensions";
import { setTaskProviders } from "../../tasks/taskService";
import { awaitsTimeline, VIEW as TIMELINE } from "../../timeline/timeline";
import { setProfileOpener } from "../../terminal/terminalService";
import { workspaceTrusted } from "../../trust/trust";
import { enabledExtensionsChanged } from "../../vim/conflicts";
import { setKernelFinder } from "../../notebook/kernels";
import { setAiHost } from "../../agents/extensionAi";
import { aiServices, followAi } from "./ai";
import { setNotebookHost } from "../../notebook/notebookFile";
import { onDidShowPane } from "../../views/paneRegistry";
import { workspaceFile, workspaceFolders, workspaceName } from "../../workspace";
import { setCommandRunner } from "../commandPoints";
import { extensionCatalog } from "../extensionsService";
import { commandServices, followAwaitedCommands } from "./commands";
import { documentServices, HostDocuments } from "./documents";
import { editorServices, HostEditors } from "./editors";
import { fileServices, followFiles } from "./files";
import { loadFileSettings } from "./fileSettings";
import { languageServices } from "./languages";
import { LOG_CHANNEL, logLine } from "./log";
import { followNotebooks, notebookHostOf, notebookServices } from "./notebooks";
import { messageServices, outputServices, progressServices, statusBarServices } from "./messages";
import { quickInputServices } from "./quickInputs";
import { followSettings, settingsServices } from "./settings";
import { envServices, followSurroundings, loadMachineId, secretServices, workspaceServices } from "./surroundings";
import { treeServices } from "./trees";
import { customEditorServices } from "./customEditors";
import { debugExtensions, debugServices, followDebug } from "./debug";
import { setExtensionNames } from "../../accounts/accountsContribution";
import { setLinkHandlers } from "../../links/links";
import { accountServices } from "./accounts";
import { followGit, scmServices } from "./scm";
import { testServices } from "./tests";
import { timelineServices } from "./timelines";
import { commentServices } from "./comments";
import { followTasks, taskProviders, taskServices } from "./tasks";
import { followTerminals, keptEnvironment, openProfile, startEnvironment, terminalServices } from "./terminals";
import { followWebviews, webviewServices } from "./webviews";

const SOURCE = t("Extensions");

/** What each extension that was started has done, by id in lower case. */
export const extensionStats = signal<ReadonlyMap<string, ExtensionStats>>(new Map());
/** Extensions that only a restart ends or replaces, by id in lower case. */
export const restartNeeded = signal<ReadonlySet<string>>(new Set());

const showLog = { label: t("Show Log"), run: () => executeCommand("workbench.action.output.show", LOG_CHANNEL) };
const showRunning = { label: t("Show Running Extensions"), run: () => executeCommand("workbench.action.showRuntimeExtensions") };
const restart = (now: boolean) => ({ label: t("Restart Extensions"), run: () => restartExtensions(now) });
const nameOf = (id: string) => extensionCatalog.entry(id)?.name ?? id;

const dataOf = (entry: ExtensionEntry): ExtensionData => ({ id: entry.id, path: entry.installed.path, builtin: entry.builtin, manifest: entry.manifest!.json });
/** An update is another extension, as far as the host is concerned. */
const keyOf = (entry: ExtensionEntry) => `${entry.key}@${entry.installed.path}`;
/** What the host knows of. */
let sent = new Map<string, ExtensionEntry>();

const sessionId = crypto.randomUUID();
/** What is asked for before a host starts. */
let machineId = "";
let shell = "";
function initData(): InitData {
  const extensions = extensionCatalog.enabled.peek();
  sent = new Map(extensions.map((entry) => [keyOf(entry), entry]));
  restartNeeded.value = new Set();
  extensionStats.value = new Map();
  const { dataDir, logDir } = product.paths;
  const file = workspaceFile();
  return {
    app: { name: product.name, version: product.version, uriScheme: "twominal-code", language, sessionId, machineId, windowId: product.label },
    extensions: extensions.map(dataOf),
    workspace: {
      id: product.workspaceId ?? undefined,
      name: workspaceName(),
      file: file === undefined ? undefined : monaco.Uri.file(file),
      folders: workspaceFolders.peek().map(({ path, name }) => ({ uri: monaco.Uri.file(path), name })),
      trusted: workspaceTrusted.peek(),
    },
    shell,
    environment: keptEnvironment(),
    paths: { data: dataDir, workspaceData: product.workspaceId ? join(dataDir, "workspaceStorage", product.workspaceId) : undefined, logs: logDir },
  };
}

/** The texts and editors of the window, as one run of the host knows them. */
const opened = new WeakMap<HostRun, { documents: HostDocuments; editors: HostEditors }>();
function openIn(run: HostRun) {
  let found = opened.get(run);
  if (!found) {
    const documents = new HostDocuments(run);
    opened.set(run, (found = { documents, editors: new HostEditors(run, documents) }));
  }
  return found;
}

const token = () => [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
let blockedNotice: number | undefined;

export const extensionHost = new ExtensionHostClient({
  types: windowTypes,
  init: initData,
  launch: async (listeners): Promise<HostProcess> => {
    [machineId, shell] = await Promise.all([loadMachineId(), terminalDefaultShell().catch(() => ""), loadFileSettings()]);
    const id = await extensionHostStart(token(), {
      messages: listeners.onMessages,
      watchdog: listeners.onWatchdog,
      event: (event) => (event.kind === "output" ? listeners.onOutput(event.text, event.error) : listeners.onExit(event.signal ? `signal ${event.signal}` : `code ${event.code}`)),
    });
    return { send: (messages) => extensionHostSend(id, messages), stop: extensionHostStop };
  },
  services: (run) => ({
    commands: commandServices(run),
    documents: documentServices(run),
    editors: editorServices(openIn(run).editors),
    configuration: settingsServices,
    workspace: workspaceServices,
    files: fileServices(run),
    languages: languageServices(run, openIn(run).documents),
    trees: treeServices(run),
    webviews: webviewServices(run),
    customEditors: customEditorServices(run),
    terminals: terminalServices(run),
    tasks: taskServices(run),
    debug: debugServices(run),
    scm: scmServices(run),
    accounts: accountServices(run),
    tests: testServices(run),
    comments: commentServices(run),
    timelines: timelineServices(run),
    notebooks: notebookServices(run),
    ai: aiServices(run),
    messages: messageServices(run),
    progress: progressServices(run),
    quickInput: quickInputServices(run),
    statusBar: statusBarServices(run),
    output: outputServices(run),
    env: envServices,
    secrets: secretServices,
    extensions: {
      onStats: (stats) => {
        extensionStats.value = new Map(extensionStats.peek()).set(stats.id.toLowerCase(), stats);
        if (stats.state === "failed") notifications.error(t("The extension {0} could not be started. {1}", nameOf(stats.id), stats.error ?? ""), { source: SOURCE, actions: [showLog] });
      },
    },
    log: { onLine: logLine },
  }),
  onStarted: (run) => {
    followSettings(run);
    followSurroundings(run);
    followFiles(run);
    // Editors show documents that the host has to know by then.
    const { documents, editors } = openIn(run);
    documents.start();
    editors.start();
    followWebviews(run);
    followTerminals(run);
    followTasks(run);
    followDebug(run);
    followGit(run);
    followNotebooks(run, documents);
    followAi(run);
  },
  onError: (text, error) => {
    logLine("error", `${text}: ${errorMessage(error)}`);
    mainLog.error(`${text}: ${errorMessage(error)}`);
    if (extensionHost.state.peek() === "failed") notifications.error(`${text}: ${errorMessage(error)}`, { source: SOURCE, actions: [restart(false)] });
  },
  onOutput: (text, error) => logLine(error ? "error" : "info", text),
  onBlocked: (blocked) => {
    if (blockedNotice !== undefined) notifications.close(blockedNotice);
    blockedNotice = undefined;
    if (!blocked) return;
    const text = blocked.extension
      ? t("The extension {0} has kept all extensions waiting for {1} seconds.", nameOf(blocked.extension), blocked.seconds)
      : t("An extension has kept all extensions waiting for {0} seconds.", blocked.seconds);
    logLine("warn", text);
    blockedNotice = notifications.warn(text, { source: SOURCE, sticky: true, actions: [restart(true), showRunning] });
  },
  onCrash: (how, again) => {
    const text = t("The extension host ended unexpectedly ({0}).", how);
    logLine("error", text);
    mainLog.error(text);
    if (again) notifications.warn(`${text} ${t("It has been started again.")}`, { source: SOURCE, actions: [showLog] });
    else notifications.error(`${text} ${t("It did so three times within five minutes, so it stays off.")}`, { source: SOURCE, actions: [restart(false), showLog] });
  },
});

/** The extensions that come with the app and know more than Monaco about its languages. */
const LANGUAGE_EXTENSIONS: Record<MonacoService, string> = {
  json: "vscode.json-language-features",
  css: "vscode.css-language-features",
  html: "vscode.html-language-features",
  typescript: "vscode.typescript-language-features",
};
/** Monaco's own services are for languages whose extension is not there, or cannot run (SRS EXT-14). */
function followMonacoServices(): void {
  effect(() => {
    const enabled = new Set(extensionCatalog.enabled.value.map(({ key }) => key));
    const off = product.safeMode || extensionHost.state.value === "failed";
    setMonacoServices(new Set(MONACO_SERVICES.filter((service) => off || !enabled.has(LANGUAGE_EXTENSIONS[service]))));
  });
}

/** For what starts extensions: "onView:x", "onLanguage:python" and so on. */
export const activateByEvent = (event: string) => extensionHost.activateByEvent(event);

async function runCommand(extension: string, id: string, args: unknown[]): Promise<unknown> {
  const run = await extensionHost.whenReady();
  if (!run) throw new Error(t("The command '{0}' belongs to the extension {1}, and extensions do not run now.", id, nameOf(extension)));
  try {
    return await run.host.commands.run(id, args);
  } catch (error) {
    // That the host ended has been said.
    if (extensionHost.run !== run) return undefined;
    throw error;
  }
}

/** Before contributions are read: what manifests declare can then be run. */
export function prepareExtensionHost(): void {
  followMonacoServices();
  setCommandRunner(runCommand);
  setNotebookHost(async () => {
    const run = await extensionHost.whenReady();
    return run && notebookHostOf(run);
  });
  const ready = async () => {
    // An extension may be on only since a moment ago, when the user said that they trust the folder.
    await last;
    return extensionHost.whenReady();
  };
  setAiHost(ready, nameOf);
  setKernelFinder(async (type) => {
    const run = await ready();
    await run?.host.extensions.activateByEvent(`onNotebook:${type}`);
  });
  onDidShowPane((id) => void activateByEvent(`onView:${id}`));
  // The view has to be there for those that wait until it is seen.
  effect(() => void (awaitsTimeline.value = extensionCatalog.enabled.value.some(({ manifest }) => !!manifest?.activationEvents.includes(`onView:${TIMELINE}`))));
  startEnvironment();
  setProfileOpener(async (profile, options) => {
    const run = await extensionHost.whenReady();
    if (!run) throw new Error(t("extensions do not run now."));
    return openProfile(run, profile, options);
  });
  setTaskProviders(taskProviders(() => extensionHost.whenReady()));
  setDebugExtensions(debugExtensions(() => extensionHost.whenReady(), activateByEvent));
  setExtensionNames(nameOf);
  setLinkHandlers((id) => {
    const entry = extensionCatalog.enabled.peek().find(({ key }) => key === id.toLowerCase());
    if (!entry) return undefined;
    const open = async (uri: monaco.Uri) => {
      const run = await extensionHost.whenReady();
      if (!run) throw new Error(t("extensions do not run now."));
      await run.host.links.open(entry.id, uri);
    };
    return { name: entry.name, open };
  });
}

/** `now`: one is stuck, and gets no time to clean up. */
export async function restartExtensions(now = false): Promise<void> {
  logLine("info", "The extension host is started again.");
  // What is edited there has to be somewhere else until it is back.
  if (!now) await otherDocuments.flush();
  try {
    await extensionHost.restart(now);
  } catch {
    // Said already.
  }
}

/** A process is there only if something needs it. */
const hasProgram = (entry: ExtensionEntry) => !!entry.manifest?.main;

/** One change of what is enabled after the other: each is against what the host had then. */
let last: Promise<void> = Promise.resolve();
async function follow(now: readonly ExtensionEntry[]): Promise<void> {
  const run = extensionHost.run;
  if (!run) {
    if (extensionHost.state.peek() === "off" && now.some(hasProgram)) await extensionHost.start();
    return;
  }
  // What it was started with is known once it is ready.
  if (!(await extensionHost.whenReady()) || extensionHost.run !== run) return;
  const wanted = new Map(now.map((entry) => [keyOf(entry), entry]));
  const added = now.filter((entry) => !sent.has(keyOf(entry)));
  const removed = [...sent].filter(([key]) => !wanted.has(key)).map(([, entry]) => entry.id);
  if (!added.length && !removed.length) return;
  sent = wanted;
  const still = await run.host.extensions.change(added.map(dataOf), removed);
  // One that is on again as it was needs nothing.
  if (still.length) restartNeeded.value = new Set([...restartNeeded.peek(), ...still.map((id) => id.toLowerCase())]);
}

/** Once the window is up. */
export function startExtensionHost(): void {
  if (product.safeMode) return;
  followAwaitedCommands(extensionCatalog.enabled, runCommand);
  resources.findProvider = (scheme) => activateByEvent(`onFileSystem:${scheme}`);

  effect(() => {
    const now = extensionCatalog.enabled.value;
    untracked(() => {
      enabledExtensionsChanged(now);
      last = last.then(() => follow(now)).catch((error: unknown) => mainLog.warn(`The extension host could not follow a change: ${errorMessage(error)}`));
    });
  });
  // What runs has been trusted with the folder. That ends with the trust.
  let trusted = workspaceTrusted.peek();
  effect(() => {
    const before = trusted;
    trusted = workspaceTrusted.value;
    if (before && !trusted && extensionHost.run) void restartExtensions();
  });
}
