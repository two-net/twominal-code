// Joins the agent host to the workbench: what it needs from here (terminals,
// tool servers, settings, questions), and what the view and the commands do
// with it. The view is in AgentsView.tsx, the page in AgentsPage.tsx.

import { computed, effect, signal } from "@preact/signals";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AgentHost } from "../../agent-host/agentHost";
import type { AgentEntry } from "../../agent-host/catalog";
import { installProblem, sentence } from "../../agent-host/problems";
import type { AuthMethod, ToolServer } from "../../agent-host/protocol/types";
import type { AgentSession } from "../../agent-host/session";
import { SIDE_RECORD } from "../../agent-host/sideRecord";
import type { RunInTerminal } from "../../agent-host/terminals";
import type { PermissionMode } from "../../agent-host/transcript";
import { exists } from "../../agent-host/worktrees";
import { plural, t } from "../../base/l10n";
import { os } from "../../base/os";
import { basename, join, resolvePath } from "../../base/paths";
import { runsLine, shellName } from "../../base/shells";
import { errorMessage, isPlatformError, loginEnv, readTextFile, terminalDefaultShell, terminalKill, terminalSpawn, terminalWhich } from "../../platform/ipc";
import { announce } from "../accessibility/announce";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { editors, type EditorGroup } from "../editor/editors";
import { notifications } from "../notifications/notifications";
import { getOutputChannel } from "../output/output";
import { product } from "../product";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { scm } from "../scm/scmService";
import { workspaceMemento } from "../session/session";
import type { InputConfig } from "../tasks/taskConfig";
import { launchVariableContext } from "../tasks/taskService";
import { resolveString, resolveVariables, VariableCancelled } from "../tasks/variables";
import { createTerminal } from "../terminal/terminalService";
import { workspaceTrusted } from "../trust/trust";
import { openViewContainer, type ViewLocation } from "../views/views";
import { workspaceFolders } from "../workspace";
import { pickWorkspaceFolder } from "../workspacePicker";
import { collectServers, describeServer, type ServerConfig } from "./toolServers";
import { ago, fileOfLink, splitCommandLine, STATUS } from "./agentText";
import { extensionServers, extensionTools } from "./extensionAi";
import { agentOfParticipant, ownAgentOf, participantName, participants } from "./participants";
import { confirm } from "./confirm";
import { allowUntrusted, forgetUntrusted } from "./untrusted";

export { confirm };

export const AGENTS_VIEW_ID = "workbench.view.agents";
export const SERVERS_SETTING = "twominal.agents.servers";
export const HARNESS_PAGE_ID = "twominal.editor.harness";
export const LOCATION_SETTING = "twominal.agents.location";

/** Where the Agents view is docked. */
export const agentsLocation = computed<ViewLocation>(() => {
  configuration.version.value; // again on every settings change
  const value = settingValue<string>(LOCATION_SETTING, "secondarySideBar");
  return value === "sideBar" || value === "panel" ? value : "secondarySideBar";
});

// ---- What the agent host needs ----

/** Where an agent's own log goes, and what is printed while it is installed. */
export const output = (name: string) => getOutputChannel(`agent:${name}`, `Agent: ${name}`);

const runInTerminal: RunInTerminal = async ({ command, args, cwd, env }, on) => {
  let program = command;
  let rest = args;
  if (!args.length) {
    // Agents may send a whole command line as the command.
    const [found] = await terminalWhich([command]).catch(() => [null]);
    if (!found) {
      program = await terminalDefaultShell();
      rest = [...runsLine(program, shellName(program) === "cmd" || os() !== "windows" ? [] : ["-NoProfile"]), command];
    }
  }
  const decoder = new TextDecoder();
  const terminal = await terminalSpawn(
    // Nobody is there to page through the output or to type a password.
    { shell: program, args: rest, cwd, env: { PAGER: "cat", GIT_PAGER: "cat", GIT_TERMINAL_PROMPT: "0", ...env }, cols: 120, rows: 40 },
    (bytes) => on.data(decoder.decode(bytes, { stream: true })),
    on.exit,
  );
  return { kill: () => void terminalKill(terminal.id).catch(() => undefined) };
};

