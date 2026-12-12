// Agents (SRS ACP-1 to ACP-18): the view, the page, the settings and the
// commands. The sessions themselves are in src/agent-host.

import { h } from "preact";
import { effect } from "@preact/signals";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { errorMessage, onAgentsChanged } from "../../platform/ipc";
import { PERMISSION_MODES } from "../../agent-host/permissions";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { editors, registerCustomEditor, type CustomInput } from "../editor/editors";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { quickInput } from "../quickinput/quickinput";
import { registerFlushParticipant, registerLeaveParticipant } from "../session/session";
import { registerViewContainer } from "../views/views";
import { onDidFilesChange } from "../workspace";
import { AgentsActions, AgentsView } from "./AgentsView";
import { AgentsPage } from "./AgentsPage";
import { addCustomAgent, agentHost, AGENTS_VIEW_ID, agentsLocation, confirm, deleteThread, forgetToolServers, LOCATION_SETTING, newThread, openAgentsPage, renameThread, resumeFromAgent, SERVERS_SETTING, setAgentsPage, showThread, shownThread, signInToAgent, stepThread, switchThread, waitingCount } from "./agentsService";

const PAGE_ID = "twominal.editor.agents";
const CATEGORY = "Agents";

registerSettings([
  {
    key: LOCATION_SETTING,
    type: "string",
    enum: ["secondarySideBar", "sideBar", "panel"],
    enumDescriptions: ["In the secondary side bar, opposite the primary one.", "In the primary side bar, with the Explorer and the others.", "In the panel, with the terminal."],
    default: "secondarySideBar",
    description: "Where the Agents view is docked.",
    category: "Agents",
  },
  {
    key: SERVERS_SETTING,
    type: "object",
    default: {},
    // A project must not be able to name a program to run.
    scope: "application",
    description:
      'Your own agents, by id: `{ "my-agent": { "name": "My Agent", "command": "my-agent", "args": ["--acp"], "env": {}, "askMode": "ask" } }`. `askMode` is the id of the agent\'s mode in which it asks before it acts. Without a `command`, an entry adds `args` and `env` to the agent of the registry with this id. Values may use `${env:NAME}`.',
    category: "Agents",
  },
]);

const pageInput = (): CustomInput => ({ kind: "custom", id: PAGE_ID, title: "Agents", icon: "hubot", render: () => h(AgentsPage, {}) });
registerCustomEditor(PAGE_ID, pageInput);
setAgentsPage(() => editors.openInput(pageInput(), { preview: false }));

/** Answers what the shown thread asks, or the only thread that asks something. */
function answer(type: "once" | "turn" | "reject"): void {
  const thread = shownThread.peek();
  const request = thread?.pending.peek()[0];
  // Only what can be seen is answered with a key, and a question of the agent's own has its own answers.
  if (!request || !document.querySelector(`[data-permission="${request.id}"]`) || (request.turnLabel === undefined && type !== "reject")) {
    focusPermission();
    return;
  }
  request.answer({ type });
}

function focusPermission(): void {
  const asking = shownThread.peek()?.pending.peek().length ? shownThread.peek() : agentHost().threads.peek().find((thread) => thread.pending.peek().length);
  if (!asking) {
    notifications.info("No agent is asking for something.");
    return;
  }
  showThread(asking, false);
  requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-permission] .agent-permission-actions button")?.focus());
}

