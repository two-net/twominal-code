// The integrated terminals of this window (SRS WB-8): groups of side-by-side
// terminals, the active one, profiles, and the context keys VS Code's
// terminal keybindings test.

import { batch, computed, effect, signal, untracked } from "@preact/signals";
import { message } from "@tauri-apps/plugin-dialog";
import { caretBlinks, motionLevel } from "../../base/motion";
import { os } from "../../base/os";
import { FONT_FEATURES_SETTING } from "../../editor-core/fonts";
import { terminalDefaultShell, terminalKillWindow, terminalWhich } from "../../platform/ipc";
import { executeCommand } from "../commands";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { layout } from "../layout/layout";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { activeTheme } from "../themes/themeService";
import { contextMenu } from "../menus";
import { showContextMenu } from "../ui/contextMenu";
import { openPanel } from "../views/views";
import { workspaceFolders } from "../workspace";
import { activeWorkspaceFolder, pickWorkspaceFolder } from "../workspacePicker";
import { TerminalInstance, type TerminalHost, type TerminalLaunch } from "./terminalInstance";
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
export const allTerminals = computed(() => terminalGroups.value.flatMap((g) => g.instances.value));
export const activeTerminal = computed(() => activeGroup.value?.active.value);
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
      const command = [instance.shell.peek() ?? instance.launch.shell ?? "shell", ...instance.args.map((a) => `'${a}'`)].join(" ");
      notifications.warn(`The terminal process "${command}" terminated with exit code: ${code}.`);
    }
    removeTerminal(instance);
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
    { label: "New Terminal", command: "workbench.action.terminal.new" },
    { label: "Split Terminal", command: "workbench.action.terminal.split" },
    { group: "3_edit" },
    { label: "Copy", command: "workbench.action.terminal.copySelection", enabled: instance.hasSelection.peek() },
    { label: "Paste", command: "workbench.action.terminal.paste" },
    { label: "Select All", command: "workbench.action.terminal.selectAll" },
    { group: "4_agents" },
    { label: instance.hasSelection.peek() ? "Add Selection to Agent Thread" : "Add Output to Agent Thread", command: "twominal.agents.addTerminal" },
    { group: "5_clear" },
    { label: "Clear Terminal", command: "workbench.action.terminal.clear" },
    { label: "Rename…", command: "workbench.action.terminal.rename" },
    { group: "7_kill" },
    { label: "Kill Terminal", command: "workbench.action.terminal.kill" },
  ]);
}

/** The menu for a terminal's entry in the tab list. */
export function showTabMenu(instance: TerminalInstance): void {
  setActiveTerminal(instance);
  void showContextMenu(
    contextMenu("terminal/title/context", [
      { group: "1_create" },
      { label: "Split Terminal", command: "workbench.action.terminal.split" },
      { label: "Rename…", command: "workbench.action.terminal.rename" },
      { group: "7_kill" },
      { label: "Kill Terminal", command: "workbench.action.terminal.kill" },
    ]),
  );
}

export function groupOf(instance: TerminalInstance): TerminalGroup | undefined {
  return terminalGroups.peek().find((g) => g.instances.peek().includes(instance));
}

export function setActiveTerminal(instance: TerminalInstance): void {
  const group = groupOf(instance);
  if (!group) return;
  batch(() => {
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
  /** Show the panel (default true). */
  reveal?: boolean;
  /** Focus the new terminal (default true, when revealed). */
  focus?: boolean;
}

/** `env` over this platform's `terminal.integrated.env.*`, as every terminal starts with. */
export function withTerminalEnv(env: Record<string, string | null> | undefined): Record<string, string | null> {
  return { ...settingValue<Record<string, string | null>>(`terminal.integrated.env.${platformKey(os())}`, {}), ...env };
}

/** Starts a terminal. */
export async function createTerminal(options: CreateOptions = {}): Promise<TerminalInstance> {
  await reset;
  const launch = { ...(options.launch ?? (await profileLaunch(options.profile))) };
  launch.cwd ??= options.folder || !options.splitFrom ? defaultFolder(options.folder) : splitFolder(options.splitFrom);
  launch.env = withTerminalEnv(launch.env);
  const instance = new TerminalInstance(launch, host);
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
    } else {
      const group = new TerminalGroup();
      group.instances.value = [instance];
      group.sizes.value = [1];
      group.active.value = instance;
      terminalGroups.value = [...terminalGroups.peek(), group];
      activeGroup.value = group;
    }
  });
  if (options.reveal === false) {
    void instance.start();
  } else {
    openPanel(TERMINAL_VIEW_ID, false);
    if (options.focus !== false) focusWhenShown(instance);
  }
  return instance;
}

