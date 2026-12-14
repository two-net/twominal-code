// Testing (SRS EXT-6): the view with the tests of extensions, their results
// and coverage, the commands with VS Code's ids and keys, and the settings.

import { batch, effect, signal } from "@preact/signals";
import { monaco } from "../../editor-core/monaco";
import type { ProfileKind } from "../../extension-host/protocol/tests";
import { errorMessage } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { editors } from "../editor/editors";
import { registerDefaultKeybindings, type DefaultKeybinding } from "../keybindings/defaults";
import { notifications } from "../notifications/notifications";
import { quickInput } from "../quickinput/quickinput";
import { Codicon } from "../ui/labels";
import { Panes } from "../views/Panes";
import { paneBusy, registerPane, revealPane, setPaneContent } from "../views/paneRegistry";
import { openPanel, registerPanelView, registerViewContainer } from "../views/views";
import { shownCoverage } from "./coverage";
import { CoverageView, followCoverage } from "./CoverageView";
import { clearResults, failedTests, lastOutcome, results, resultsVersion } from "./results";
import { continuousFor, hooks, runAgain, runTests, startContinuous } from "./runTests";
import { showTestMenu, startTestEditor } from "./testEditor";
import { badgeCount, followTests, model, TestingActions, TestingView, registerFilterCommands } from "./TestingView";
import { goToFailure, showResult, TestResults, TestResultsActions } from "./TestResults";
import { anyProfile, canRun, controllers, findTest, profilesOf, testAt, testsIn, testsVersion, type Profile, type TestNode } from "./tests";

/** As in VS Code, where the first extensions with tests had a container of this name. */
const CONTAINER = "workbench.view.extension.test";
const VIEW = "workbench.view.testing";
const COVERAGE = "workbench.view.testCoverage";
const PANEL = "workbench.panel.testResults";
const SECTION = "Features › Testing";
const CATEGORY = "Test";

function registerTestingSettings(): void {
  registerSettings([
    {
      key: "testing.automaticallyOpenTestResults",
      type: "string",
      enum: ["neverOpen", "openOnTestStart", "openOnTestFailure", "openExplorerOnTestStart"],
      enumDescriptions: ["Neither of them.", "The Test Results panel, when tests start.", "The Test Results panel, when a test fails.", "The Testing view, when tests start."],
      default: "openOnTestStart",
      description: "What opens by itself when tests run.",
      category: SECTION,
    },
    { key: "testing.gutterEnabled", type: "boolean", default: true, description: "Whether tests have a button beside their lines in the editor.", category: SECTION },
    {
      key: "testing.defaultGutterClickAction",
      type: "string",
      enum: ["run", "debug", "runWithCoverage", "contextMenu"],
      enumDescriptions: ["Runs the test.", "Debugs the test.", "Runs the test with coverage.", "Shows the menu with all that can be done."],
      default: "run",
      description: "What a click on the button of a test does.",
      category: SECTION,
    },
    { key: "testing.saveBeforeTest", type: "boolean", default: true, description: "Whether files with unsaved changes are saved before tests run.", category: SECTION },
    { key: "testing.showInlineMessages", type: "boolean", default: true, description: "Whether the editor shows why a test failed, at the end of the line.", category: SECTION },
    { key: "testing.countBadge", type: "string", enum: ["failed", "off", "passed", "skipped"], default: "failed", description: "Which tests the number on the Testing icon counts.", category: SECTION },
    {
      key: "testing.displayedCoveragePercent",
      type: "string",
      enum: ["totalCoverage", "statement", "minimum"],
      enumDescriptions: ["Statements, functions and branches together.", "Statements only.", "The lowest of statements, functions and branches."],
      default: "totalCoverage",
      description: "What the percentage of a file in the Test Coverage view counts.",
      category: SECTION,
    },
  ]);
}

// ---- What commands are about ----

/** The test that is given, or the one that is chosen in the view. */
function testOf(given: unknown): TestNode | undefined {
  if (typeof given === "string") return findTest(given);
  const chosen = model.focused.peek()?.value;
  return chosen && "key" in chosen ? chosen : undefined;
}

