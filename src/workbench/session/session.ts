// The window's session (SRS WB-16): its workspace's saved state (layout,
// editors, explorer, search inputs), hot-exit backups, and what closing the
// window or quitting the app does with unsaved files.
//
// `files.hotExit`:
// - "onExit" (default): quitting keeps unsaved files without asking; closing
//   one window asks. On Windows and Linux, closing the last one is quitting.
// - "onExitAndWindowClose": closing a window keeps them too, for the next
//   time its folder opens.
// - "off": both ask.

import { effect } from "@preact/signals";
import { listen } from "@tauri-apps/api/event";
import { getAllWindows, getCurrentWindow } from "@tauri-apps/api/window";
import { t } from "../../base/l10n";
import { isMac } from "../../base/os";
import { backups } from "../../editor-core/backups";
import { appQuit, errorMessage, quitAck, quitReply, workspaceStateRead, workspaceStateWrite } from "../../platform/ipc";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { activeEditorTick } from "../editor/activeEditor";
import { discardUnsaved, otherDocuments, unsaved } from "../editor/documents";
import { confirmSave } from "../editor/editorActions";
import { editors, type SerializedEditors } from "../editor/editors";
import { explorer } from "../explorer/explorer";
import { layout } from "../layout/layout";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { product } from "../product";
import { searchModel } from "../search/searchModel";
import { paneStates } from "../views/paneRegistry";
import { isViewContainer, panelViews } from "../views/views";

const SAVE_DELAY = 1000;
const STATE_VERSION = 1;

interface LayoutState {
  sideBarVisible: boolean;
  panelVisible: boolean;
  panelMaximized: boolean;
  sideBarWidth: number;
  panelHeight: number;
  activeViewContainer: string;
  activePanel?: string;
  auxiliaryBarVisible?: boolean;
  auxiliaryBarWidth?: number;
  activeAuxiliary?: string;
}

const SEARCH_INPUTS = [
  "pattern",
  "isRegExp",
  "isCaseSensitive",
  "isWordMatch",
  "replaceActive",
  "replaceText",
  "preserveCase",
  "includes",
  "excludes",
  "useExcludeSettings",
  "onlyOpenEditors",
  "showDetails",
] as const;
type SearchState = { [K in (typeof SEARCH_INPUTS)[number]]?: (typeof searchModel)[K]["value"] };

export interface WorkspaceState {
  version: number;
  layout?: LayoutState;
  editors?: SerializedEditors;
  explorer?: { expanded: string[] };
  search?: SearchState;
  /** Small values other parts keep per workspace; see workspaceMemento. */
  memento?: Record<string, unknown>;
}

registerSettings([
  {
    key: "files.hotExit",
    type: "string",
    enum: ["off", "onExit", "onExitAndWindowClose"],
    enumDescriptions: [
      t("Disable hot exit. A prompt will show when attempting to close a window with editors that have unsaved changes."),
      t("Hot exit will be triggered when the last window is closed on Windows/Linux or when the `workbench.action.quit` command is triggered (command palette, keybinding, menu). All windows without folders opened will be restored upon next launch."),
      t("Hot exit will be triggered when the last window is closed on Windows/Linux or when the `workbench.action.quit` command is triggered (command palette, keybinding, menu), and also for any window with a folder opened regardless of whether it's the last window."),
    ],
    default: "onExit",
    description: t("Controls whether unsaved files are remembered between sessions, allowing the save prompt when exiting the editor to be skipped."),
    scope: "application",
    category: t("Text Editor › Files"),
  },
  {
    key: "window.restoreWindows",
    type: "string",
    enum: ["preserve", "all", "folders", "one", "none"],
    enumDescriptions: [
      t("Always reopen all windows. If a folder or workspace is opened (e.g. from the command line) it opens as a new window unless it was opened before. If files are opened they will open in one of the restored windows."),
      t("Reopen all windows unless a folder, workspace or file is opened (e.g. from the command line)."),
      t("Reopen all windows that had folders or workspaces opened unless a folder, workspace or file is opened (e.g. from the command line)."),
      t("Reopen the last active window unless a folder, workspace or file is opened (e.g. from the command line)."),
      t("Never reopen a window. Unless a folder or workspace is opened (e.g. from the command line), an empty window will appear."),
    ],
    default: "all",
    description: t("Controls how windows are being reopened after starting for the first time. This setting has no effect when the application is already running. Windows with unsaved changes are always reopened."),
    category: t("Window"),
  },
]);

