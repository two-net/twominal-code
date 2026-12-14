// The integrated terminals of this window (SRS WB-8): groups of side-by-side
// terminals in the panel, those in editors and those that nobody sees, the
// active one, profiles, and the context keys VS Code's terminal keybindings
// test.

import { batch, computed, effect, signal, untracked } from "@preact/signals";
import { message } from "@tauri-apps/plugin-dialog";
import { t } from "../../base/l10n";
import { caretBlinks, motionLevel } from "../../base/motion";
import { os } from "../../base/os";
import { FONT_FEATURES_SETTING } from "../../editor-core/fonts";
import { errorMessage, terminalDefaultShell, terminalKillWindow, terminalWhich } from "../../platform/ipc";
import { screenReaderActive } from "../accessibility/screenReader";
import { executeCommand } from "../commands";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { layout } from "../layout/layout";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { activeTheme } from "../themes/themeService";
import { contextMenu } from "../menus";
import type { ItemIcon } from "../ui/FileIcon";
import { showContextMenu } from "../ui/contextMenu";
import { openPanel } from "../views/views";
import { workspaceFolders } from "../workspace";
import { activeWorkspaceFolder, pickWorkspaceFolder } from "../workspacePicker";
import { TerminalInstance, type CloseReason, type TerminalHost, type TerminalLaunch } from "./terminalInstance";
import {
  commandsToSkipShell,
  DEFAULT_PROFILES,
  platformKey,
  profileArgs,
  profileCandidates,
  profileList,
  programName,
  startingFolder,
  type NamedProfile,
} from "./terminalModel";

export const TERMINAL_VIEW_ID = "terminal";

export class TerminalGroup {
  private static nextId = 1;
  readonly id = TerminalGroup.nextId++;
  readonly instances = signal<TerminalInstance[]>([]);
  /** Each pane's share of the width; they sum to 1. */
  readonly sizes = signal<number[]>([]);
  readonly active = signal<TerminalInstance | undefined>(undefined);
}

export const terminalGroups = signal<TerminalGroup[]>([]);
export const activeGroup = signal<TerminalGroup | undefined>(undefined);
/** Those in the panel. */
export const allTerminals = computed(() => terminalGroups.value.flatMap((g) => g.instances.value));
export const activePanelTerminal = computed(() => activeGroup.value?.active.value);

/** Where a terminal is, if it is not in the panel. */
export interface TerminalPlace {
  /** False for one that nobody sees yet. */
  readonly visible: boolean;
  reveal(preserveFocus: boolean): void;
  /** The terminal is gone, or goes somewhere else. */
  leave(): void;
}
const places = signal<ReadonlyMap<TerminalInstance, TerminalPlace>>(new Map());
export const placeOf = (instance: TerminalInstance): TerminalPlace | undefined => places.value.get(instance);
/** Those in the panel, in editors, and those that nobody sees. */
export const everyTerminal = computed(() => [...allTerminals.value, ...places.value.keys()]);
/** One in an editor, while it was the last that was used. */
const activeElsewhere = signal<TerminalInstance | undefined>(undefined);
export const activeTerminal = computed(() => activeElsewhere.value ?? activePanelTerminal.value);
/** The terminal with keyboard focus, if any. */
export const focusedTerminal = signal<TerminalInstance | undefined>(undefined);
/** Focus is in a terminal's find box. */
export const findFocused = signal<"input" | "widget" | undefined>(undefined);
/** The width of the tab list, in pixels. */
export const tabsWidth = signal(150);

let skipShell = commandsToSkipShell(undefined);
/** Settles once the terminals of this page's last load have ended. */
let reset: Promise<unknown> = Promise.resolve();

/** A reload starts over: ends the terminals the last load of this page had. */
export function resetWindowTerminals(): void {
  reset = terminalKillWindow().catch(() => undefined);
}