function atCursor(): TestNode[] {
  const editor = editors.activeCodeEditor();
  const [text, position] = [editor?.getModel(), editor?.getPosition()];
  return text && position ? testAt(text.uri, position.lineNumber) : [];
}
function inFile(): TestNode[] {
  const text = editors.activeCodeEditor()?.getModel();
  return text ? testsIn(text.uri, true) : [];
}

async function report(what: () => Promise<unknown>): Promise<void> {
  try {
    await what();
  } catch (error) {
    notifications.error(errorMessage(error), { source: "Testing" });
  }
}

const KIND_NAMES: Record<ProfileKind, string> = { run: "Run", debug: "Debug", coverage: "Run with Coverage" };

async function pickProfiles(profiles: readonly Profile[], placeholder: string): Promise<Profile | undefined> {
  if (profiles.length < 2) return profiles[0];
  const items = profiles.map((profile) => ({ label: profile.label, description: `${KIND_NAMES[profile.kind]}${controllers.peek().length > 1 ? `, ${profile.controller.label}` : ""}`, profile }));
  return (await quickInput.pick(items, { placeholder, matchOnDescription: true }))?.profile;
}

const refreshing = signal<(() => void) | undefined>(undefined);

async function refreshTests(): Promise<void> {
  refreshing.peek()?.();
  const source = new monaco.CancellationTokenSource();
  const busy = paneBusy(VIEW);
  const stop = () => {
    source.cancel();
    busy.dispose();
    if (refreshing.peek() === stop) refreshing.value = undefined;
  };
  refreshing.value = stop;
  await Promise.all(controllers.peek().filter(({ refreshable }) => refreshable).map(({ actions }) => actions.refresh(source.token)));
  stop();
}

async function selectDefaults(): Promise<void> {
  const all = controllers.peek().flatMap((controller) => profilesOf(controller));
  const kinds = [...new Set(all.map(({ kind }) => kind))];
  const kind = kinds.length < 2 ? kinds[0] : (await quickInput.pick(kinds.map((one) => ({ label: KIND_NAMES[one], kind: one })), { placeholder: "Which way to run tests" }))?.kind;
  if (!kind) return;
  const chosen = await pickProfiles(all.filter((profile) => profile.kind === kind), "Choose what runs by default");
  if (!chosen) return;
  const { controller } = chosen;
  controller.profiles = controller.profiles.map((profile) => {
    if (profile.kind !== kind || profile.isDefault === (profile.handle === chosen.handle)) return profile;
    controller.actions.setDefault(profile.handle, !profile.isDefault);
    return { ...profile, isDefault: !profile.isDefault };
  });
  testsVersion.value++;
}

// ---- Commands ----