const memento = new Map<string, unknown>();

/** Small values kept with this workspace's state: recently run tasks, notices dismissed. */
export const workspaceMemento = {
  get<T>(key: string): T | undefined {
    return memento.get(key) as T | undefined;
  },
  set(key: string, value: unknown): void {
    if (value === undefined) memento.delete(key);
    else memento.set(key, value);
    scheduleSave();
  },
};

/** The memento from the saved state; before anything reads it. */
export function restoreMemento(state: WorkspaceState | undefined): void {
  for (const [key, value] of Object.entries(state?.memento ?? {})) memento.set(key, value);
  const views = memento.get(VIEWS_KEY);
  if (typeof views === "object" && views !== null) paneStates.value = views as typeof paneStates.value;
  // Only changes are kept: a save now, before the editors are back, would be one without them.
  const restored = paneStates.peek();
  paneStates.subscribe((states) => {
    if (states !== restored) workspaceMemento.set(VIEWS_KEY, states);
  });
}

/** What the user did with the views of extensions. */
const VIEWS_KEY = "views.state";

/** Reads this workspace's saved state; none for a first start. */
export async function loadWorkspaceState(): Promise<WorkspaceState | undefined> {
  if (!product.workspaceId) return undefined;
  try {
    const state = (await workspaceStateRead()) as WorkspaceState | null;
    return state && state.version === STATE_VERSION ? state : undefined;
  } catch (err) {
    mainLog.error(`Cannot read the workspace state: ${errorMessage(err)}`);
    return undefined;
  }
}

/** The search inputs; before the search view starts, so they do not run a search. */
export function restoreSearchInputs(state: WorkspaceState | undefined): void {
  const saved = state?.search;
  if (!saved) return;
  for (const key of SEARCH_INPUTS) {
    const value = saved[key];
    if (value !== undefined && typeof value === typeof searchModel[key].peek()) (searchModel[key] as { value: unknown }).value = value;
  }
}

/** Parts and sizes; once every view is registered, before the workbench renders. */
export function restoreLayout(state: WorkspaceState | undefined): void {
  const saved = state?.layout;
  if (!saved) return;
  const num = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback);
  layout.sideBarVisible.value = saved.sideBarVisible !== false;
  layout.sideBarWidth.value = num(saved.sideBarWidth, layout.sideBarWidth.peek());
  layout.panelHeight.value = num(saved.panelHeight, layout.panelHeight.peek());
  // That of an extension may have something to show only once its program runs.
  if (isViewContainer(saved.activeViewContainer)) layout.activeViewContainer.value = saved.activeViewContainer;
  if (saved.activePanel && (isViewContainer(saved.activePanel) || panelViews.peek().some((v) => v.id === saved.activePanel))) layout.activePanel.value = saved.activePanel;
  layout.auxiliaryBarVisible.value = saved.auxiliaryBarVisible === true;
  layout.auxiliaryBarWidth.value = num(saved.auxiliaryBarWidth, layout.auxiliaryBarWidth.peek());
  layout.activeAuxiliary.value = saved.activeAuxiliary;
  layout.panelVisible.value = saved.panelVisible === true && panelViews.peek().length > 0;
  layout.panelMaximized.value = layout.panelVisible.peek() && saved.panelMaximized === true;
}