const host: TerminalHost = {
  skipsShell: (commandId) => skipShell.has(commandId),
  focused(instance, focused) {
    if (focused) {
      setActiveTerminal(instance);
      focusedTerminal.value = instance;
    } else if (focusedTerminal.peek() === instance) {
      focusedTerminal.value = undefined;
    }
  },
  exited(instance, code) {
    if (code !== null && code !== 0 && instance.exitCode.peek() !== -1 && settingValue("terminal.integrated.showExitAlert", true)) {
      const command = [instance.shell.peek() ?? instance.launch.shell ?? t("shell"), ...instance.args.map((a) => `'${a}'`)].join(" ");
      notifications.warn(instance.launch.pseudo ? t("The terminal process terminated with exit code: {0}.", code) : t('The terminal process "{0}" terminated with exit code: {1}.', command, code));
    }
    removeTerminal(instance, "process");
  },
  contextMenu(instance) {
    setActiveTerminal(instance);
    void showContextMenu(terminalMenu(instance));
  },
  titleChanged() {},
};

function terminalMenu(instance: TerminalInstance) {
  return contextMenu("terminal/context", [
    { group: "1_create" },
    { label: t("New Terminal"), command: "workbench.action.terminal.new" },
    { label: t("Split Terminal"), command: "workbench.action.terminal.split" },
    { group: "3_edit" },
    { label: t("Copy"), command: "workbench.action.terminal.copySelection", enabled: instance.hasSelection.peek() },
    { label: t("Paste"), command: "workbench.action.terminal.paste" },
    { label: t("Select All"), command: "workbench.action.terminal.selectAll" },
    { group: "4_agents" },
    { label: instance.hasSelection.peek() ? t("Add Selection to Agent Thread") : t("Add Output to Agent Thread"), command: "twominal.agents.addTerminal" },
    { group: "5_clear" },
    { label: t("Clear Terminal"), command: "workbench.action.terminal.clear" },
    { label: t("Rename…"), command: "workbench.action.terminal.rename" },
    { group: "7_kill" },
    { label: t("Kill Terminal"), command: "workbench.action.terminal.kill" },
  ]);
}

/** The menu for a terminal's entry in the tab list. */
export function showTabMenu(instance: TerminalInstance): void {
  setActiveTerminal(instance);
  void showContextMenu(
    contextMenu("terminal/title/context", [
      { group: "1_create" },
      { label: t("Split Terminal"), command: "workbench.action.terminal.split" },
      { label: t("Rename…"), command: "workbench.action.terminal.rename" },
      { group: "7_kill" },
      { label: t("Kill Terminal"), command: "workbench.action.terminal.kill" },
    ]),
  );
}

export function groupOf(instance: TerminalInstance): TerminalGroup | undefined {
  return terminalGroups.peek().find((g) => g.instances.peek().includes(instance));
}

export function setActiveTerminal(instance: TerminalInstance): void {
  const group = groupOf(instance);
  if (!group) {
    if (places.peek().get(instance)?.visible) activeElsewhere.value = instance;
    return;
  }
  batch(() => {
    activeElsewhere.value = undefined;
    activeGroup.value = group;
    group.active.value = instance;
  });
}

export interface CreateOptions {
  launch?: TerminalLaunch;
  /** The workspace folder it starts in (`terminal.integrated.cwd` is relative to it); the active one if none. */
  folder?: string;
  /** A profile by name; the default profile if none. */
  profile?: string;
  /** Split this terminal's pane instead of starting a group. */
  splitFrom?: TerminalInstance;
  /** Show the panel (default true). One that is not shown leaves the active terminal as it is. */
  reveal?: boolean;
  /** Focus the new terminal (default true, when revealed). */
  focus?: boolean;
  /** Told at once, before anybody sees it. */
  created?(instance: TerminalInstance): void;
  /** Puts it somewhere else than into the panel. */
  place?(instance: TerminalInstance): void;
  /** Nobody sees it until it is shown. */
  hidden?: boolean;
}

/** Puts a terminal where `place` says; it is not in the panel then. */
export function putElsewhere(instance: TerminalInstance, place: TerminalPlace): void {
  batch(() => {
    places.peek().get(instance)?.leave();
    takeFromPanel(instance);
    places.value = new Map(places.peek()).set(instance, place);
  });
}

