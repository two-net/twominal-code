// Agents (SRS ACP-1 to ACP-18): the view, the page, the settings and the
// commands. The sessions themselves are in src/agent-host.

import { h } from "preact";
import { effect } from "@preact/signals";
import { MenuId, MenuRegistry } from "monaco-editor/platform/actions/common/actions";
import { ContextKeyExpr } from "monaco-editor/platform/contextkey/common/contextkey";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { errorMessage, onAgentsChanged } from "../../platform/ipc";
import { PERMISSION_MODES } from "../../agent-host/permissions";
import type { AgentSession } from "../../agent-host/session";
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
import { acceptAssist, discardAssist, startAssistViews } from "./assist/AssistBox";
import { ASSIST_AGENT_SETTING, startInlineAssist } from "./assist/inlineAssist";
import { addCustomAgent, agentHost, AGENTS_VIEW_ID, agentsLocation, confirm, forgetToolServers, LOCATION_SETTING, newThread, openAgentsPage, renameThread, resumeFromAgent, SERVERS_SETTING, setAgentsPage, showThread, shownThread, signInToAgent, stepThread, switchThread, waitingCount } from "./agentsService";
import { composerFocus } from "./Composer";
import { activeFileAttachment, attach, pathAttachments, selectionAttachment, terminalAttachment, type Attachment } from "./context";
import { startFollowing, toggleFollow } from "./follow";
import { NOTIFICATIONS_SETTING, startNotifying } from "./notify";
import { activeReview, startEditorReview } from "./review/editorReview";
import { ReviewPage } from "./review/ReviewPage";
import { deleteThread, discardWorktree, mergeWorktree, useNewWorktree, watchWorktrees } from "./worktree";
import { repositoryFor } from "../scm/scmService";
import { accept, acceptAll, lastTurn, openChange, openReview, pageFocus, redoTurn, reject, rejectAll, REVIEW_PAGE_ID, setReviewPage, threadsWithChanges, undoTurn } from "./review/reviewService";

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
    key: NOTIFICATIONS_SETTING,
    type: "string",
    enum: ["all", "app", "off"],
    enumDescriptions: ["In the window, and through the system while you are in another program.", "Only in the window.", "Not at all."],
    default: "all",
    description: "How to say that a thread you do not look at is done, has failed or needs your permission.",
    category: "Agents",
  },
  {
    key: ASSIST_AGENT_SETTING,
    type: "string",
    default: "",
    description: "The agent that does inline assist, by its id. The box in the editor sets it. Empty for the one you used last.",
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

const reviewInput = (): CustomInput => ({ kind: "custom", id: REVIEW_PAGE_ID, title: "Review Changes", icon: "diff-multiple", render: () => h(ReviewPage, {}) });
registerCustomEditor(REVIEW_PAGE_ID, reviewInput);
setReviewPage(reviewInput);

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
  command("newThreadInWorktree", "New Thread in a Worktree...", async () => {
    const thread = await newThread();
    if (!thread) return;
    if (repositoryFor(thread.home)) await useNewWorktree(thread);
    else notifications.info("A worktree needs a Git repository, and this folder is in none.");
  });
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
  command("toggleFollow", "Follow the Agent in the Editor", toggleFollow, "twominal.agents.threadShown");
  command("stop", "Stop the Turn", () => shownThread.peek()?.cancel(), "twominal.agents.threadShown");
  command("deleteThread", "Delete Thread...", () => shownThread.peek() && deleteThread(shownThread.peek()!), "twominal.agents.threadShown");
  command("mergeWorktree", "Merge Worktree Back...", () => shownThread.peek() && mergeWorktree(shownThread.peek()!), "twominal.agents.inWorktree");
  command("discardWorktree", "Discard Worktree...", () => shownThread.peek() && discardWorktree(shownThread.peek()!), "twominal.agents.inWorktree");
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

/** Adding to the message of the shown thread, or of a new one (AP-3). */
function registerContextCommands(): void {
  const add = async (items: readonly Attachment[], nothing: string) => {
    if (!items.length) return void notifications.info(nothing);
    const thread = shownThread.peek() ?? (await newThread());
    if (!thread) return;
    attach(thread, items);
    showThread(thread);
    // The view may only now come to the screen.
    requestAnimationFrame(() => composerFocus.value++);
  };
  const list = (item: Attachment | undefined) => (item ? [item] : []);
  const command = (id: string, title: string, run: (arg?: unknown) => unknown, f1 = true) => registerCommand({ id: `twominal.agents.${id}`, title, category: CATEGORY, f1, run });
  command("addSelection", "Add Selection to Thread", () => add(list(selectionAttachment() ?? activeFileAttachment()), "There is nothing to add: no file is open."));
  command("addFile", "Add File to Thread", async (path) => add(typeof path === "string" ? await pathAttachments([path]) : list(activeFileAttachment()), "There is nothing to add: no file is open."));
  command("addTerminal", "Add Terminal Output to Thread", () => add(list(terminalAttachment()), "There is nothing to add: no terminal shows any output."));
  MenuRegistry.appendMenuItem(MenuId.EditorContext, { command: { id: "twominal.agents.addSelection", title: "Add Selection to Thread" }, when: ContextKeyExpr.deserialize("editorHasSelection"), group: "1_agents" });
  MenuRegistry.appendMenuItem(MenuId.EditorContext, { command: { id: "twominal.agents.addFile", title: "Add File to Thread" }, when: ContextKeyExpr.deserialize("!editorHasSelection"), group: "1_agents" });
}

/** Accepting, rejecting and undoing what agents changed (AP-4, AP-5). */
function registerReviewCommands(): void {
  const command = (id: string, title: string, run: () => unknown, precondition?: string) => registerCommand({ id: `twominal.agents.${id}`, title, category: CATEGORY, run, ...(precondition ? { precondition } : {}) });
  const inChange = "twominal.agents.cursorInChange";
  const inEditor = "twominal.agents.changesInEditor";
  const anywhere = "twominal.agents.changesToReview";
  /** What the cursor or the keyboard is on: in the editor, or on the review page. */
  const here = () => {
    const page = pageFocus.peek();
    if (page) return page;
    const review = activeReview();
    return review && { thread: review.thread, path: review.path, hunk: review.current() };
  };
  const onChange = (act: typeof accept) => () => {
    const target = here();
    return target?.hunk && act(target.thread, target.path, target.hunk);
  };
  const onFile = (act: typeof accept) => () => {
    const target = here();
    return target && act(target.thread, target.path);
  };
  const go = (step: 1 | -1) => () => {
    const review = activeReview();
    if (review) return review.go(step);
    const thread = threadsWithChanges.peek()[0];
    const file = thread?.transcript.changes.files.peek().at(step > 0 ? 0 : -1);
    return file && openChange(thread, file.path, step > 0 ? "first" : "last");
  };
  const onThread = (act: (thread: AgentSession) => unknown) => () => {
    const thread = threadsWithChanges.peek()[0];
    return thread && act(thread);
  };
  const onTurn = (undone: boolean, act: typeof undoTurn) => () => {
    const thread = shownThread.peek();
    const turn = thread && lastTurn(thread, undone);
    if (turn) return act(thread, turn);
    notifications.info(undone ? "No turn of this thread is undone." : "No turn of this thread changed files.");
  };
  command("reviewChanges", "Review Changes", onThread((thread) => openReview(thread)), anywhere);
  command("nextChange", "Go to Next Change", go(1), anywhere);
  command("previousChange", "Go to Previous Change", go(-1), anywhere);
  command("acceptChange", "Accept Change", onChange(accept), inChange);
  command("rejectChange", "Reject Change", onChange(reject), inChange);
  command("acceptFile", "Accept All Changes in File", onFile(accept), inEditor);
  command("rejectFile", "Reject All Changes in File", onFile(reject), inEditor);
  command("acceptAll", "Accept All Changes", onThread(acceptAll), anywhere);
  command("rejectAll", "Reject All Changes", onThread(rejectAll), anywhere);
  command("undoTurn", "Undo the Last Turn's Changes", onTurn(false, undoTurn), "twominal.agents.threadShown");
  command("redoTurn", "Redo the Last Undone Turn", onTurn(true, redoTurn), "twominal.agents.threadShown");
}

/** Changing the text at the cursor with an agent (AP-8). */
function registerAssistCommands(): void {
  const command = (id: string, title: string, run: () => unknown, precondition?: string) => registerCommand({ id: `twominal.inlineAssist.${id}`, title, category: "Inline Assist", run, ...(precondition ? { precondition } : {}) });
  command("start", "Change the Selection or the Text at the Cursor...", startInlineAssist);
  command("accept", "Accept the Proposal", acceptAssist, "twominal.inlineAssist.proposed");
  command("discard", "Stop, or Close Without Changes", discardAssist, "twominal.inlineAssist.open");
  MenuRegistry.appendMenuItem(MenuId.EditorContext, { command: { id: "twominal.inlineAssist.start", title: "Inline Assist..." }, when: ContextKeyExpr.deserialize("!editorReadonly"), group: "1_agents", order: -1 });
}

export function startAgents(): void {
  registerCommands();
  registerAssistCommands();
  registerReviewCommands();
  registerContextCommands();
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
  const inWorktree = createContextKey("twominal.agents.inWorktree", false);
  effect(() => inWorktree.set(shownThread.value?.worktree.value !== undefined));
  effect(() => waits.set(waitingCount.value > 0));
  const changes = createContextKey("twominal.agents.changesToReview", false);
  effect(() => changes.set(threadsWithChanges.value.length > 0));
  startEditorReview();
  startAssistViews();
  watchWorktrees();
  startFollowing();
  startNotifying();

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
