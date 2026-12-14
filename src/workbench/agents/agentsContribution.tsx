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
import type { ConfigOption } from "../../agent-host/protocol/types";
import type { AgentSession } from "../../agent-host/session";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { editors, registerCustomEditor, type CustomInput } from "../editor/editors";
import { registerDefaultKeybindings } from "../keybindings/defaults";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { quickInput } from "../quickinput/quickinput";
import { registerFlushParticipant, registerLeaveParticipant } from "../session/session";
import { workspaceTrusted } from "../trust/trust";
import { focusedPaths } from "../ui/focusedPaths";
import { registerViewContainer } from "../views/views";
import { onDidFilesChange } from "../workspace";
import { AgentsActions, AgentsView } from "./AgentsView";
import { AgentsPage, loadRegistry } from "./AgentsPage";
import { chooseAnswerAction } from "./AnswerBar";
import { acceptAssist, discardAssist, startAssistViews } from "./assist/AssistBox";
import { ASSIST_AGENT_SETTING, startInlineAssist } from "./assist/inlineAssist";
import { addCustomAgent, agentHost, AGENTS_VIEW_ID, agentsLocation, chooseToInstall, chooseToRemove, confirm, currentThread, forgetApprovals, LOCATION_SETTING, newThread, openAgentsPage, openSideRecord, renameThread, resumeFromAgent, SERVERS_SETTING, setAgentsPage, showThread, signInToAgent, stepThread, surface, switchThread, waitingCount } from "./agentsService";
import { registerChatCommands } from "./chatCommands";
import { focusComposer } from "./Composer";
import { activeFileAttachment, attach, pathAttachments, selectionAttachment, terminalAttachment, type Attachment } from "./context";
import { chooseTools, TOOLS_OFF_SETTING, TOOLS_SETTING } from "./extensionAi";
import { startFollowing, toggleFollow } from "./follow";
import { startHarnessPage } from "./harness/harnessContribution";
import { openAsLane, reveal } from "./harness/harnessService";
import { deleteHandoff, resumeFromHandoff, saveHandoff } from "./harness/laneWork";
import { answerShown, focusCard } from "./PermissionCard";
import { NOTIFICATIONS_SETTING, startNotifying } from "./notify";
import { activeReview, startEditorReview } from "./review/editorReview";
import { ReviewPage } from "./review/ReviewPage";
import { hasBegun, togglePlan } from "./ThreadParts";
import { onThread } from "./threadRows";
import { stepTranscript } from "./TranscriptView";
import { followTrust } from "./untrusted";
import { deleteThread, discardWorktree, mergeWorktree, openWorktreeTerminal, useNewWorktree, watchWorktrees } from "./worktree";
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
  { key: "chat.fontSize", type: "number", default: 13, minimum: 6, maximum: 100, description: "Controls the font size in pixels of what is written in threads.", category: "Agents" },
  { key: "chat.editor.fontSize", type: "number", default: 12, minimum: 6, maximum: 100, description: "Controls the font size in pixels of code, commands and outputs in threads.", category: "Agents" },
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
    key: TOOLS_SETTING,
    type: "boolean",
    default: true,
    description: "Whether agents in threads are offered the tools and tool servers (MCP) of your extensions. An agent asks before it uses one, as for everything else. One that runs keeps the tool servers that it began with.",
    category: "Agents",
  },
  {
    key: TOOLS_OFF_SETTING,
    type: "array",
    default: [],
    description: "The tools of extensions that agents are not offered, by name. The command “Choose the Tools of Extensions...” sets it.",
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

/** Answers what the thread asks that the user works with. If it asks nothing, goes to one that does. */
function answer(type: "once" | "turn" | "reject"): void {
  const thread = currentThread.peek();
  if (!thread || !answerShown(thread, type)) focusPermission();
}

function focusPermission(): void {
  const { harness, threads } = agentHost();
  const lanes = surface.peek() === "harness" ? harness.lanes.peek().map((lane) => lane.thread) : [];
  const asking = [currentThread.peek(), ...lanes, ...threads.peek()].find((thread) => thread?.pending.peek().length);
  if (!asking) {
    notifications.info("No agent is asking for something.");
    return;
  }
  reveal(asking, false);
  // Opening a page gives the focus to its message box first.
  requestAnimationFrame(() => requestAnimationFrame(() => focusCard(asking)));
}

/** Lets the user choose a model, an effort or whatever else the agent of a thread offers. */
async function chooseOption(thread: AgentSession): Promise<void> {
  const options = thread.choices.peek();
  if (!options.length) return void notifications.info(`${thread.agentName} has no options to choose${thread.status.peek() === "stopped" ? " while it does not run" : ""}.`);
  const shown = (option: ConfigOption) => (option.type === "boolean" ? (option.value ? "On" : "Off") : (option.values.find((value) => value.value === option.value)?.name ?? option.value));
  const option = options.length === 1 ? options[0] : (await quickInput.pick(options.map((one) => ({ label: one.name, description: shown(one), detail: one.description, option: one })), { placeholder: `Options of ${thread.agentName}`, keepOrder: true }))?.option;
  if (!option) return;
  const values = option.type === "boolean" ? [{ label: "On", value: true }, { label: "Off", value: false }] : option.values.map((value) => ({ label: value.name, detail: value.description, value: value.value }));
  const picked = await quickInput.pick(values.map((value) => ({ ...value, ...(value.value === option.value ? { description: "Now" } : {}) })), { placeholder: option.name, keepOrder: true });
  if (picked) await thread.setOption(option, picked.value).catch((error) => notifications.error(`${thread.agentName} did not change “${option.name}”: ${errorMessage(error)}`));
}

function registerCommands(): void {
  const command = (id: string, title: string, run: (arg?: unknown) => unknown, precondition?: string, userOnly = false) => registerCommand({ id: `twominal.agents.${id}`, title, category: CATEGORY, run, ...(precondition ? { precondition } : {}), ...(userOnly ? { userOnly } : {}) });
  // In the list of threads, the one of the focused row.
  const thread = "twominal.agents.threadShown || twominal.agents.threadFocused";
  const worktree = "twominal.agents.inWorktree || twominal.agents.threadFocused";
  command("newThread", "New Thread", () => newThread());
  command("openThread", "Open Thread", onThread((one) => showThread(one)), "twominal.agents.threadFocused");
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
  command("renameThread", "Rename Thread...", onThread(renameThread), thread);
  command("manage", "Manage Agents", openAgentsPage);
  command("resume", "Resume Session From Agent...", resumeFromAgent);
  command("signIn", "Sign In to an Agent...", () => signInToAgent());
  command("addCustom", "Add Custom Agent...", addCustomAgent);
  command("chooseTools", "Choose the Tools of Extensions...", chooseTools);
  command("resetToolServers", "Ask Again About This Workspace's Tool Servers", forgetApprovals);
  command("openSideRecord", "Open the Record of Inline Assist and Extensions' Requests", openSideRecord);
  command("toggleFollow", "Follow the Agent in the Editor", toggleFollow, "twominal.agents.threadShown");
  command("stop", "Stop the Turn or the Wait", () => currentThread.peek() && agentHost().halt(currentThread.peek()!), "twominal.agents.threadShown");
  command("deleteThread", "Delete Thread...", onThread(deleteThread), thread);
  command("openAsLane", "Open the Thread as a Lane in the Harness", onThread(openAsLane), thread);
  command("saveHandoff", "Save a Handoff", onThread(saveHandoff), thread);
  command("stopAgent", "Stop the Agent of the Thread", onThread((one) => one.stop()), thread);
  command("restart", "Restart the Agent of the Thread", onThread((one) => one.restart()), thread);
  command("sendQueue", "Send the Waiting Messages Now", onThread((one) => one.queue.items.peek().length && one.resumeQueue()), thread);
  command("togglePlan", "Show or Hide the Plan", onThread(togglePlan), thread);
  command("chooseAnswerAction", "Choose What to Do With the Answer...", onThread(chooseAnswerAction), thread);
  command("moveToWorktree", "Move the Thread to a New Worktree...", onThread((one) => {
    if (hasBegun(one)) notifications.info("This thread has begun. It stays where it works.");
    else if (!repositoryFor(one.home)) notifications.info("A worktree needs a Git repository, and this folder is in none.");
    else return useNewWorktree(one);
  }), thread);
  command("openWorktreeTerminal", "Open Terminal in Worktree", onThread((one) => one.worktree.peek() && openWorktreeTerminal(one)), worktree);
  command("install", "Install or Update an Agent...", chooseToInstall);
  command("remove", "Remove an Agent...", chooseToRemove);
  command("refreshRegistry", "Look for New Agents and Versions", () => loadRegistry(true));
  command("resumeFromHandoff", "Resume From a Handoff...", resumeFromHandoff);
  command("deleteHandoff", "Delete a Handoff...", deleteHandoff);
  command("openInView", "Open the Lane in the Agents View", onThread((one) => showThread(one)), thread);
  command("mergeWorktree", "Merge Worktree Back...", onThread(mergeWorktree), worktree);
  command("discardWorktree", "Discard Worktree...", onThread(discardWorktree), worktree);
  command("focusPermission", "Go to the Permission Request", focusPermission, "twominal.agents.permissionWaits");
  command("allowOnce", "Allow Once", () => answer("once"), "twominal.agents.permissionWaits", true);
  command("allowForTurn", "Allow for This Turn", () => answer("turn"), "twominal.agents.permissionWaits", true);
  command("reject", "Reject", () => answer("reject"), "twominal.agents.permissionWaits");
  command(
    "setMode",
    "Set Permission Mode...",
    async (mode) => {
      const thread = currentThread.peek();
      // A key binding can name the mode: "args": "acceptEdits".
      const named = PERMISSION_MODES.find(({ id }) => id === mode);
      if (named) return thread?.setMode(named.id);
      const picked = await quickInput.pick(
        PERMISSION_MODES.filter(({ id }) => id !== "bypass" || workspaceTrusted.peek()).map(({ id, label, description }) => ({ label, description, mode: id })),
        { placeholder: "What this thread may do without asking", keepOrder: true },
      );
      if (picked) thread?.setMode(picked.mode);
    },
    "twominal.agents.threadShown",
    true,
  );
  command("nextEntry", "Go to Next Entry of the Thread", () => stepTranscript(1), "twominal.agents.threadShown");
  command("previousEntry", "Go to Previous Entry of the Thread", () => stepTranscript(-1), "twominal.agents.threadShown");
  command("setOption", "Choose Model, Effort and Other Options...", () => currentThread.peek() && chooseOption(currentThread.peek()!), "twominal.agents.threadShown");
}

// What the list of threads always had.
const registerThreadKeys = () =>
  registerDefaultKeybindings([
    { command: "twominal.agents.renameThread", key: "f2", when: "twominal.agents.threadFocused" },
    { command: "twominal.agents.deleteThread", key: "delete", when: "twominal.agents.threadFocused" },
    { command: "twominal.agents.deleteThread", key: { mac: "cmd+backspace" }, when: "twominal.agents.threadFocused" },
  ]);

/** Adding to the message of the thread that the user works with, or of a new one (AP-3). */
function registerContextCommands(): void {
  const add = async (items: readonly Attachment[], nothing: string) => {
    if (!items.length) return void notifications.info(nothing);
    const thread = currentThread.peek() ?? (await newThread());
    if (!thread) return;
    attach(thread, items);
    if (surface.peek() === "harness") return reveal(thread);
    showThread(thread);
    focusComposer("view");
  };
  const list = (item: Attachment | undefined) => (item ? [item] : []);
  const command = (id: string, title: string, run: (arg?: unknown) => unknown, f1 = true) => registerCommand({ id: `twominal.agents.${id}`, title, category: CATEGORY, f1, run });
  command("addSelection", "Add Selection to Thread", () => add(list(selectionAttachment() ?? activeFileAttachment()), "There is nothing to add: no file is open."));
  command("addFile", "Add File to Thread", async (path) => {
    const paths = typeof path === "string" ? [path] : focusedPaths();
    await add(paths.length ? await pathAttachments(paths) : list(activeFileAttachment()), "There is nothing to add: no file is open.");
  });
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
    const thread = currentThread.peek();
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
  registerThreadKeys();
  registerChatCommands();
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

  followTrust(() => agentHost().trustEnded());

  const shown = createContextKey("twominal.agents.threadShown", false);
  const waits = createContextKey("twominal.agents.permissionWaits", false);
  effect(() => shown.set(currentThread.value !== undefined));
  effect(() => {
    void configuration.version.value;
    const { style } = document.documentElement;
    style.setProperty("--chat-size", `${settingValue("chat.fontSize", 13)}px`);
    style.setProperty("--chat-size-code", `${settingValue("chat.editor.fontSize", 12)}px`);
  });
  const lanes = createContextKey("twominal.harness.hasLanes", false);
  effect(() => lanes.set(agentHost().harness.lanes.value.length > 0));
  const inWorktree = createContextKey("twominal.agents.inWorktree", false);
  effect(() => inWorktree.set(currentThread.value?.worktree.value !== undefined));
  effect(() => waits.set(waitingCount.value > 0));
  const changes = createContextKey("twominal.agents.changesToReview", false);
  effect(() => changes.set(threadsWithChanges.value.length > 0));
  startEditorReview();
  startAssistViews();
  watchWorktrees();
  startFollowing();
  startNotifying();
  startHarnessPage();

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