/** Unsaved editors, then the editor layout and the explorer's folders. */
export async function restoreEditors(state: WorkspaceState | undefined): Promise<void> {
  const unsaved = await backups.restore();
  await editors.restore(state?.editors, unsaved);
  // After a crash the layout may not know yet what was changed last.
  for (const { editor } of otherDocuments.left) await editors.openSaved(editor).catch((error) => mainLog.warn(`Cannot open what was not saved: ${errorMessage(error)}`));
  // These stay for a time when their extension is there again.
  for (const { key, name } of otherDocuments.left) {
    notifications.warn(t("The unsaved changes to {0} are kept, but the extension that can show them is not there or is disabled.", name), { sticky: true, actions: [{ label: t("Discard Changes"), run: () => otherDocuments.dropLeft(key) }] });
  }
  if (state?.explorer?.expanded.length) void explorer.restoreExpanded(state.explorer.expanded).catch(() => undefined);
}

function currentState(): WorkspaceState {
  const search: SearchState = {};
  for (const key of SEARCH_INPUTS) (search as Record<string, unknown>)[key] = searchModel[key].peek();
  return {
    version: STATE_VERSION,
    layout: {
      sideBarVisible: layout.sideBarVisible.peek(),
      panelVisible: layout.panelVisible.peek(),
      panelMaximized: layout.panelMaximized.peek(),
      sideBarWidth: layout.sideBarWidth.peek(),
      panelHeight: layout.panelHeight.peek(),
      activeViewContainer: layout.activeViewContainer.peek(),
      activePanel: layout.activePanel.peek(),
      auxiliaryBarVisible: layout.auxiliaryBarVisible.peek(),
      auxiliaryBarWidth: layout.auxiliaryBarWidth.peek(),
      activeAuxiliary: layout.activeAuxiliary.peek(),
    },
    editors: editors.serialize(),
    memento: Object.fromEntries(memento),
    explorer: { expanded: explorer.expandedFolders() },
    search,
  };
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let lastSaved = "";

async function saveState(): Promise<void> {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!product.workspaceId) return;
  const text = JSON.stringify(currentState());
  if (text === lastSaved) return;
  try {
    await workspaceStateWrite(JSON.parse(text));
    lastSaved = text;
  } catch (err) {
    mainLog.error(`Cannot save the workspace state: ${errorMessage(err)}`);
  }
}

/** Saves the state a moment later. What it holds and is no signal, such as the state of an extension's page, says so when it changes. */
export function scheduleSave(): void {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveState(), SAVE_DELAY);
}

const flushParticipants: (() => Promise<void>)[] = [];

/** Adds something else to write when everything must be written. */
export function registerFlushParticipant(flush: () => Promise<void>): void {
  flushParticipants.push(flush);
}

/** Everything written now: the state, every pending backup and what others keep. */
export async function flushSession(): Promise<void> {
  await Promise.all([saveState(), backups.flush(), otherDocuments.flush(), ...flushParticipants.map((flush) => flush().catch((err) => mainLog.error(`Saving: ${errorMessage(err)}`)))]);
}

const hotExit = () => settingValue<string>("files.hotExit", "onExit");

/** The window closes, shows another workspace, or closes with the whole app and comes back with it. */
export type LeaveReason = "close" | "switch" | "quit";

/**
 * Something to settle before this window's workspace goes (an untitled
 * workspace to save, say). `confirm` asks, and returns false to stay, or what
 * to do once every question is answered.
 */
export interface LeaveParticipant {
  confirm(reason: LeaveReason): Promise<false | (() => Promise<void>)>;
}

const leaveParticipants: LeaveParticipant[] = [];

export function registerLeaveParticipant(participant: LeaveParticipant): void {
  leaveParticipants.push(participant);
}