/** Puts one that is elsewhere into the panel. */
export function putIntoPanel(instance: TerminalInstance, focus: boolean): void {
  const place = places.peek().get(instance);
  if (place) {
    batch(() => {
      leavePlace(instance);
      addGroup(instance);
    });
  }
  setActiveTerminal(instance);
  openPanel(TERMINAL_VIEW_ID, false);
  if (focus) focusWhenShown(instance);
}

function leavePlace(instance: TerminalInstance): void {
  const place = places.peek().get(instance);
  if (!place) return;
  places.value = new Map([...places.peek()].filter(([other]) => other !== instance));
  if (activeElsewhere.peek() === instance) activeElsewhere.value = undefined;
  place.leave();
}

function addGroup(instance: TerminalInstance, activate = true): void {
  const group = new TerminalGroup();
  group.instances.value = [instance];
  group.sizes.value = [1];
  group.active.value = instance;
  terminalGroups.value = [...terminalGroups.peek(), group];
  if (activate || !activeGroup.peek()) activeGroup.value = group;
}

/** Shows a terminal, wherever it is. */
export function showTerminal(instance: TerminalInstance, preserveFocus = false): void {
  const place = places.peek().get(instance);
  if (place) place.reveal(preserveFocus);
  else putIntoPanel(instance, !preserveFocus);
}

/** `env` over this platform's `terminal.integrated.env.*`, as every terminal starts with. */
export function withTerminalEnv(env: Record<string, string | null> | undefined): Record<string, string | null> {
  return { ...settingValue<Record<string, string | null>>(`terminal.integrated.env.${platformKey(os())}`, {}), ...env };
}

/** A profile that an extension has in its manifest. The extension says what to start. */
export interface ContributedProfile {
  id: string;
  title: string;
  extension: string;
  icon?: ItemIcon;
  color?: string;
}
export const contributedProfiles = signal<readonly ContributedProfile[]>([]);
/** Has an extension start the terminal of a profile of its own. */
let openContributed: ((profile: ContributedProfile, options: CreateOptions) => Promise<TerminalInstance | undefined>) | undefined;
export function setProfileOpener(open: typeof openContributed): void {
  openContributed = open;
}

/** Starts a terminal. */
export async function createTerminal(options: CreateOptions = {}): Promise<TerminalInstance> {
  await reset;
  if (!options.launch) {
    const wanted = options.profile ?? defaultProfileName();
    const contributed = contributedProfiles.peek().find(({ title }) => title === wanted);
    try {
      const opened = contributed && (await openContributed?.(contributed, options));
      if (opened) return opened;
    } catch (error) {
      notifications.error(t('The terminal profile "{0}" could not be opened: {1}', wanted ?? "", errorMessage(error)));
    }
    // The extension does not run: the user still gets a terminal.
    if (contributed) options = { ...options, launch: {} };
  }
  const launch = { ...(options.launch ?? (await profileLaunch(options.profile))) };
  launch.cwd ??= options.folder || !options.splitFrom ? defaultFolder(options.folder) : splitFolder(options.splitFrom);
  if (!launch.strictEnv) launch.env = withTerminalEnv(launch.env);
  const instance = new TerminalInstance(launch, host);
  options.created?.(instance);
  if (options.hidden) {
    putElsewhere(instance, { visible: false, reveal: (preserveFocus) => putIntoPanel(instance, !preserveFocus), leave: () => undefined });
    void instance.start();
    return instance;
  }
  if (options.place) {
    options.place(instance);
    return instance;
  }
  batch(() => {
    const parentGroup = options.splitFrom && groupOf(options.splitFrom);
    if (parentGroup) {
      const instances = parentGroup.instances.peek();
      const index = instances.indexOf(options.splitFrom!);
      const sizes = [...parentGroup.sizes.peek()];
      const half = (sizes[index] ?? 1) / 2;
      sizes.splice(index, 1, half, half);
      parentGroup.instances.value = [...instances.slice(0, index + 1), instance, ...instances.slice(index + 1)];
      parentGroup.sizes.value = sizes;
      parentGroup.active.value = instance;
      activeGroup.value = parentGroup;
    } else addGroup(instance, options.reveal !== false);
    if (options.reveal !== false) activeElsewhere.value = undefined;
  });
  if (options.reveal === false) {
    void instance.start();
  } else {
    openPanel(TERMINAL_VIEW_ID, false);
    if (options.focus !== false) focusWhenShown(instance);
    // A terminal starts as it is drawn, when its size is known. But when several
    // are made at once, as by tasks, all but the last are never drawn.
    setTimeout(() => instance.isDisposed || void instance.start(), DRAWN_BY);
  }
  return instance;
}