function registerCommands(): void {
  const add = (id: string, title: string, run: (...args: unknown[]) => unknown, f1 = true) => registerCommand({ id, title, category: CATEGORY, f1, run: (...args: unknown[]) => report(async () => run(...args)) });
  for (const [kind, name, verb] of [
    ["run", "run", "Run"],
    ["debug", "debug", "Debug"],
    ["coverage", "coverage", "Run"],
  ] as const) {
    const end = kind === "coverage" ? " with Coverage" : "";
    add(`testing.${name}All`, `${verb} All Tests${end}`, () => runTests(kind));
    add(`testing.${name}AtCursor`, `${verb} Test at Cursor${end}`, () => runTests(kind, atCursor()));
    add(`testing.${name}CurrentFile`, `${verb} Tests in Current File${end}`, () => runTests(kind, inFile()));
    add(`testing.${name}Selected`, `${verb} the Selected Test${end}`, () => runTests(kind, [testOf(undefined)].flatMap((one) => one ?? [])));
    add(`testing.${name}Action`, `${verb} Test${end}`, (key) => runTests(kind, [testOf(key)].flatMap((one) => one ?? [])), false);
    add(kind === "run" ? "testing.reRunLastRun" : `testing.${name}LastRun`, kind === "run" ? "Repeat Last Test Run" : `${verb} the Tests of the Last Run${end}`, () => runAgain(kind === "run" ? undefined : kind));
    add(kind === "run" ? "testing.reRunFailTests" : `testing.${name}FailTests`, kind === "run" ? "Rerun Failed Tests" : `${verb} Failed Tests${end}`, () => {
      const failed = failedTests().flatMap((key) => findTest(key) ?? []);
      return failed.length ? runTests(kind, failed) : void notifications.info("No tests have failed.", { source: "Testing" });
    });
  }
  add("testing.cancelRun", "Cancel Test Run", () => results.peek().filter(({ ended }) => !ended).forEach((result) => result.cancel()));
  add("testing.refreshTests", "Refresh Tests", refreshTests);
  add("testing.cancelTestRefresh", "Cancel Test Refresh", () => refreshing.peek()?.());
  add("testing.clearTestResults", "Clear All Results", () =>
    batch(() => {
      clearResults();
      if (shownCoverage.peek()?.ended) shownCoverage.value = undefined;
    }),
  );
  add("testing.collapseAll", "Collapse All Tests", () => model.collapseAll());
  add("testing.runUsing", "Execute Using Profile...", async (key) => {
    const test = testOf(key);
    if (!test) return;
    const profile = await pickProfiles(profilesOf(test.controller).filter((one) => canRun(test, one.kind)), "Choose how to run the test");
    if (profile) await runTests(profile.kind, [test], [profile]);
  });
  add("testing.selectDefaultTestProfiles", "Select Default Profile", selectDefaults);
  add("testing.configureProfile", "Configure Test Profiles", async () => {
    const all = controllers.peek().flatMap((controller) => profilesOf(controller).filter(({ configurable }) => configurable));
    if (!all.length) return void notifications.info("None of the test profiles can be configured.", { source: "Testing" });
    const profile = await pickProfiles(all, "Choose a profile to configure");
    await profile?.controller.actions.configure(profile.handle);
  });
  add("testing.toggleContinuousRun", "Run All Tests Again When Something Changes", () => toggleContinuous(undefined));
  add("testing.toggleContinuousRunForTest", "Run the Selected Test Again When Something Changes", (key) => {
    const test = testOf(key);
    if (test) return toggleContinuous(test);
  });
  add("testing.editFocusedTest", "Go to the Selected Test", async (key, keep) => {
    const test = testOf(key);
    if (test?.info.uri) await editors.openPlace(test.info.uri, { preserveFocus: keep === true, preview: true, selection: test.info.range && monaco.Range.fromPositions(test.info.range.getStartPosition()) });
  });
  add("testing.showOutput", "Show Output of the Selected Test", async (key) => {
    const test = testOf(key);
    const last = test && lastOutcome(test.key);
    if (!last) return;
    openPanel(PANEL, false);
    await showResult(last.result, test.key);
  });
  add("testing.showMostRecentOutput", "Show Output", async () => {
    openPanel(PANEL, true);
    const [last] = results.peek();
    if (last) await showResult(last);
  });
  add("testing.goToNextMessage", "Go to Next Test Failure", () => goToFailure(1));
  add("testing.goToPreviousMessage", "Go to Previous Test Failure", () => goToFailure(-1));
  add("testing.coverage.close", "Close Coverage", () => void (shownCoverage.value = undefined));
  add("testing.openCoverage", "Open Coverage", () => {
    shownCoverage.value = results.peek().find(({ coverage }) => coverage.size);
    if (shownCoverage.peek()) revealPane(COVERAGE);
  });
  add("twominal.testing.showMenuAtCursor", "Show the Menu of the Test at Cursor", showTestMenu);
  add("testing.goToRelatedTest", "Go to Test at Cursor in the Testing View", async () => {
    const [test] = atCursor();
    if (!test) return;
    revealPane(VIEW, false);
    const path: string[] = [];
    for (let node: TestNode | undefined = test; node; node = node.parent) path.unshift(node.key);
    if (controllers.peek().filter(({ top }) => top.size).length > 1) path.unshift(test.controller.id);
    model.focus(await model.find(path));
  });

  const key = (command: string, second: string, when?: string): DefaultKeybinding => ({ command, key: { mac: `cmd+; ${second.replace("mod", "cmd")}`, win: `ctrl+; ${second.replace("mod", "ctrl")}`, linux: `ctrl+; ${second.replace("mod", "ctrl")}` }, when });
  registerDefaultKeybindings([
    key("testing.runAll", "a"),
    key("testing.debugAll", "mod+a"),
    key("testing.coverageAll", "mod+shift+a"),
    key("testing.runAtCursor", "c", "editorTextFocus"),
    key("testing.debugAtCursor", "mod+c", "editorTextFocus"),
    key("testing.coverageAtCursor", "mod+shift+c", "editorTextFocus"),
    key("testing.runCurrentFile", "f", "editorTextFocus"),
    key("testing.debugCurrentFile", "mod+f", "editorTextFocus"),
    key("testing.coverageCurrentFile", "mod+shift+f", "editorTextFocus"),
    key("testing.reRunFailTests", "e"),
    key("testing.debugFailTests", "mod+e"),
    key("testing.reRunLastRun", "l"),
    key("testing.debugLastRun", "mod+l"),
    key("testing.coverageLastRun", "mod+shift+l"),
    key("testing.cancelRun", "mod+x"),
    key("testing.refreshTests", "mod+r"),
    key("testing.showMostRecentOutput", "mod+o"),
  ]);
}