async function signInTerminal(title: string, program: { command: string; args: string[]; env: Record<string, string>; cwd: string }): Promise<number | null> {
  const terminal = await createTerminal({
    // In Restricted Mode not where a folder's own settings could be followed: signing in needs no folder (SEC-2).
    launch: { shell: program.command, args: program.args, env: program.env, cwd: (!workspaceTrusted.peek() && product.paths.homeDir) || program.cwd, title, icon: "account", waitOnExit: (code) => (code === 0 ? false : t("The sign-in did not finish. Press any key to close this terminal.")) },
  });
  return new Promise((resolve) => {
    const stop = terminal.onExit((code) => {
      stop();
      resolve(code);
    });
  });
}

/** The user's Git, once it is known whether there is one. */
async function gitProgram(): Promise<string | undefined> {
  if (scm.state.peek() === "loading") {
    await new Promise<void>((resolve) => {
      const stop = effect(() => {
        if (scm.state.value === "loading") return;
        queueMicrotask(() => stop());
        resolve();
      });
    });
  }
  return scm.state.peek() === "disabled" || !workspaceTrusted.peek() ? undefined : scm.git.peek()?.path;
}

const APPROVALS = "agents.toolServers";
/** The permission mode picked last, for new threads. */
const LAST_MODE = "agents.permissionMode";
type Approvals = Record<string, { fingerprint: string; allowed: boolean }>;

const askAboutServers = (file: string, servers: readonly ServerConfig[]) =>
  confirm(
    t("This workspace has tool servers for agents, in {0}:\n\n{1}\n\nAn agent starts these programs with your rights, without asking again. Allow them only if you trust this workspace.", file, servers.map((server) => `${server.name}: ${describeServer(server)}`).join("\n\n")),
    t("Allow"),
  );

/** `place` is where the agent works, if that is not the folder itself: what the server is given has to be there too. */
async function resolveServer(server: ToolServer, inputs: InputConfig[], folder: string | undefined, home: string, place: string): Promise<ToolServer | undefined> {
  const of = workspaceFolders.peek().find((f) => f.path === (folder ?? home));
  const owner = folder === undefined && place === home ? undefined : of && { ...of, path: place };
  try {
    return await resolveVariables(server, await launchVariableContext(owner, inputs));
  } catch (error) {
    if (error instanceof VariableCancelled) return undefined;
    throw error;
  }
}

const toolServers = async (folder: string, place: string) => {
  const own = join(folder, ".vscode", "mcp.json");
  const { servers, skipped } = await collectServers(folder, own, {
    userFile: join(product.paths.userDir, "mcp.json"),
    // A workspace that is not trusted has none (SRS EXT-10).
    read: async (path) => (path === own && !workspaceTrusted.peek() ? undefined : readTextFile(path).catch(() => undefined)),
    resolve: (server, inputs, from) => resolveServer(server, inputs, from, folder, place),
    approve: askAboutServers,
    decisions: {
      get: (file) => workspaceMemento.get<Approvals>(APPROVALS)?.[file],
      set: (file, value) => workspaceMemento.set(APPROVALS, { ...workspaceMemento.get<Approvals>(APPROVALS), [file]: value }),
    },
  });
  const more = await extensionServers(place, servers.map(({ name }) => name));
  return { servers: [...servers, ...more.servers], skipped: [...skipped, ...more.skipped] };
};

/** Asks again about the workspace's tool servers, and about agents in Restricted Mode, with the next agent that starts. */
export function forgetApprovals(): void {
  workspaceMemento.set(APPROVALS, undefined);
  forgetUntrusted();
}

// `product` is filled in before the first use.
let created: AgentHost | undefined;
export function agentHost(): AgentHost {
  created ??= createHost();
  return created;
}

