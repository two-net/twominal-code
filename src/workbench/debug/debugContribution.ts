// Run and Debug (SRS WB-13): the view, the Debug Console, the toolbar, the
// commands with VS Code's ids (and so its keys: F5, F9, F10, F11...), the
// debug.* settings, context keys and the status bar.

import { computed, effect } from "@preact/signals";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { h } from "preact";
import { t } from "../../base/l10n";
import { dapKillWindow } from "../../platform/ipc";
import { executeCommand, registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { registerDefaultKeybindings } from "../keybindings/defaults";
import { mainOverlays } from "../layout/Workbench";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { removeStatusbarItem, setStatusbarItem } from "../statusbar/statusbar";
import { openPanel, registerPanelView, registerViewContainer } from "../views/views";
import { onDidFilesChange } from "../workspace";
import { adapterSettingsChanged, findDebuggers, type Debugger } from "./adapters";
import { activeLocation, canSetBreakpointsIn, editBreakpoint, startDebugEditor, type LineOfFile } from "./debugEditor";
import { focusGiven, registerDebugRowCommands } from "./debugRows";
import {
  addConfiguration,
  addWatch,
  breakpoints,
  continueOrPause,
  DEBUG_VIEW_ID,
  debugState,
  dynamicDebuggers,
  evaluateInRepl,
  focusedSession,
  focusedThread,
  hadSession,
  type LaunchChoice,
  launchChoices,
  launchFilesChanged,
  openLaunchJson,
  pickDynamic,
  refreshLaunchChoices,
  removeWatch,
  REPL_VIEW_ID,
  restartSession,
  runToCursor,
  selectChoice,
  selectedChoice,
  sessions,
  startDebugging,
  startDebugService,
  step,
  stopSession,
} from "./debugService";
import { DebugToolbar } from "./DebugToolbar";
import { startInlineValues } from "./inlineValues";
import type { LaunchConfig } from "./launchConfig";
import { addFunctionBreakpoint, addWatchExpression, DebugActions, DebugView, registerDebugPanes } from "./DebugView";
import { repl } from "./repl";
import { focusReplInput, ReplActions, ReplView } from "./ReplView";

const SECTION = t("Features › Debug");

function registerDebugSettings(): void {
  registerSettings([
    { key: "debug.allowBreakpointsEverywhere", type: "boolean", default: false, description: t("Allow setting breakpoints in any file."), category: SECTION },
    {
      key: "debug.openDebug",
      type: "string",
      enum: ["neverOpen", "openOnSessionStart", "openOnFirstSessionStart", "openOnDebugBreak"],
      default: "openOnDebugBreak",
      description: t("Controls when the debug view should open."),
      category: SECTION,
    },
    {
      key: "debug.internalConsoleOptions",
      type: "string",
      enum: ["neverOpen", "openOnSessionStart", "openOnFirstSessionStart"],
      default: "openOnFirstSessionStart",
      description: t("Controls when the internal Debug Console should open."),
      category: SECTION,
    },
    {
      key: "debug.toolBarLocation",
      type: "string",
      enum: ["floating", "docked", "hidden"],
      enumDescriptions: [t("Show debug toolbar in all views."), t("Show debug toolbar only in debug views."), t("Do not show debug toolbar.")],
      default: "floating",
      description: t("Controls the location of the debug toolbar. Either `floating` in all views, `docked` in the debug view, or `hidden`."),
      category: SECTION,
    },
    {
      key: "debug.showInStatusBar",
      type: "string",
      enum: ["never", "always", "onFirstSessionStart"],
      enumDescriptions: [t("Never show debug item in status bar"), t("Always show debug item in status bar"), t("Show debug item in status bar only after debug was started for the first time")],
      default: "onFirstSessionStart",
      description: t("Controls when the debug status bar item should be visible."),
      category: SECTION,
    },
    {
      key: "debug.saveBeforeStart",
      type: "string",
      enum: ["allEditorsInActiveGroup", "nonUntitledEditorsInActiveGroup", "none"],
      enumDescriptions: [
        t("Save all editors in the active group before starting a debug session."),
        t("Save all editors in the active group except untitled ones before starting a debug session."),
        t("Don't save any editors before starting a debug session."),
      ],
      default: "allEditorsInActiveGroup",
      description: t("Controls what editors to save before starting a debug session."),
      category: SECTION,
    },
    {
      key: "debug.onTaskErrors",
      type: "string",
      enum: ["debugAnyway", "showErrors", "prompt", "abort"],
      enumDescriptions: [t("Ignore task errors and start debugging."), t("Show the Problems view and do not start debugging."), t("Prompt user."), t("Cancel debugging.")],
      default: "prompt",
      description: t("Controls what to do when errors are encountered after running a preLaunchTask."),
      category: SECTION,
    },
    { key: "debug.focusWindowOnBreak", type: "boolean", default: true, description: t("Controls whether the workbench window should be focused when the debugger breaks."), category: SECTION },
    { key: "debug.focusEditorOnBreak", type: "boolean", default: true, description: t("Controls whether the editor should be focused when the debugger breaks."), category: SECTION },
    { key: "debug.openExplorerOnEnd", type: "boolean", default: false, description: t("Automatically open the explorer view at the end of a debug session."), category: SECTION },
    { key: "debug.showBreakpointsInOverviewRuler", type: "boolean", default: false, description: t("Controls whether breakpoints should be shown in the overview ruler."), category: SECTION },
    {
      key: "debug.inlineValues",
      type: "string",
      enum: ["on", "off", "auto"],
      enumDescriptions: [
        t("Always."),
        t("Never."),
        t("For languages where an extension says which values belong to a line."),
      ],
      default: "auto",
      description: t("Whether the values of variables stand beside their lines in the editor while a program is paused."),
      category: SECTION,
    },
    { key: "debug.console.fontSize", type: "number", default: 13, minimum: 6, maximum: 100, description: t("Controls the font size in pixels in the debug console."), category: SECTION },
    { key: "debug.console.wordWrap", type: "boolean", default: true, description: t("Controls if the lines should wrap in the debug console."), category: SECTION },
    {
      key: "twominal.debug.adapters",
      type: "object",
      default: {},
      description:
        t('Debug adapters for launch configuration types, by type. Give `command` and `args` for an adapter that speaks on stdin and stdout (add `"server": true` when it listens on the port that replaces `{port}` in its args), or the `port` of an adapter that is already running. `languages` lists the languages whose files can have breakpoints.'),
      scope: "application",
      category: SECTION,
    },
  ]);
}

// ---- Editor commands ----

/** A line that a menu beside the text is about. */
const isLine = (arg: unknown): arg is LineOfFile => !!arg && typeof arg === "object" && typeof (arg as LineOfFile).path === "string" && typeof (arg as LineOfFile).line === "number";

function toggleBreakpoint(inline: boolean, given?: unknown): void {
  if (isLine(given)) return void breakpoints.toggle(given.path, given.line);
  const at = activeLocation();
  if (!at || !canSetBreakpointsIn(at.model)) return;
  const lines = new Set<number>();
  for (const selection of at.selections) {
    const line = selection.positionLineNumber;
    if (lines.has(line)) continue;
    lines.add(line);
    if (inline) {
      const column = selection.positionColumn;
      const existing = breakpoints.at(at.path, line, column);
      if (existing) breakpoints.remove([existing]);
      else breakpoints.add(at.path, line, column > 1 ? { column } : {});
    } else {
      breakpoints.toggle(at.path, line);
    }
  }
}

function lineOf(given: unknown): LineOfFile | undefined {
  if (isLine(given)) return given;
  const at = activeLocation();
  return at && canSetBreakpointsIn(at.model) ? { path: at.path, line: at.selections[0]?.positionLineNumber ?? 1 } : undefined;
}

function editAt(given: unknown, field?: "condition" | "logMessage"): void {
  const at = lineOf(given);
  if (!at) return;
  const existing = breakpoints.forPath(at.path).find((b) => b.line === at.line);
  void editBreakpoint({ breakpoint: existing, ...at }, existing && !field ? undefined : (field ?? "condition"));
}

function enableOrDisable(given: unknown): void {
  const at = lineOf(given);
  const here = at ? breakpoints.forPath(at.path).filter((b) => b.line === at.line) : [];
  if (here.length) breakpoints.setEnabled(here, !here[0]!.enabled);
}

function selectedText(): string | undefined {
  const at = activeLocation();
  const selection = at?.selections[0];
  if (!at || !selection) return undefined;
  if (!selection.isEmpty()) return at.model.getValueInRange(selection);
  return at.model.getWordAtPosition(selection.getPosition())?.word;
}

async function selectAndStart(): Promise<void> {
  await refreshLaunchChoices();
  const choices = launchChoices.peek();
  const dynamic = await dynamicDebuggers();
  const items: (QuickPickItem & { choice?: LaunchChoice; maker?: Debugger })[] = [
    ...choices.map((choice) => ({ label: choice.name, description: choice.where, choice })),
    ...dynamic.map((maker, i) => ({ label: `${maker.label}...`, separator: i ? undefined : t("contributed"), maker })),
    { label: t("Add Configuration..."), separator: choices.length || dynamic.length ? " " : undefined },
  ];
  const picked = await quickInput.pick(items, { placeholder: t("Select a launch configuration"), keepOrder: true });
  if (!picked) return;
  const choice = picked.choice ?? (picked.maker && (await pickDynamic(picked.maker)));
  if (!choice) return picked.maker ? undefined : addConfiguration();
  selectChoice(choice);
  await startDebugging();
}

function registerDebugCommands(): void {
  const inDebug = "inDebugMode";
  const stopped = "debugState == 'stopped'";
  const commands: { id: string; title: string; precondition?: string; f1?: boolean; run: (...args: unknown[]) => unknown }[] = [
    { id: "workbench.action.debug.start", title: t("Start Debugging"), run: (arg) => startDebugging(startArgs(arg)) },
    { id: "workbench.action.debug.run", title: t("Start Without Debugging"), run: (arg) => startDebugging({ ...startArgs(arg), noDebug: true }) },
    { id: "debug.startFromConfig", title: t("Start Debugging from Configuration"), f1: false, run: (config) => startDebugging({ config: config as LaunchConfig }) },
    { id: "workbench.action.debug.selectandstart", title: t("Select and Start Debugging"), run: () => selectAndStart() },
    { id: "workbench.action.debug.stop", title: t("Stop"), precondition: inDebug, run: (row) => stopSession(focusGiven(row)?.session) },
    { id: "workbench.action.debug.disconnect", title: t("Disconnect"), precondition: inDebug, run: (row) => stopSession(focusGiven(row)?.session, true) },
    { id: "workbench.action.debug.restart", title: t("Restart"), precondition: inDebug, run: (row) => restartSession(focusGiven(row)?.session) },
    { id: "workbench.action.debug.continue", title: t("Continue"), precondition: stopped, run: (row) => (focusGiven(row), continueOrPause("continue")) },
    { id: "workbench.action.debug.pause", title: t("Pause"), precondition: "debugState == 'running'", run: (row) => (focusGiven(row), continueOrPause("pause")) },
    { id: "workbench.action.debug.stepOver", title: t("Step Over"), precondition: stopped, run: (row) => (focusGiven(row), step("next")) },
    { id: "workbench.action.debug.stepInto", title: t("Step Into"), precondition: stopped, run: (row) => (focusGiven(row), step("stepIn")) },
    { id: "workbench.action.debug.stepOut", title: t("Step Out"), precondition: stopped, run: (row) => (focusGiven(row), step("stepOut")) },
    { id: "workbench.action.debug.configure", title: t("Open 'launch.json'"), run: () => openLaunchJson() },
    { id: "debug.addConfiguration", title: t("Add Configuration..."), run: () => addConfiguration() },
    { id: "editor.debug.action.toggleBreakpoint", title: t("Toggle Breakpoint"), run: (line) => toggleBreakpoint(false, line) },
    { id: "editor.debug.action.toggleInlineBreakpoint", title: t("Inline Breakpoint"), run: () => toggleBreakpoint(true) },
    { id: "editor.debug.action.conditionalBreakpoint", title: t("Add Conditional Breakpoint..."), run: (line) => editAt(line, "condition") },
    { id: "editor.debug.action.addLogPoint", title: t("Add Logpoint..."), run: (line) => editAt(line, "logMessage") },
    { id: "editor.debug.action.editBreakpoint", title: t("Edit Breakpoint"), run: (line) => editAt(line) },
    { id: "debug.enableOrDisableBreakpoint", title: t("Enable or Disable Breakpoint"), run: (line) => enableOrDisable(line) },
    {
      id: "editor.debug.action.runToCursor",
      title: t("Run to Cursor"),
      precondition: stopped,
      run: (line) => {
        const at = activeLocation();
        if (isLine(line)) return runToCursor(line.path, line.line);
        if (at) return runToCursor(at.path, at.selections[0]?.positionLineNumber ?? 1);
      },
    },
    { id: "editor.debug.action.showDebugHover", title: t("Show Hover"), precondition: inDebug, run: () => activeLocation()?.editor.trigger("debug", "editor.action.showHover", {}) },
    {
      id: "editor.debug.action.selectionToRepl",
      title: t("Evaluate in Debug Console"),
      precondition: inDebug,
      run: () => {
        const text = selectedText();
        if (!text) return;
        openPanel(REPL_VIEW_ID, false);
        return evaluateInRepl(text);
      },
    },
    {
      id: "editor.debug.action.selectionToWatch",
      title: t("Add to Watch"),
      run: () => {
        const text = selectedText();
        if (text) addWatch(text);
      },
    },
    { id: "workbench.debug.viewlet.action.addFunctionBreakpointAction", title: t("Add Function Breakpoint"), run: () => addFunctionBreakpoint() },
    { id: "workbench.debug.viewlet.action.removeAllBreakpoints", title: t("Remove All Breakpoints"), run: () => breakpoints.removeAll() },
    { id: "workbench.debug.viewlet.action.enableAllBreakpoints", title: t("Enable All Breakpoints"), run: () => breakpoints.setAllEnabled(true) },
    { id: "workbench.debug.viewlet.action.disableAllBreakpoints", title: t("Disable All Breakpoints"), run: () => breakpoints.setAllEnabled(false) },
    { id: "workbench.debug.viewlet.action.toggleBreakpointsActivatedAction", title: t("Toggle Activate Breakpoints"), run: () => breakpoints.setActivated(!breakpoints.activated.peek()) },
    { id: "workbench.debug.viewlet.action.addWatchExpression", title: t("Add Expression"), run: () => addWatchExpression() },
    { id: "workbench.debug.viewlet.action.removeAllWatchExpressions", title: t("Remove All Expressions"), run: () => removeWatch() },
    { id: "workbench.debug.panel.action.clearReplAction", title: t("Clear Console"), run: () => repl.clear() },
    { id: "workbench.debug.action.copyAll", title: t("Copy All of Debug Console"), run: () => writeText(repl.items.peek().map((item) => item.text).join("\n")) },
    {
      id: "workbench.debug.action.focusRepl",
      title: t("Focus on Debug Console"),
      f1: false,
      run: () => executeCommand("workbench.panel.repl.view.focus"),
    },
    {
      id: "workbench.panel.repl.view.focus",
      title: t("Focus on Debug Console View"),
      run: () => {
        openPanel(REPL_VIEW_ID, true);
        focusReplInput();
      },
    },
  ];
  for (const command of commands) registerCommand({ ...command, category: t("Debug") });
  registerDebugRowCommands();
  // On a Mac, VS Code has only ⌘⌫. These keys worked here before.
  registerDefaultKeybindings(["delete", "backspace"].map((key) => ({ command: "debug.removeBreakpoint", key, when: "breakpointsFocused && !inputFocus" })));
}

/** A start command's argument: a configuration or its name, as keybindings and other commands pass it. */
function startArgs(arg: unknown): { name?: string; config?: LaunchConfig } {
  if (typeof arg === "string") return { name: arg };
  if (arg && typeof arg === "object" && "config" in arg) {
    const config = (arg as { config: unknown }).config;
    if (typeof config === "string") return { name: config };
    if (config && typeof config === "object" && "type" in config && "request" in config) return { config: config as LaunchConfig };
    if (config && typeof config === "object" && "name" in config) return { name: String((config as { name: unknown }).name) };
  }
  return {};
}

// ---- Context keys and status ----

function startContextKeys(): void {
  const state = createContextKey<string>("debugState", "inactive");
  const inDebugMode = createContextKey("inDebugMode", false);
  createContextKey("debuggersAvailable", true);
  // Those of VS Code that are always so here.
  createContextKey("shellExecutionSupported", true);
  createContextKey("processExecutionSupported", true);
  createContextKey("customExecutionSupported", true);
  const type = createContextKey<string | undefined>("debugType", undefined);
  const attach = createContextKey("focusedSessionIsAttach", false);
  const multipleFrames = createContextKey("threadHasMultipleStackFrames", false);
  const configType = createContextKey<string>("debugConfigurationType", "");
  const inRepl = createContextKey("inDebugRepl", false);
  effect(() => {
    const s = debugState.value;
    state.set(s);
    inDebugMode.set(s !== "inactive");
    const session = focusedSession.value;
    type.set(session?.configuration.type);
    attach.set(!!session && session.isAttach && !session.parent);
    const thread = focusedThread.value;
    multipleFrames.set(!!thread && (thread.frames.value.length > 1 || (thread.totalFrames ?? 0) > 1));
  });
  effect(() => {
    const selected = selectedChoice.value;
    const choice = launchChoices.value.find((c) => c.name === selected?.name && c.source === selected?.source);
    configType.set(choice?.type ?? "");
  });
  document.addEventListener("focusin", (e) => inRepl.set(!!(e.target as HTMLElement | null)?.closest?.(".repl")));
}

const debugging = computed(() => sessions.value.some(({ options }) => !options.hideStatus));

function startStatus(): void {
  effect(() => {
    document.body.classList.toggle("debugging", debugging.value);
  });
  effect(() => {
    void configuration.version.value;
    document.body.classList.toggle("repl-nowrap", !settingValue<boolean>("debug.console.wordWrap", true));
  });
  effect(() => {
    void configuration.version.value;
    const show = settingValue<string>("debug.showInStatusBar", "onFirstSessionStart");
    const selected = selectedChoice.value;
    const choice = launchChoices.value.find((c) => c.name === selected?.name && c.source === selected?.source);
    const visible = show === "always" || (show === "onFirstSessionStart" && hadSession.value);
    if (!visible || !choice) {
      removeStatusbarItem("status.debug");
      return;
    }
    setStatusbarItem({
      id: "status.debug",
      text: `$(debug-alt-small) ${choice.where ? `${choice.name} (${choice.where})` : choice.name}`,
      tooltip: t("Select and Start Debug Configuration"),
      command: "workbench.action.debug.selectandstart",
      alignment: "left",
      priority: 30,
    });
  });
}

export function startDebug(): void {
  void dapKillWindow().catch(() => undefined);
  registerDebugSettings();
  registerViewContainer({
    id: DEBUG_VIEW_ID,
    title: t("Run and Debug"),
    icon: "debug-alt",
    order: 3,
    render: () => h(DebugView, {}),
    actions: () => h(DebugActions, {}),
  });
  registerDebugPanes();
  registerPanelView(
    { id: REPL_VIEW_ID, title: t("Debug Console"), order: 35, render: () => h(ReplView, {}), actions: () => h(ReplActions, {}) },
    { id: "workbench.debug.action.toggleRepl", title: t("Debug Console") },
  );
  mainOverlays.value = [...mainOverlays.peek(), () => h(DebugToolbar, { docked: false })];
  registerDebugCommands();
  startContextKeys();
  startDebugService();
  startDebugEditor();
  startInlineValues();
  startStatus();
  void findDebuggers();
  configuration.onDidChange((e) => {
    if (e.affects("twominal.debug.adapters")) adapterSettingsChanged();
  });
  onDidFilesChange((changes) => launchFilesChanged(changes.map((c) => c.path)));
}