/** How long a new terminal may take to be drawn before its program starts anyway, in ms. */
const DRAWN_BY = 200;

/** Focuses a terminal once its view is on the page. */
export function focusWhenShown(instance: TerminalInstance, frames = 20): void {
  requestAnimationFrame(() => {
    if (instance.element.isConnected) instance.focus();
    else if (frames > 0) focusWhenShown(instance, frames - 1);
  });
}

/** Ends a terminal and its program. */
export function removeTerminal(instance: TerminalInstance, reason: CloseReason = "user"): void {
  if (instance.isDisposed) return;
  const hadFocus = focusedTerminal.peek() === instance;
  // Those who hear that it is gone can ask why.
  instance.closeReason = reason;
  if (places.peek().has(instance)) {
    leavePlace(instance);
    if (hadFocus) focusedTerminal.value = undefined;
    instance.dispose(reason);
    return;
  }
  takeFromPanel(instance);
  instance.dispose(reason);
  if (allTerminals.peek().length === 0) {
    if (layout.activePanel.peek() === TERMINAL_VIEW_ID && settingValue("terminal.integrated.hideOnLastClosed", true)) {
      const wasShowing = layout.panelVisible.peek();
      layout.panelVisible.value = false;
      if (wasShowing && hadFocus) void executeCommand("workbench.action.focusActiveEditorGroup");
    }
  } else if (hadFocus) {
    const next = activePanelTerminal.peek();
    if (next) focusWhenShown(next);
  }
}

function takeFromPanel(instance: TerminalInstance): void {
  const group = groupOf(instance);
  if (group) {
    batch(() => {
      const instances = group.instances.peek();
      const index = instances.indexOf(instance);
      const sizes = [...group.sizes.peek()];
      const [freed = 0] = sizes.splice(index, 1);
      if (sizes.length) sizes[Math.max(0, index - 1)]! += freed;
      const remaining = instances.filter((i) => i !== instance);
      group.instances.value = remaining;
      group.sizes.value = sizes;
      if (group.active.peek() === instance) group.active.value = remaining[Math.max(0, index - 1)];
      if (remaining.length === 0) {
        const groups = terminalGroups.peek();
        const groupIndex = groups.indexOf(group);
        const others = groups.filter((g) => g !== group);
        terminalGroups.value = others;
        if (activeGroup.peek() === group) activeGroup.value = others[Math.max(0, groupIndex - 1)];
      }
      if (focusedTerminal.peek() === instance) focusedTerminal.value = undefined;
    });
  }
}

/** Kills a terminal, asking first if `terminal.integrated.confirmOnKill` says so and a program runs in it. */
export async function killTerminal(instance: TerminalInstance): Promise<void> {
  if (await mayKill(instance, placeOf(instance) ? "editor" : "panel")) removeTerminal(instance);
}

/** Asks, if the user wants to be asked for terminals there. */
export async function mayKill(instance: TerminalInstance, place: "panel" | "editor"): Promise<boolean> {
  const confirm = settingValue<string>("terminal.integrated.confirmOnKill", "editor");
  if ((confirm !== place && confirm !== "always") || !hasChildProcess(instance)) return true;
  const answer = await message(t("Do you want to terminate the active terminal and its running processes?"), {
    title: product.name,
    kind: "warning",
    buttons: { ok: t("Terminate"), cancel: t("Cancel") },
  });
  return answer === t("Terminate") || answer === "Ok";
}