function createHost(): AgentHost {
  const host = new AgentHost({
    version: product.version,
    ...(product.paths.homeDir ? { home: product.paths.homeDir } : {}),
    roots: () => workspaceFolders.peek().map((folder) => folder.path),
    toolServers,
    extensionTools,
    ownAgent: ownAgentOf,
    ownAgentName: participantName,
    trusted: () => workspaceTrusted.peek(),
    lastMode: { get: () => workspaceMemento.get<PermissionMode>(LAST_MODE), set: (mode) => workspaceMemento.set(LAST_MODE, mode) },
    allowUntrusted,
    git: gitProgram,
    runInTerminal,
    signInTerminal,
    log: (agent, line) => output(agent).appendLine(line),
    warn: (text) => notifications.error(text),
  });
  host.catalog.resolve = async (value) => {
    if (!value.includes("${")) return value;
    const env = await loginEnv().catch((): Record<string, string> => ({}));
    const folders = workspaceFolders.peek().map(({ path, name }) => ({ path, name }));
    return resolveString(value, { folders, folder: folders[0], env, ...((product.paths.homeDir ?? env.HOME) ? { userHome: product.paths.homeDir ?? env.HOME } : {}), pathSeparator: os() === "windows" ? "\\" : "/", config: (key) => configuration.get(key) });
  };
  return host;
}

/** Opens what agents did where there is no thread, for inline assist and for extensions (SEC-6). */
export async function openSideRecord(): Promise<void> {
  await agentHost().services.sideRecord.flush();
  const { workspaceId, paths } = product;
  const path = workspaceId && join(paths.dataDir, "workspaceStorage", workspaceId, "agents", `${SIDE_RECORD}.jsonl`);
  if (!path || !(await exists(path))) return void notifications.info(t("Nothing is recorded in this workspace: no agent did anything for inline assist or for an extension."));
  await editors.openFile(path, { preview: false });
}

// ---- Threads ----

const shownId = signal<string | undefined>(undefined);
/** The thread in the view; none shows the list. */
export const shownThread = computed(() => (shownId.value === undefined ? undefined : agentHost().threads.value.find((thread) => thread.id === shownId.value)));

/** Where the user worked with an agent last. Each surface says so when it gets the focus. */
export const surface = signal<"view" | "harness">("view");

/** The thread that commands are about: the active lane of the Harness, or the thread in the view. */
export const currentThread = computed(() => (surface.value === "harness" ? agentHost().harness.active.value?.thread : undefined) ?? shownThread.value);

/** How many threads wait for an answer, for the activity bar. */
export const waitingCount = computed(() => agentHost().threads.value.filter((thread) => thread.status.value === "permission").length);

export function showThread(thread: AgentSession | undefined, focus = true): void {
  shownId.value = thread?.id;
  surface.value = "view";
  if (thread) void thread.load().catch((error) => notifications.error(t("Cannot read the thread: {0}", errorMessage(error))));
  openViewContainer(AGENTS_VIEW_ID, focus);
}

/** Shows the view as it is. */
export const openThreads = (): void => openViewContainer(AGENTS_VIEW_ID, true);

/** Lets the user go to another thread, or begin one. */
export async function switchThread(): Promise<void> {
  const shown = shownThread.peek();
  const threads = agentHost().threads.peek();
  const items = threads.map((thread) => {
    const { icon, label } = STATUS[thread.status.peek()];
    const state = thread.status.peek() === "stopped" ? "" : ` · ${label}`;
    return { label: thread.title.peek() || t("New Thread"), description: `${thread.agentName}${state} · ${ago(thread.updated.peek())}${thread === shown ? ` · ${t("shown")}` : ""}`, icon, thread: thread as AgentSession | undefined };
  });
  const picked = await quickInput.pick([...items, { label: t("New Thread…"), icon: "add", separator: "", thread: undefined }], { placeholder: t("Switch to a thread"), matchOnDescription: true, keepOrder: true });
  if (!picked) return;
  if (picked.thread) showThread(picked.thread);
  else await newThread();
}

/** The next thread of the list, or the one before. */
export function stepThread(step: 1 | -1): void {
  const threads = agentHost().threads.peek();
  if (!threads.length) return;
  const at = threads.findIndex((thread) => thread === shownThread.peek());
  showThread(threads[at < 0 ? (step > 0 ? 0 : threads.length - 1) : (at + step + threads.length) % threads.length]);
}

