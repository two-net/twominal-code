// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Tests of extensions (SRS EXT-6) with the real extension host: the tree,
// runs, messages, coverage, and the menus.

import { h, render } from "preact";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { testKey } from "../../../extension-host/protocol/tests";
import { executeCommand } from "../../commands";
import { configuration } from "../../config/configuration";
import { editors, inputPath } from "../../editor/editors";
import { notificationList } from "../../notifications/notifications";
import { currentQuickInput } from "../../quickinput/quickinput";
import { shownCoverage } from "../../testing/coverage";
import { CoverageView } from "../../testing/CoverageView";
import { failedTests, results, stateOf } from "../../testing/results";
import { startTesting } from "../../testing/testingContribution";
import { filterText, menuOf, model, TestingActions, TestingView } from "../../testing/TestingView";
import { TestResults } from "../../testing/TestResults";
import { controllers, findTest, testAt, type TestNode } from "../../testing/tests";
import { openViewContainer, viewContainers } from "../../views/views";
import { monaco } from "../../../editor-core/monaco";

let home: string;
let folder: string;
let opened: TestWindow;
const ext = async <T = unknown>(body: string): Promise<T> => JSON.parse((await opened.run("run", `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder })) as string) as T;
const settled = { timeout: 20_000, interval: 20 };
const key = (...ids: string[]) => testKey(["toy", ...ids]);
const test = (...ids: string[]): TestNode => findTest(key(...ids))!;
let turn = 0;
const state = (...ids: string[]) => stateOf(test(...ids), `${++turn}`);
const last = () => results.value[0]!;
const ended = () => vi.waitFor(() => expect(last().ended).toBe(true), settled);
const rows = () => model.rows().map((node) => `${"  ".repeat(node.depth)}${"key" in node.value ? node.value.info.label : node.value.label}`);
const drawn = (view: () => ReturnType<typeof h>) => {
  const root = document.createElement("div");
  render(h(view, {}), root);
  return root;
};

const ADD = `
  const item = (id, label, line, parent) => {
    const one = kept.toy.createTestItem(id, label, vscode.Uri.file(args.folder + "/a.test.js"));
    one.range = new vscode.Range(line, 0, line + 1, 0);
    (parent ? parent.children : kept.toy.items).add(one);
    return one;
  };`;

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-tests-")));
  folder = join(home, "work");
  await writeFiles(folder, { "a.test.js": "suite\nadds\n\nfails\n\nslow\n\n", "lib/a.js": "one\ntwo\nthree\n" });
  const { path } = await makeExtension(join(home, "extensions"), "toy", {
    manifest: {
      activationEvents: ["*"],
      contributes: {
        commands: [{ command: "toy.item", title: "Toy Item" }, { command: "toy.message", title: "Toy Message" }, { command: "toy.gutter", title: "Toy Gutter" }],
        menus: {
          "testing/item/context": [{ command: "toy.item", when: "controllerId == toy && testId == adds" }],
          "testing/item/gutter": [{ command: "toy.gutter" }],
          "testing/message/context": [{ command: "toy.message", when: "testMessage == snapshot" }],
        },
      },
    },
    files: { "extension.js": RUNNER },
  });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(path)], launch: launchHost });
  startTesting();
  await vi.waitFor(() => ext(""), settled);
}, 60_000);
afterAll(async () => {
  await opened?.dispose();
  await rm(home, { recursive: true, force: true });
});
beforeEach(() => {
  world.menu = [];
});

describe("the tests of an extension", () => {
  it("come into the view as they are found", async () => {
    expect(viewContainers.value.some(({ title }) => title === "Testing")).toBe(false);
    await ext(`
      kept.toy = vscode.tests.createTestController("toy", "Toy");
      ${ADD}
      kept.toy.resolveHandler = async (item) => { seen.push(item ? item.id : "top"); if (item) { const one = kept.toy.createTestItem("late", "Late"); item.children.add(one); } };
      const suite = item("suite", "Suite", 0);
      item("fails", "fails", 3, suite); item("adds", "adds", 1, suite).tags = [new vscode.TestTag("quick")]; item("slow", "slow", 5, suite);
      const lazy = kept.toy.createTestItem("lazy", "Lazy"); lazy.canResolveChildren = true; kept.toy.items.add(lazy);
    `);
    openViewContainer("workbench.view.extension.test", false);
    await vi.waitFor(() => expect(rows()).toEqual(["Lazy", "Suite"]), settled);
    await model.expand(model.node(key("suite"))!);
    // As they are in the file.
    expect(rows()).toEqual(["Lazy", "Suite", "  adds", "  fails", "  slow"]);
    await model.expand(model.node(key("lazy"))!);
    await vi.waitFor(() => expect(rows()).toContain("  Late"), settled);
    expect(await ext("return seen.splice(0)")).toEqual(["top", "lazy"]);
    expect(testAt(monaco.Uri.file(join(folder, "a.test.js")), 5).map(({ info }) => info.label)).toEqual(["fails"]);
  });

  it("stay what they are when the extension makes them again", async () => {
    const before = test("suite", "adds");
    await ext(`
      const copy = (item) => { const one = kept.toy.createTestItem(item.id, item.label, item.uri); one.range = item.range; one.tags = item.tags; one.children.replace([...item.children].map(([, child]) => copy(child))); return one; };
      const suite = copy(kept.toy.items.get("suite"));
      suite.children.get("slow").label = "very slow";
      kept.toy.items.replace([suite]);
    `);
    await vi.waitFor(() => expect(rows()).toEqual(["Suite", "  adds", "  fails", "  very slow"]), settled);
    expect(test("suite", "adds")).toBe(before);
    expect(await ext(`
      const errors = []; const no = (what) => { try { what(); } catch (error) { errors.push(error.message); } };
      const suite = kept.toy.items.get("suite"); const one = kept.toy.createTestItem("x", "X"); const two = kept.toy.createTestItem("x", "X");
      no(() => suite.children.replace([one, two])); no(() => suite.children.add(suite)); no(() => vscode.tests.createTestController("toy", "Again"));
      return [errors, suite.children.size, suite.children.get("adds").parent === suite, suite.parent === undefined, one.parent === undefined];`)).toEqual([
      ["There are two test items with the id 'x'.", "The test item 'suite' cannot be in itself.", "There is a test controller with the id 'toy' already."], 3, true, true, true,
    ]);
  });

  it("can be filtered", async () => {
    filterText.value = "@tag:quick";
    await vi.waitFor(() => expect(rows()).toEqual(["Suite", "  adds"]), settled);
    filterText.value = "suite fail";
    await vi.waitFor(() => expect(rows()).toEqual(["Suite", "  fails"]), settled);
    filterText.value = "@failed";
    await vi.waitFor(() => expect(rows()).toEqual([]), settled);
    expect(drawn(TestingView).textContent).toContain("No tests match the filter.");
    filterText.value = "";
    await vi.waitFor(() => expect(rows()).toHaveLength(4), settled);
  });
});

describe("a run", () => {
  it("shows how each test went, and what failed", async () => {
    await ext(`
      kept.run = kept.toy.createRunProfile("Run", vscode.TestRunProfileKind.Run, async (request, token) => {
        seen.push([request.include?.map((one) => one.id) ?? null, request.profile === kept.run, request.continuous, request.preserveFocus]);
        const run = kept.toy.createTestRun(request, "a run");
        const suite = kept.toy.items.get("suite"); const [adds, fails, slow] = ["adds", "fails", "slow"].map((id) => suite.children.get(id));
        run.enqueued(adds); run.enqueued(fails); run.enqueued(slow);
        run.started(adds); run.appendOutput("\\x1b[32mok\\x1b[0m adds\\r\\n", undefined, adds); run.passed(adds, 12.5);
        const message = vscode.TestMessage.diff("1 is not 2", "2", "1");
        message.location = new vscode.Location(fails.uri, new vscode.Position(3, 2)); message.contextValue = "snapshot";
        message.stackTrace = [new vscode.TestMessageStackFrame("check", fails.uri, new vscode.Position(3, 2)), new vscode.TestMessageStackFrame("runner")];
        run.failed(fails, message, 3); run.errored(fails, new vscode.TestMessage("and it broke"));
        if (kept.wait) { run.started(slow); await new Promise((done) => { token.onCancellationRequested(done); run.token.onCancellationRequested(() => seen.push("cancelled")); }); }
        else run.skipped(slow);
        run.end(); run.passed(slow);
        run.onDidDispose(() => seen.push("disposed"));
      }, true);
    `);
    await vi.waitFor(() => expect(controllers.value[0]!.profiles).toHaveLength(1), settled);
    expect(drawn(TestingActions).querySelector("[title='Run All Tests']")).toBeTruthy();
    await executeCommand("testing.runAll");
    await ended();
    expect(await ext("return seen.splice(0)")).toEqual([[null, true, false, true]]);
    expect([state("suite", "adds"), state("suite", "fails"), state("suite", "slow"), state("suite")]).toEqual(["passed", "errored", "skipped", "errored"]);
    expect(last().counts()).toEqual({ passed: 1, failed: 1, skipped: 1, running: 0 });
    expect(last().tests.get(key("suite", "adds"))).toMatchObject({ duration: 12.5, messages: [] });
    expect(drawn(TestingView).querySelector(".testing-summary")?.textContent).toBe("1/2 tests passed, 1 left out");
    expect(failedTests()).toEqual([key("suite", "fails")]);
    filterText.value = "@failed";
    await vi.waitFor(() => expect(rows()).toEqual(["Suite", "  fails"]), settled);
    filterText.value = "";
  });

  it("has its messages and output in the panel", async () => {
    await executeCommand("testing.showMostRecentOutput");
    await vi.waitFor(() => expect(drawn(TestResults).querySelector(".testing-output")?.textContent).toBe("ok adds\n"), settled);
    await executeCommand("testing.goToNextMessage");
    expect(inputPath(editors.activeInput!)).toBe(join(folder, "a.test.js"));
    const message = () => drawn(TestResults).querySelector(".testing-message")?.textContent;
    expect(message()).toContain("1 is not 2");
    expect(message()).toContain("check (a.test.js:4)");
    expect(drawn(TestResults).querySelector(".testing-diff")).toBeTruthy();
    await executeCommand("testing.goToNextMessage");
    expect(message()).toContain("and it broke");
  });

  it("gives menus the test and the message", async () => {
    await ext(`for (const id of ["item", "gutter"]) vscode.commands.registerCommand("toy." + id, (one) => seen.push([id, one === kept.toy.items.get("suite").children.get(one.id), one.id]));
      vscode.commands.registerCommand("toy.message", ({ test, message }) => seen.push(["message", test.id, message.message, message.contextValue]));`);
    const own = (id: string) => menuOf(test("suite", id)).flatMap((item) => (typeof item === "object" && "label" in item ? [item.label] : []));
    expect(own("adds")).toEqual(["Run Test", "Go to Test", "Reveal in Explorer View", "Show Output"]);
    const { Reference } = await import("../../../extension-host/client/sharedTypes");
    await executeCommand("toy.item", new Reference("testItem", key("suite", "adds")));
    await executeCommand("toy.message", new Reference("testMessage", [[...last().known.keys()][0], key("suite", "fails"), 0]));
    expect(await ext("return seen.splice(0)")).toEqual([["item", true, "adds"], ["message", "fails", "1 is not 2", "snapshot"]]);
  });

  it("marks the tests and the failures in the editor", async () => {
    await editors.openFile(join(folder, "a.test.js"));
    const text = await vi.waitFor(() => {
      const found = editors.activeCodeEditor()?.getModel();
      if (!found) throw new Error("Not drawn yet");
      return found;
    }, settled);
    const shown = () => text.getAllDecorations().flatMap(({ range, options }) => (options.glyphMarginClassName?.includes("testing-glyph") ? [`${range.startLineNumber} ${/codicon-([a-z-]+)/.exec(options.glyphMarginClassName)![1]}`] : options.after ? [`${range.startLineNumber} ${options.after.content.trim()}`] : []));
    await vi.waitFor(() => expect(shown().sort()).toEqual(["1 issues", "2 pass", "4 1 is not 2", "4 issues", "6 debug-step-over"]), settled);
    await configuration.update("testing.gutterEnabled", false);
    await vi.waitFor(() => expect(shown()).toEqual(["4 1 is not 2"]), settled);
    await configuration.update("testing.gutterEnabled", undefined);
  });

  it("ends when the user wants it to, and leaves no test running", async () => {
    await ext("kept.wait = true; seen.length = 0");
    const running = executeCommand("testing.runAction", key("suite"));
    await vi.waitFor(() => expect(state("suite", "slow")).toBe("running"), settled);
    expect(drawn(TestingActions).querySelector("[title='Cancel Test Run']")).toBeTruthy();
    await executeCommand("testing.cancelRun");
    await running;
    await ended();
    expect(notificationList.value).toEqual([]);
    // As it was before.
    expect(state("suite", "slow")).toBe("skipped");
    expect(await ext("kept.wait = false; return seen.splice(0)")).toEqual([[["suite"], true, false, true], "cancelled"]);
    await executeCommand("testing.reRunFailTests");
    expect(await ext("return seen.splice(0)")).toEqual([[["fails"], true, false, true]]);
    await executeCommand("testing.clearTestResults");
    expect([results.value, state("suite")]).toEqual([[], undefined]);
    await vi.waitFor(async () => expect(await ext("return seen.filter((one) => one === 'disposed').length")).toBe(3), settled);
  });

  it("may be the extension's own idea", async () => {
    await ext(`
      const adds = kept.toy.items.get("suite").children.get("adds");
      const run = kept.own = kept.toy.createTestRun(new vscode.TestRunRequest([adds]), "Watching", false);
      run.started(adds); seen.length = 0; seen.push(run.isPersisted, run.name); run.token.onCancellationRequested(() => { seen.push("cancelled"); run.passed(adds); run.end(); });
    `);
    await vi.waitFor(() => expect([last()?.name, state("suite", "adds")]).toEqual(["Watching", "running"]), settled);
    await executeCommand("testing.cancelRun");
    await ended();
    expect([state("suite", "adds"), await ext("return seen.splice(0)")]).toEqual(["passed", [false, "Watching", "cancelled"]]);
    await ext(`kept.toy.invalidateTestResults(kept.toy.items.get("suite"))`);
    const { isOutdated } = await import("../../testing/results");
    await vi.waitFor(() => expect(isOutdated(key("suite", "adds"))).toBe(true), settled);
  });

  it("says when an extension fails at it", async () => {
    await ext(`kept.bad = kept.toy.createRunProfile("Bad", vscode.TestRunProfileKind.Debug, () => { throw new Error("no debugger"); }); kept.bad.tag = new vscode.TestTag("quick");`);
    await vi.waitFor(() => expect(controllers.value[0]!.profiles).toHaveLength(2), settled);
    // Only one test has the profile's tag.
    await executeCommand("testing.debugAction", key("suite", "fails"));
    expect(notificationList.value.at(-1)!.message).toBe("No tests can be debugged here.");
    await executeCommand("testing.debugAll");
    expect(notificationList.value.at(-1)!.message).toBe("The tests of Toy cannot be run: no debugger");
    expect(last().ended).toBe(true);
  });

  it("goes on by itself, until that is turned off", async () => {
    await ext(`kept.run.supportsContinuousRun = true; seen.length = 0; kept.wait = true;`);
    await vi.waitFor(() => expect(controllers.value[0]!.profiles[0]!.continuous).toBe(true), settled);
    await executeCommand("testing.toggleContinuousRun");
    await vi.waitFor(() => expect(state("suite", "slow")).toBe("running"), settled);
    expect(last().name).toContain("(continuous)");
    await executeCommand("testing.toggleContinuousRun");
    await ended();
    expect(await ext("kept.wait = false; return seen.splice(0)")).toEqual([[null, true, true, true], "cancelled"]);
  });
});

describe("coverage", () => {
  it("is shown by folder, and by line in the editor", async () => {
    await ext(`
      kept.cover = kept.toy.createRunProfile("Coverage", vscode.TestRunProfileKind.Coverage, (request) => {
        const run = kept.toy.createTestRun(request);
        const details = [new vscode.StatementCoverage(2, new vscode.Position(0, 0)), new vscode.StatementCoverage(0, new vscode.Range(1, 0, 1, 3)), new vscode.DeclarationCoverage("f", true, new vscode.Position(2, 0))];
        kept.file = vscode.FileCoverage.fromDetails(vscode.Uri.file(args.folder + "/lib/a.js"), details); kept.details = details;
        run.addCoverage(kept.file); run.end();
      });
      kept.cover.loadDetailedCoverage = async (run, file) => { seen.push(file === kept.file); return kept.details; };
    `);
    await vi.waitFor(() => expect(controllers.value[0]!.profiles).toHaveLength(3), settled);
    await executeCommand("testing.coverageAll");
    await ended();
    await vi.waitFor(() => expect(shownCoverage.value?.coverage.size).toBe(1), settled);
    const view = await vi.waitFor(() => {
      const root = drawn(CoverageView);
      if (root.querySelectorAll(".tree-row").length !== 2) throw new Error("Not there yet");
      return root;
    }, settled);
    expect([...view.querySelectorAll(".tree-row")].map((row) => row.textContent)).toEqual(["lib66.66%", "a.js66.66%"]);
    await editors.openFile(join(folder, "lib/a.js"));
    const text = await vi.waitFor(() => {
      const found = editors.activeCodeEditor()?.getModel();
      if (!found?.uri.path.endsWith("a.js")) throw new Error("Not drawn yet");
      return found;
    }, settled);
    const lines = () => text.getAllDecorations().flatMap(({ range, options }) => /testing-coverage-([a-z]+)/.exec(options.linesDecorationsClassName ?? "")?.[1]?.concat(` ${range.startLineNumber}`) ?? []);
    await vi.waitFor(() => expect(lines()).toEqual(["covered 1", "uncovered 2", "covered 3"]), settled);
    await executeCommand("testing.coverage.close");
    await vi.waitFor(() => expect(lines()).toEqual([]), settled);
  });
});

describe("the ways to run tests", () => {
  it("can be chosen, configured and looked for again", async () => {
    await ext(`
      kept.other = kept.toy.createRunProfile("Other", vscode.TestRunProfileKind.Run, (request) => { seen.push("other"); kept.toy.createTestRun(request).end(); });
      kept.other.configureHandler = () => seen.push("configure"); kept.other.onDidChangeDefault((now) => seen.push(["default", now, kept.other.isDefault]));
      kept.toy.refreshHandler = () => seen.push("refresh"); seen.length = 0;
    `);
    await vi.waitFor(() => expect(controllers.value[0]!).toMatchObject({ refreshable: true, profiles: { length: 4 } }), settled);
    await executeCommand("testing.refreshTests");
    await executeCommand("testing.configureProfile");
    const pick = async (label: string) => {
      const found = await vi.waitFor(() => {
        const item = currentQuickInput.value?.items.value.find((one) => one.label === label);
        if (!item) throw new Error("Not there yet");
        return item;
      }, settled);
      currentQuickInput.value!.onAccept!(found, { sideways: false } as never);
    };
    const choosing = executeCommand("testing.selectDefaultTestProfiles");
    await pick("Run");
    await pick("Other");
    await choosing;
    await executeCommand("testing.runAll");
    expect(await ext("return seen.splice(0)")).toEqual(["refresh", "configure", ["default", true, true], "other"]);
  });

  it("go with their controller", async () => {
    await ext("kept.toy.dispose()");
    await vi.waitFor(() => expect(controllers.value).toEqual([]), settled);
    await vi.waitFor(() => expect(rows()).toEqual([]), settled);
  });
});