function registerCommands(): void {
  const command = (id: string, title: string, run: (arg?: unknown) => unknown, precondition?: string) => registerCommand({ id: `twominal.agents.${id}`, title, category: CATEGORY, run, ...(precondition ? { precondition } : {}) });
  command("newThread", "New Thread", () => newThread());
  command("showThreads", "Show All Threads", () => showThread(undefined));
  command("switchThread", "Switch Thread...", switchThread);
  command("nextThread", "Next Thread", () => stepThread(1));
  command("previousThread", "Previous Thread", () => stepThread(-1));
  command("renameThread", "Rename Thread...", () => shownThread.peek() && renameThread(shownThread.peek()!), "twominal.agents.threadShown");
  command("manage", "Manage Agents", openAgentsPage);
  command("resume", "Resume Session From Agent...", resumeFromAgent);
  command("signIn", "Sign In to an Agent...", () => signInToAgent());
  command("addCustom", "Add Custom Agent...", addCustomAgent);
  command("resetToolServers", "Ask Again About This Workspace's Tool Servers", forgetToolServers);
  command("stop", "Stop the Turn", () => shownThread.peek()?.cancel(), "twominal.agents.threadShown");
  command("deleteThread", "Delete Thread...", () => shownThread.peek() && deleteThread(shownThread.peek()!), "twominal.agents.threadShown");
  command("focusPermission", "Go to the Permission Request", focusPermission, "twominal.agents.permissionWaits");
  command("allowOnce", "Allow Once", () => answer("once"), "twominal.agents.permissionWaits");
  command("allowForTurn", "Allow for This Turn", () => answer("turn"), "twominal.agents.permissionWaits");
  command("reject", "Reject", () => answer("reject"), "twominal.agents.permissionWaits");
  command(
    "setMode",
    "Set Permission Mode...",
    async (mode) => {
      const thread = shownThread.peek();
      // A key binding can name the mode: "args": "acceptEdits".
      const named = PERMISSION_MODES.find(({ id }) => id === mode);
      if (named) return thread?.setMode(named.id);
      const picked = await quickInput.pick(
        PERMISSION_MODES.map(({ id, label, description }) => ({ label, description, mode: id })),
        { placeholder: "What this thread may do without asking", keepOrder: true },
      );
      if (picked) thread?.setMode(picked.mode);
    },
    "twominal.agents.threadShown",
  );
}

export function startAgents(): void {
  registerCommands();
  registerViewContainer({
    id: AGENTS_VIEW_ID,
    title: "Agents",
    icon: "hubot",
    order: 5,
    location: agentsLocation,
    render: () => h(AgentsView, {}),
    actions: () => h(AgentsActions, {}),
    badge: () => waitingCount.value,
    badgeLabel: (count) => (count === 1 ? "1 thread needs your permission" : `${count} threads need your permission`),
  });
  const { catalog } = agentHost();
  const readSettings = () => catalog.setSettings(settingValue(SERVERS_SETTING, {}));
  readSettings();
  configuration.onDidChange((e) => {
    if (e.keys.some((key) => key === SERVERS_SETTING || key.startsWith(`${SERVERS_SETTING}.`))) readSettings();
  });

  const shown = createContextKey("twominal.agents.threadShown", false);
  const waits = createContextKey("twominal.agents.permissionWaits", false);
  effect(() => shown.set(shownThread.value !== undefined));
  effect(() => waits.set(waitingCount.value > 0));

  textFiles.onDidSave(({ file }) => {
    if (file.path) agentHost().saved(file.path, file.model.getValue(monaco.editor.EndOfLinePreference.LF), file.model.getEOL() === "\r\n");
  });
  onDidFilesChange((changes) => agentHost().filesChanged(changes.map((change) => change.path)));

  registerFlushParticipant(() => agentHost().flush());
  registerLeaveParticipant({
    async confirm(reason) {
      const busy = agentHost().busy.peek();
      if (busy.length) {
        const who = busy.length === 1 ? `${busy[0].agentName} is still working on “${busy[0].title.peek() || "New Thread"}”.` : `${busy.length} agents are still working.`;
        const button = reason === "quit" ? "Stop and Quit" : reason === "close" ? "Stop and Close" : "Stop and Go On";
        if (!(await confirm(`${who}\n\nThe threads are kept, and you can go on with them later.`, button))) return false;
      }
      return () => agentHost().stop();
    },
  });
}

/** Reads the threads and the installed agents; the window is usable before. */
export async function loadAgents(): Promise<void> {
  const host = agentHost();
  try {
    await onAgentsChanged(() => void host.catalog.loadInstalled().catch((error) => mainLog.error(`Cannot read the installed agents: ${errorMessage(error)}`)));
    await host.start();
  } catch (error) {
    mainLog.error(`Cannot read the agents: ${errorMessage(error)}`);
  }
}