export async function chooseFolder(): Promise<string | undefined> {
  const folders = workspaceFolders.peek();
  if (!folders.length) {
    notifications.info(t("Open a folder first: an agent works in a folder."));
    return undefined;
  }
  return folders.length === 1 ? folders[0].path : (await pickWorkspaceFolder(t("Select the folder the agent works in")))?.path;
}

interface AgentItem extends QuickPickItem {
  id?: string;
}

/** An agent that can be started, as a choice. */
export const agentItem = (entry: AgentEntry): AgentItem => ({ label: entry.name, description: entry.installed?.version ?? t("Custom"), icon: entry.profile ? "sparkle" : "hubot", id: entry.id });

/** The chat participants of extensions, as choices beside the agents. */
const participantItems = (): AgentItem[] =>
  participants.peek().map(({ id, title, description, from }, index) => ({ label: title, description: from, detail: description || undefined, icon: "comment-discussion", id: agentOfParticipant(id), ...(index === 0 ? { separator: t("From extensions") } : {}) }));

/** Lets the user choose an agent that can be started. Undefined if they do not, or go to the page instead. */
async function chooseAgent(placeholder: string, canSkip: boolean, others: readonly AgentItem[] = []): Promise<string | undefined> {
  const { catalog } = agentHost();
  const ready = catalog.ready.peek();
  if (!ready.length && !others.length) {
    openAgentsPage();
    return undefined;
  }
  if (canSkip && ready.length === 1 && !others.length) return ready[0].id;
  const items: AgentItem[] = [...ready.map(agentItem), ...others];
  items.push({ label: t("Manage Agents…"), icon: "gear", separator: "" });
  const picked = await quickInput.pick(items, { placeholder, keepOrder: true });
  if (picked && picked.id === undefined) openAgentsPage();
  return picked?.id;
}

export async function newThread(agentId?: string): Promise<AgentSession | undefined> {
  const folder = await chooseFolder();
  if (!folder) return undefined;
  const id = agentId ?? (await chooseAgent(t("Select an agent for the new thread"), true, participantItems()));
  if (!id) return undefined;
  const thread = agentHost().create(id, folder);
  showThread(thread);
  // Its models and modes are known only once it runs.
  void thread.start();
  return thread;
}

/** Goes on with a session the agent has kept itself, such as one from its own command line. */
export async function resumeFromAgent(): Promise<void> {
  const folder = await chooseFolder();
  if (!folder) return;
  const id = await chooseAgent(t("Select the agent whose session to resume"), true);
  if (!id) return;
  const host = agentHost();
  const name = host.catalog.entry(id)?.name ?? id;
  const loading = host.listSessions(id, folder);
  let failed = false;
  const picked = await quickInput.pick(
    loading.then(
      (sessions) => (sessions ?? []).map((session) => ({ label: session.title || t("Untitled"), description: session.updatedAt ? new Date(session.updatedAt).toLocaleString() : undefined, session })),
      (error: unknown) => {
        failed = true;
        notifications.error(errorMessage(error));
        return [];
      },
    ),
    { placeholder: t("Sessions of {0} in {1}", name, basename(folder)), matchOnDescription: true, keepOrder: true },
  );
  if (!picked) {
    if (!failed && !(await loading)?.length) notifications.info(t("{0} has no sessions to resume in this folder.", name));
    return;
  }
  const thread = host.create(id, folder, picked.session);
  showThread(thread);
  void thread.start();
}

/** Back to the list, if this thread is shown. */
export function closeThread(thread: AgentSession): void {
  if (shownId.peek() === thread.id) shownId.value = undefined;
}

export async function renameThread(thread: AgentSession): Promise<void> {
  const title = await quickInput.input({ prompt: t("Name of the thread"), value: thread.title.peek() });
  if (title?.trim()) thread.setTitle(title.trim());
}

// ---- Links and paths in what an agent says ----