/** Asks every participant; false if one says stay, else their actions. */
async function askParticipants(reason: LeaveReason): Promise<false | (() => Promise<void>)[]> {
  const actions: (() => Promise<void>)[] = [];
  for (const participant of leaveParticipants) {
    const action = await participant.confirm(reason);
    if (action === false) return false;
    actions.push(action);
  }
  return actions;
}

async function runActions(actions: (() => Promise<void>)[]): Promise<void> {
  for (const action of actions) {
    await action().catch((err) => mainLog.error(`Leaving the workspace: ${errorMessage(err)}`));
  }
}

/**
 * Closing this window: the participants' questions, then, with unsaved files
 * (and hot exit not keeping them across a window close), Save, Don't Save or
 * Cancel. False to stay open.
 */
async function beforeClose(): Promise<boolean> {
  await flushSession();
  const actions = await askParticipants("close");
  if (!actions) return false;
  const dirty = unsaved.peek();
  if (dirty.length > 0 && (hotExit() !== "onExitAndWindowClose" || backups.files.failing)) {
    if (!(await confirmSave(dirty))) return false;
    // Don't Save: the changes, and so their backups, go.
    await discardUnsaved();
  }
  await runActions(actions);
  return true;
}

/**
 * This window is about to show another folder (or none): saves, asks about
 * unsaved files, and drops the backups of those not saved. False to stay.
 */
export async function confirmLeaveWorkspace(): Promise<boolean> {
  await flushSession();
  const actions = await askParticipants("switch");
  if (!actions) return false;
  if (!(await confirmSave(unsaved.peek()))) return false;
  await discardUnsaved();
  await runActions(actions);
  return true;
}

/** The app is quitting: save, and ask about unsaved files if they would not be there next time. */
async function beforeQuit(): Promise<boolean> {
  await flushSession();
  const actions = await askParticipants("quit");
  if (!actions) return false;
  const dirty = unsaved.peek();
  if (dirty.length > 0 && (hotExit() === "off" || backups.files.failing)) {
    if (!(await confirmSave(dirty))) return false;
    await discardUnsaved();
  }
  await runActions(actions);
  return true;
}

export function startSession(): void {
  backups.start({
    log: (message) => mainLog.error(message),
    onFailing: (reason) => notifications.warn(t("Unsaved changes are not safe now: there is no backup of them ({0}). Save your files to keep them.", reason), { sticky: true }),
  });
  // Save a moment after anything worth keeping changes.
  let first = true;
  effect(() => {
    for (const key of SEARCH_INPUTS) void searchModel[key].value;
    void [layout.sideBarVisible.value, layout.panelVisible.value, layout.panelMaximized.value, layout.sideBarWidth.value, layout.panelHeight.value, layout.activeViewContainer.value, layout.activePanel.value, layout.auxiliaryBarVisible.value, layout.auxiliaryBarWidth.value, layout.activeAuxiliary.value];
    void editors.root.value;
    void editors.activeGroup.value;
    for (const group of editors.groups.value) void [group.editors.value, group.active.value];
    void activeEditorTick.value;
    void explorer.treeVersion();
    if (first) {
      first = false;
      return;
    }
    scheduleSave();
  });

  const window = getCurrentWindow();
  let closing = false;
  void window.onCloseRequested(async (event) => {
    if (closing) return;
    closing = true;
    try {
      // Only macOS goes on without a window: elsewhere, the last one takes the app with it, and that keeps unsaved files.
      if (!isMac() && (await getAllWindows()).length === 1) {
        event.preventDefault();
        await appQuit();
      } else if (!(await beforeClose())) event.preventDefault();
    } catch (err) {
      mainLog.error(`Closing the window: ${errorMessage(err)}`);
    } finally {
      closing = false;
    }
  });

  void listen("before-quit", async () => {
    await quitAck().catch(() => undefined);
    let proceed = true;
    try {
      proceed = await beforeQuit();
    } catch (err) {
      mainLog.error(`Preparing to quit: ${errorMessage(err)}`);
    }
    await quitReply(proceed);
  });
}