function hasChildProcess(instance: TerminalInstance): boolean {
  if (!instance.running) return false;
  const name = instance.processName.peek();
  const shell = instance.shell.peek();
  return !!name && !!shell && name !== programName(shell) && name !== `-${programName(shell)}`;
}

function defaultFolder(folder = activeWorkspaceFolder()?.path): string | undefined {
  return startingFolder(settingValue("terminal.integrated.cwd", ""), folder, product.paths.homeDir ?? undefined);
}

/**
 * The folder a new terminal starts in, asked for when the window has several
 * (as VS Code does); null if the picker was cancelled.
 */
export async function chooseTerminalFolder(): Promise<string | undefined | null> {
  if (workspaceFolders.peek().length <= 1) return undefined;
  const picked = await pickWorkspaceFolder(t("Select current working directory for new terminal"));
  return picked ? picked.path : null;
}

/** Whether a split asks for its folder: `splitCwd` is "workspaceRoot" and there are several. */
export function splitAsksFolder(): boolean {
  return settingValue<string>("terminal.integrated.splitCwd", "inherited") === "workspaceRoot" && workspaceFolders.peek().length > 1;
}

function splitFolder(parent: TerminalInstance): string | undefined {
  switch (settingValue<string>("terminal.integrated.splitCwd", "inherited")) {
    case "workspaceRoot":
      return defaultFolder();
    case "initial":
      return parent.launch.cwd ?? defaultFolder();
    default:
      return parent.cwd.peek() ?? parent.launch.cwd ?? defaultFolder();
  }
}

/** The profiles this platform's settings define. */
export function terminalProfiles(): NamedProfile[] {
  const key = platformKey(os());
  return profileList(settingValue(`terminal.integrated.profiles.${key}`, DEFAULT_PROFILES[key]));
}

const defaultProfileName = () => settingValue<string | null>(`terminal.integrated.defaultProfile.${platformKey(os())}`, null);

/** How to start the default profile. One of an extension is for people, not for tasks and other extensions. */
export const defaultLaunch = async (): Promise<TerminalLaunch> => (contributedProfiles.peek().some(({ title }) => title === defaultProfileName()) ? {} : profileLaunch());

/** How to start a profile (or the default profile, or the user's shell). */
async function profileLaunch(name?: string): Promise<TerminalLaunch> {
  const key = platformKey(os());
  const wanted = name ?? defaultProfileName();
  if (!wanted) return {};
  const entry = terminalProfiles().find((p) => p.name === wanted);
  if (!entry) {
    notifications.warn(t('The terminal profile "{0}" is not defined in terminal.integrated.profiles.{1}; using the default shell.', wanted, key));
    return {};
  }
  const found = (await terminalWhich(profileCandidates(entry.profile)).catch(() => [])).find((p) => p);
  if (!found) {
    notifications.warn(t('The terminal profile "{0}" could not be found on this machine; using the default shell.', wanted));
    return {};
  }
  return {
    shell: found,
    args: profileArgs(entry.profile) ?? [],
    env: entry.profile.env,
    icon: entry.profile.icon,
    name: entry.profile.overrideName ? entry.name : undefined,
  };
}

/**
 * The shell tasks run in: `terminal.integrated.automationProfile`, else the
 * default profile, else the user's login shell (with -l on macOS).
 */
export async function automationShell(): Promise<{ shell: string; args: string[] }> {
  const key = platformKey(os());
  const automation = settingValue<{ path?: string; args?: string[] } | null>(`terminal.integrated.automationProfile.${key}`, null);
  if (automation?.path) {
    const found = (await terminalWhich([automation.path]).catch(() => []))[0];
    return { shell: found ?? automation.path, args: automation.args ?? [] };
  }
  const launch = await defaultLaunch();
  if (launch.shell) return { shell: launch.shell, args: launch.args ?? [] };
  return { shell: await terminalDefaultShell(), args: os() === "macos" ? ["-l"] : [] };
}