/** Where to open a file that an agent names: beside the Harness if there is a place, so that it does not cover it. */
export function groupForFiles(): EditorGroup | undefined {
  const shows = (group: EditorGroup) => group.active.peek()?.input.id === HARNESS_PAGE_ID;
  return shows(editors.activeGroup.peek()) ? editors.groups.peek().find((group) => !shows(group)) : undefined;
}

/** Opens a file, at a line, or at a page or a time in seconds if one is given. */
export async function openPath(path: string, line?: number, { page, time }: { page?: number; time?: number } = {}): Promise<void> {
  try {
    const selection = line === undefined ? undefined : { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 };
    const group = groupForFiles();
    const { input } = await editors.openFile(path, { preview: true, ...(group ? { group } : {}), ...(selection ? { selection } : {}) });
    if (page !== undefined && input.kind === "custom") input.showPage?.(page);
    if (time !== undefined && input.kind === "custom") input.showTime?.(time);
  } catch (error) {
    notifications.error(t("Cannot open {0}: {1}", path, errorMessage(error)));
  }
}

export async function openLink(href: string, thread: AgentSession): Promise<void> {
  if (/^(https?|mailto):/i.test(href)) {
    // The text of a link can say something else than where it goes.
    if (await confirm(`Open this link from ${thread.agentName}?\n\n${href}`, "Open", "info")) await openUrl(href).catch((error) => notifications.error(errorMessage(error)));
    return;
  }
  const file = fileOfLink(href);
  if (file) await openPath(resolvePath(thread.folder, file.path), file.line, file);
}

// ---- Agents ----

/** Set by the contribution, which knows the page. */
let openPage: () => void = () => undefined;
export function setAgentsPage(open: () => void): void {
  openPage = open;
}
export function openAgentsPage(): void {
  openPage();
}

/** Why the last installation of an agent failed, by its id. */
export const installErrors = signal<ReadonlyMap<string, { message: string; advice?: string }>>(new Map());

function setInstallError(id: string, error: { message: string; advice?: string } | undefined): void {
  const next = new Map(installErrors.peek());
  if (error) next.set(id, error);
  else next.delete(id);
  installErrors.value = next;
}

export async function installAgent(id: string): Promise<void> {
  const { catalog } = agentHost();
  const name = catalog.entry(id)?.name ?? id;
  const log = (line: string) => output(name).appendLine(line);
  setInstallError(id, undefined);
  announce(t("Installing {0}", name), { about: "agents" });
  try {
    try {
      await catalog.install(id, false, log);
    } catch (error) {
      if (!isPlatformError(error, "ENOCHECKSUM")) throw error;
      if (!(await confirm(`${sentence(errorMessage(error))} So ${product.name} cannot verify that what ${name} consists of is what its publishers released.\n\nInstall it anyway?`, "Install Anyway"))) return;
      await catalog.install(id, true, log);
    }
    announce(t("Installed {0}", name), { about: "agents" });
  } catch (error) {
    setInstallError(id, installProblem(error));
  }
}

export async function removeAgent(id: string): Promise<void> {
  const host = agentHost();
  const name = host.catalog.entry(id)?.name ?? id;
  const running = host.threads.peek().filter((thread) => thread.agentId === id && !["stopped", "error"].includes(thread.status.peek()));
  const stops = running.length ? ` ${plural(running.length, "The thread that uses it will be stopped.", "The {0} threads that use it will be stopped.")}` : "";
  const text = `${t("Remove {0}?", name)}${stops}\n\n${t("Your threads stay readable. The agent's own settings and sign-in are not touched.")}`;
  if (!(await confirm(text, "Remove"))) return;
  for (const thread of running) thread.stop();
  setInstallError(id, undefined);
  try {
    await host.catalog.remove(id);
    announce(t("Removed {0}", name), { about: "agents" });
  } catch (error) {
    setInstallError(id, installProblem(error));
  }
}