async function toggleContinuous(test: TestNode | undefined): Promise<void> {
  const going = continuousFor(test?.key);
  if (going) going.stop();
  else await startContinuous(test);
}

// ---- Views ----

export function startTesting(): void {
  registerTestingSettings();
  registerCommands();
  registerFilterCommands();
  const has = () => controllers.value.length > 0;
  registerViewContainer({
    id: CONTAINER,
    title: "Testing",
    icon: "beaker",
    order: 6,
    available: has,
    render: () => <Panes container={CONTAINER} />,
    badge: () => badgeCount((void configuration.version.value, settingValue<string>("testing.countBadge", "failed"))),
    badgeLabel: (count) => `${count} ${settingValue<string>("testing.countBadge", "failed")} ${count === 1 ? "test" : "tests"}`,
  });
  registerPane({ id: VIEW, container: CONTAINER, name: "Test Explorer", size: 3 });
  registerPane({ id: COVERAGE, container: CONTAINER, name: "Test Coverage", when: "testing.isTestCoverageOpen", size: 2 });
  setPaneContent(VIEW, { render: () => <TestingView />, actions: () => <TestingActions /> });
  setPaneContent(COVERAGE, {
    render: () => <CoverageView />,
    actions: () => (
      <button type="button" class="action-button" title="Close Coverage" aria-label="Close Coverage" onClick={() => (shownCoverage.value = undefined)}>
        <Codicon name="close" />
      </button>
    ),
  });
  registerPanelView({ id: PANEL, title: "Test Results", order: 45, render: () => <TestResults />, actions: () => <TestResultsActions />, available: () => has() || results.value.length > 0 }, { id: "workbench.action.testing.toggleResults", title: "Toggle Test Results", category: CATEGORY });

  const keys = {
    canRefresh: createContextKey("testing.canRefresh", false),
    run: createContextKey("testing.hasRunnableTests", false),
    debug: createContextKey("testing.hasDebuggableTests", false),
    coverage: createContextKey("testing.hasCoverableTests", false),
    running: createContextKey("testing.isRunning", false),
    results: createContextKey("testing.hasAnyResults", false),
    covered: createContextKey("testing.isTestCoverageOpen", false),
  };
  effect(() => {
    void resultsVersion.value;
    keys.canRefresh.set(controllers.value.some(({ refreshable }) => refreshable));
    keys.run.set(anyProfile("run"));
    keys.debug.set(anyProfile("debug"));
    keys.coverage.set(anyProfile("coverage"));
    keys.running.set(results.value.some(({ ended }) => !ended));
    keys.results.set(results.value.length > 0);
    keys.covered.set(shownCoverage.value !== undefined);
  });

  const opens = (when: string) => settingValue<string>("testing.automaticallyOpenTestResults", "openOnTestStart") === when;
  hooks.started = (result) => {
    if (opens("openOnTestStart")) openPanel(PANEL, false);
    if (opens("openExplorerOnTestStart")) revealPane(VIEW, false);
    void showResult(result);
  };
  hooks.failed = () => {
    if (opens("openOnTestFailure")) openPanel(PANEL, false);
  };
  followTests();
  followCoverage();
  startTestEditor();
}