/** Focuses a terminal once its view is on the page. */
export function focusWhenShown(instance: TerminalInstance, frames = 20): void {
  requestAnimationFrame(() => {
    if (instance.element.isConnected) instance.focus();
    else if (frames > 0) focusWhenShown(instance, frames - 1);
  });
}

/** Removes a terminal from its group, ending its program. */
export function removeTerminal(instance: TerminalInstance): void {
  const group = groupOf(instance);
  const hadFocus = focusedTerminal.peek() === instance;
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
  instance.dispose();
  if (allTerminals.peek().length === 0) {
    if (layout.activePanel.peek() === TERMINAL_VIEW_ID && settingValue("terminal.integrated.hideOnLastClosed", true)) {
      const wasShowing = layout.panelVisible.peek();
      layout.panelVisible.value = false;
      if (wasShowing && hadFocus) void executeCommand("workbench.action.focusActiveEditorGroup");
    }
  } else if (hadFocus) {
    const next = activeTerminal.peek();
    if (next) focusWhenShown(next);
  }
}

/** Kills a terminal, asking first if `terminal.integrated.confirmOnKill` says so and a program runs in it. */
export async function killTerminal(instance: TerminalInstance): Promise<void> {
  const confirm = settingValue<string>("terminal.integrated.confirmOnKill", "editor");
  if ((confirm === "panel" || confirm === "always") && hasChildProcess(instance)) {
    const answer = await message("Do you want to terminate the active terminal and its running processes?", {
      title: product.name,
      kind: "warning",
      buttons: { ok: "Terminate", cancel: "Cancel" },
    });
    if (answer !== "Terminate" && answer !== "Ok") return;
  }
  removeTerminal(instance);
}

function hasChildProcess(instance: TerminalInstance): boolean {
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
  const picked = await pickWorkspaceFolder("Select current working directory for new terminal");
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

/** How to start a profile (or the default profile, or the user's shell). */
async function profileLaunch(name?: string): Promise<TerminalLaunch> {
  const key = platformKey(os());
  const wanted = name ?? settingValue<string | null>(`terminal.integrated.defaultProfile.${key}`, null);
  if (!wanted) return {};
  const entry = terminalProfiles().find((p) => p.name === wanted);
  if (!entry) {
    notifications.warn(`The terminal profile "${wanted}" is not defined in terminal.integrated.profiles.${key}; using the default shell.`);
    return {};
  }
  const found = (await terminalWhich(profileCandidates(entry.profile)).catch(() => [])).find((p) => p);
  if (!found) {
    notifications.warn(`The terminal profile "${wanted}" could not be found on this machine; using the default shell.`);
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
  const launch = await profileLaunch();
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
  createContextKey("terminalEditorFocus", false);
  createContextKey("terminalShellIntegrationEnabled", false);
  effect(() => {
    const terminals = allTerminals.value;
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
  });
  // The panel's "focus" goes to the active terminal.
  effect(() => {
    const active = activeTerminal.value;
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
      for (const instance of allTerminals.peek()) instance.applySettings();
    }
  });
  effect(() => {
    void [motionLevel.value, caretBlinks.value];
    for (const instance of allTerminals.peek()) instance.applyMotion();
  });
  effect(() => {
    void activeTheme.value;
    untracked(() => {
      for (const instance of allTerminals.value) instance.applySettings();
    });
  });
}