/** An agent of the registry that this computer can have, or a newer version of one that it has. */
export async function chooseToInstall(): Promise<void> {
  const { catalog } = agentHost();
  openAgentsPage();
  await catalog.loadRegistry(false).catch(() => undefined);
  const items = catalog.entries.peek().flatMap((entry) => {
    const { id, name, installed, registry, update, setting } = entry;
    if (setting?.command !== undefined || !registry?.source || (installed && !update)) return [];
    return [{ label: name, description: update ? `${installed?.version} → ${update}` : registry.version, detail: entry.description, id }];
  });
  if (!items.length) return void notifications.info(t("There is no agent to install or update."));
  const picked = await quickInput.pick(items, { placeholder: t("Choose an agent to install or update") });
  if (picked) await installAgent(picked.id);
}

export async function chooseToRemove(): Promise<void> {
  const items = agentHost().catalog.entries.peek().flatMap((entry) => {
    const custom = entry.setting?.command !== undefined;
    return custom || entry.installed ? [{ label: entry.name, description: custom ? t("Custom") : entry.installed!.version, id: entry.id, custom }] : [];
  });
  if (!items.length) return void notifications.info(t("No agent is installed."));
  const picked = await quickInput.pick(items, { placeholder: t("Choose an agent to remove") });
  if (picked) await (picked.custom ? removeCustomAgent(picked.id) : removeAgent(picked.id));
}

export async function chooseMethod(name: string, methods: readonly AuthMethod[]): Promise<AuthMethod | undefined> {
  if (methods.length < 2) return methods[0];
  const items = methods.map((method) => ({ label: method.name, detail: method.description, description: method.type === "terminal" ? t("In the terminal") : undefined, icon: method.type === "terminal" ? "terminal" : "account", method }));
  return (await quickInput.pick(items, { placeholder: t("How to sign in to {0}", name), keepOrder: true }))?.method;
}

/** Signs in to an agent without a thread. */
export async function signInToAgent(agentId?: string): Promise<void> {
  const id = agentId ?? (await chooseAgent(t("Select the agent to sign in to"), false));
  if (!id) return;
  const host = agentHost();
  const name = host.catalog.entry(id)?.name ?? id;
  const folder = workspaceFolders.peek()[0]?.path ?? product.paths.homeDir ?? product.paths.dataDir;
  const done = notifications.status(t("Starting {0}…", name));
  try {
    const signedIn = await host.signIn(id, folder, (methods) => {
      done();
      if (!methods.length) throw new Error(t("{0} offers no way to sign in from here. Use its own command.", name));
      return chooseMethod(name, methods);
    });
    if (signedIn) notifications.info(t("{0} is signed in.", name));
  } catch (error) {
    notifications.error(errorMessage(error));
  } finally {
    done();
  }
}

/** Adds an agent that is not in the registry to the user's settings. */
export async function addCustomAgent(): Promise<void> {
  const servers = settingValue<Record<string, unknown>>(SERVERS_SETTING, {});
  const name = (await quickInput.input({ title: t("Add Custom Agent (1/2)"), prompt: t("Its name"), validate: (value) => (value.trim() ? undefined : t("Enter a name.")) }))?.trim();
  if (!name) return;
  const line = await quickInput.input({
    title: t("Add Custom Agent (2/2)"),
    prompt: t("The command that starts it as an ACP agent on standard input and output"),
    placeholder: "my-agent --acp",
    validate: (value) => (splitCommandLine(value).length ? undefined : t("Enter a command.")),
  });
  if (line === undefined) return;
  const [command, ...args] = splitCommandLine(line);
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "agent";
  const taken = new Set([...Object.keys(servers), ...agentHost().catalog.entries.peek().map((entry) => entry.id)]);
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  await configuration
    .update(SERVERS_SETTING, { ...servers, [id]: { name, command, args } }, "user")
    .catch((error) => notifications.error(t("Cannot change your settings: {0}", errorMessage(error))));
}

export async function removeCustomAgent(id: string): Promise<void> {
  const { [id]: entry, ...rest } = settingValue<Record<string, { name?: string }>>(SERVERS_SETTING, {});
  if (!entry || !(await confirm(`Remove ${entry.name ?? id} from your settings?`, "Remove"))) return;
  await configuration.update(SERVERS_SETTING, rest, "user").catch((error) => notifications.error(t("Cannot change your settings: {0}", errorMessage(error))));
}