/** The profiles that can start here, for the pickers. */
export async function availableProfiles(): Promise<(NamedProfile & { path: string })[]> {
  const profiles = terminalProfiles();
  const found = await Promise.all(profiles.map((p) => terminalWhich(profileCandidates(p.profile)).then((paths) => paths.find((x) => x) ?? null, () => null)));
  return profiles.flatMap((p, i) => (found[i] ? [{ ...p, path: found[i]! }] : []));
}

let defaultShellName: string | undefined;
/** The user's shell's name ("zsh"), for labels. */
export async function defaultShellLabel(): Promise<string> {
  defaultShellName ??= programName(await terminalDefaultShell().catch(() => "shell"));
  return defaultShellName;
}

/** Keeps the keys VS Code's terminal keybindings test. */
export function startTerminalContextKeys(): void {
  createContextKey("terminalProcessSupported", true);
  const hasBeenCreated = createContextKey("terminalHasBeenCreated", false);
  const isOpen = createContextKey("terminalIsOpen", false);
  const count = createContextKey("terminalCount", 0);
  const groupCount = createContextKey("terminalGroupCount", 0);
  const focus = createContextKey("terminalFocus", false);
  const focusInAny = createContextKey("terminalFocusInAny", false);
  const textSelected = createContextKey("terminalTextSelected", false);
  const textSelectedInFocused = createContextKey("terminalTextSelectedInFocused", false);
  const splitPaneActive = createContextKey("terminalSplitPaneActive", false);
  const findVisible = createContextKey("terminalFindVisible", false);
  const findFocusedKey = createContextKey("terminalFindFocused", false);
  const findInputFocused = createContextKey("terminalFindInputFocused", false);
  const altBuffer = createContextKey("terminalAltBufferActive", false);
  const editorFocus = createContextKey("terminalEditorFocus", false);
  const integrated = createContextKey("terminalShellIntegrationEnabled", false);
  effect(() => {
    const terminals = everyTerminal.value;
    if (terminals.length) hasBeenCreated.set(true);
    isOpen.set(terminals.length > 0);
    count.set(terminals.length);
    groupCount.set(terminalGroups.value.length);
  });
  effect(() => {
    const focused = focusedTerminal.value;
    const active = activeTerminal.value;
    const find = findFocused.value;
    focus.set(!!focused);
    focusInAny.set(!!focused || !!find);
    textSelected.set(!!active?.hasSelection.value);
    textSelectedInFocused.set(!!focused?.hasSelection.value);
    splitPaneActive.set(!!focused && (groupOf(focused)?.instances.value.length ?? 0) > 1);
    findVisible.set(!!active?.findVisible.value);
    findFocusedKey.set(!!find);
    findInputFocused.set(find === "input");
    altBuffer.set(!!active?.altBuffer.value);
    editorFocus.set(!!focused && !!places.value.get(focused));
    integrated.set(!!active?.integration.value?.ready.value);
  });
  // The panel's "focus" goes to the active terminal.
  effect(() => {
    const active = activePanelTerminal.value;
    for (const instance of allTerminals.value) instance.xterm.textarea?.toggleAttribute("data-autofocus", instance === active);
  });
}

/** Settings and colours apply to open terminals as they change. */
export function startTerminalSettings(): void {
  skipShell = commandsToSkipShell(settingValue("terminal.integrated.commandsToSkipShell", []));
  configuration.onDidChange((e) => {
    if (e.affects("terminal.integrated.commandsToSkipShell")) {
      skipShell = commandsToSkipShell(settingValue("terminal.integrated.commandsToSkipShell", []));
    }
    if (e.affects("terminal.integrated") || e.affects("editor.fontFamily") || e.affects(FONT_FEATURES_SETTING)) {
      for (const instance of everyTerminal.peek()) instance.applySettings();
    }
  });
  effect(() => {
    void [motionLevel.value, caretBlinks.value];
    for (const instance of everyTerminal.peek()) instance.applyMotion();
  });
  effect(() => {
    const read = screenReaderActive.value;
    for (const instance of everyTerminal.peek()) instance.xterm.options.screenReaderMode = read;
  });
  effect(() => {
    void activeTheme.value;
    untracked(() => {
      for (const instance of everyTerminal.value) instance.applySettings();
    });
  });
}
