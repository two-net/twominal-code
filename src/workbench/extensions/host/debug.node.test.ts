// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Debugging with extensions (SRS EXT-5, EXT-6) with the real extension host
// and real adapters, which debug a program that is made up.

import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { removeFolder, temporaryFolder } from "../../../temporary.node";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { useTestShells } from "./testShells.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { TOY_ADAPTER } from "../../../extension-host/node/toyAdapter.node";
import { executeCommand } from "../../commands";
import { canDebugLanguage, debuggerFor } from "../../debug/adapters";
import { addConfiguration, breakpoints, debugState, focusedFrame, focusedSession, sessions, startDebugging, stopAll } from "../../debug/debugService";
import { repl } from "../../debug/repl";
import { editors, inputPath } from "../../editor/editors";
import { notificationList } from "../../notifications/notifications";
import { currentQuickInput, type QuickPickItem } from "../../quickinput/quickinput";
import { results } from "../../testing/results";
import { runTests } from "../../testing/runTests";
import { controllers } from "../../testing/tests";

let home: string;
let folder: string;
let opened: TestWindow;

const ext = async <T = unknown>(body: string, args: object = {}): Promise<T> => JSON.parse((await opened.run("run", `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder, home, ...args })) as string) as T;
const seen = <T = unknown[]>() => ext<T>("return seen.splice(0)");
const settled = { timeout: 20_000, interval: 20 };
const stopped = () => vi.waitFor(() => expect(debugState.value).toBe("stopped"), settled);
const said = () => notificationList.value.at(-1)?.message;
const printed = () => repl.items.value.map(({ text }) => text);

const activePath = () => {
  const input = editors.activeInput;
  return input && inputPath(input);
};
/** Opens a file, and waits until it is drawn. */
const show = async (path: string) => {
  await editors.openFile(path);
  await vi.waitFor(() => expect(editors.activeCodeEditor()?.getModel()?.uri.fsPath).toBe(path), settled);
};

const choose = async (label: string) => {
  const items = await vi.waitFor(() => {
    const all: readonly QuickPickItem[] = currentQuickInput.value?.items.value ?? [];
    if (!all.some((item) => item.label === label)) throw new Error(`Only ${all.map((item) => item.label).join(", ")}`);
    return all;
  }, settled);
  currentQuickInput.value!.onAccept!(items.find((item) => item.label === label)!, { sideways: false } as never);
  return items.map((item) => item.label);
};

const PROGRAM = `${RUNNER}
  const { Toy, serve } = require("./adapter.js");
  const { debug } = vscode;
  const first = exports.activate;
  exports.activate = (context) => {
    first(context);
    class Inline {
      #sent = new vscode.EventEmitter();
      onDidSendMessage = this.#sent.event;
      #toy = new Toy((message) => this.#sent.fire(message));
      handleMessage(message) { this.#toy.handle(message); }
      dispose() { seen.push("disposed"); }
    }
    debug.registerDebugAdapterDescriptorFactory("toy", { createDebugAdapterDescriptor: async ({ configuration }, executable) => {
      const program = context.asAbsolutePath("adapter.js");
      switch (configuration.how) {
        case "program": return new vscode.DebugAdapterExecutable("node", [program], { env: { TOY: "from the extension" }, cwd: configuration.cwd });
        case "server": return new vscode.DebugAdapterServer(await serve(0));
        case "pipe": return new vscode.DebugAdapterNamedPipeServer(await serve(configuration.pipe));
        case "nothing": return undefined;
        case "broken": throw new Error("The factory is closed.");
        default: return new vscode.DebugAdapterInlineImplementation(new Inline());
      }
    } });
    debug.registerDebugConfigurationProvider("toy", {
      provideDebugConfigurations: () => [{ type: "toy", request: "launch", name: "From the extension", program: "\${workspaceFolder}/a.toy" }],
      resolveDebugConfiguration: (folder, config) => {
        kept.asked = { folder: folder?.name, config: { ...config } };
        if (config.name === "stay") return undefined;
        if (config.name === "look") return null;
        if (config.name === "bad") throw new Error("This is no configuration.");
        if (!config.type && !config.request && !config.name) {
          const document = vscode.window.activeTextEditor?.document;
          if (document?.languageId !== "toy") return config;
          return { ...config, type: "toy", name: "Current file", request: "launch", program: "\${file}" };
        }
        return { ...config, first: true };
      },
      resolveDebugConfigurationWithSubstitutedVariables: (folder, config) => ({ ...config, last: config.program }),
    });
    debug.registerDebugConfigurationProvider("toy", { provideDebugConfigurations: (folder) => [{ type: "toy", request: "launch", name: "Made for " + folder.name, program: "/made.toy" }] }, vscode.DebugConfigurationProviderTriggerKind.Dynamic);
    vscode.commands.registerCommand("toy.pick", (config) => (seen.push(["picked for", config.name]), "picked"));
    for (const event of ["onDidStartDebugSession", "onDidTerminateDebugSession"]) debug[event]((session) => seen.push([event.slice(5, 10), session.name]));
    debug.onDidReceiveDebugSessionCustomEvent(({ session, event, body }) => seen.push([event, session.name, body]));
  };`;

const toy = (name: string, more: object = {}) => ({ type: "toy", request: "launch", name, program: "${workspaceFolder}${/}a.toy", ...more });
const LAUNCH = {
  version: "0.2.0",
  configurations: [
    toy("plain", { pid: "${command:pick}" }),
    toy("program", { how: "program", cwd: "${workspaceFolder}" }),
    toy("server", { how: "server" }),
    toy("pipe", { how: "pipe", pipe: process.platform === "win32" ? `\\\\.\\pipe\\twominal-${process.pid}` : "${workspaceFolder}/pipe" }),
    toy("nothing", { how: "nothing" }),
    toy("broken", { how: "broken" }),
    toy("refused", { refuse: true }),
    toy("stay"),
    toy("look"),
    toy("bad"),
    { type: "declared", request: "launch", name: "declared", program: "${file}" },
    { type: "cppdbg", request: "launch", name: "microsoft" },
    { type: "unheard", request: "launch", name: "unheard" },
  ],
};

beforeAll(async () => {
  home = await temporaryFolder("debug");
  folder = join(home, "work");
  await writeFiles(folder, { ".vscode/launch.json": JSON.stringify(LAUNCH), "a.toy": "x = 1\nsize = x\nx.size\n", "b.txt": "nothing" });
  useTestShells();
  Object.assign(world.handlers, { debug_find_adapter: () => null, dap_kill_window: () => undefined });
  const attributes = { launch: { required: ["program"], properties: { program: { type: "string" } } } };
  const { path } = await makeExtension(join(home, "extensions"), "toys", {
    manifest: {
      activationEvents: ["onCommand:run", "onDebugDynamicConfigurations:toy"],
      contributes: {
        commands: [{ command: "run", title: "Run" }, { command: "toy.pick", title: "Pick" }],
        languages: [{ id: "toy", extensions: [".toy"] }],
        breakpoints: [{ language: "toy" }],
        debuggers: [
          { type: "toy", label: "Toys", languages: ["toy"], variables: { pick: "toy.pick" }, configurationAttributes: attributes, configurationSnippets: [{ label: "Toys: Launch", description: "Runs a toy", body: { type: "toy", request: "launch", name: "${2:Launch}", program: '^"\\${workspaceFolder}/${1:a.toy}"' } }] },
          { type: "declared", label: "Declared", program: "./adapter.js", runtime: "node" },
          { type: "off", label: "Off", when: "never.holds" },
        ],
      },
    },
    files: { "extension.js": PROGRAM, "adapter.js": TOY_ADAPTER },
  });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(path)], launch: launchHost, settings: { "debug.focusWindowOnBreak": false } });
  (await import("../../debug/debugContribution")).startDebug();
  await vi.waitFor(() => ext(""), settled);
}, 60_000);
afterAll(async () => {
  await opened?.dispose();
  await removeFolder(home);
});
beforeEach(async () => {
  await stopAll();
  await vi.waitFor(() => expect(sessions.value).toEqual([]), settled);
  breakpoints.removeAll();
  repl.clear();
  await ext("for (const one of kept.listening ?? []) one.dispose(); kept.listening = []; seen.length = 0");
});

describe("debuggers of extensions", () => {
  it("are known by what their manifest says", () => {
    expect(debuggerFor("toy")).toMatchObject({ label: "Toys", extension: "test.toys", languages: ["toy"], dynamic: true });
    expect(debuggerFor("off")).toBeUndefined();
    expect(canDebugLanguage("toy")).toBe(true);
    // "Declared" names no language, which does not mean all of them.
    expect(canDebugLanguage("plaintext")).toBe(false);
  });

  it("run a configuration from launch.json, completed by their extension", async () => {
    expect(await startDebugging({ name: "plain" })).toBe(true);
    await stopped();
    const program = join(folder, "a.toy");
    expect(await ext("return kept.asked")).toMatchObject({ folder: "work", config: { program: "${workspaceFolder}${/}a.toy" } });
    expect(focusedSession.value!.configuration).toMatchObject({ first: true, program, last: program, pid: "picked" });
    expect(focusedFrame.value).toMatchObject({ name: "top", line: 2 });
    expect(printed()).toContain(`runs ${program}`);
    expect(await ext("const { activeDebugSession: s } = vscode.debug; return [s.type, s.name, s.workspaceFolder.name, s.configuration.last]")).toEqual(["toy", "plain", "work", program]);
    expect(await ext("const item = vscode.debug.activeStackItem; return [item.constructor.name, item.threadId, item.frameId, item.session === vscode.debug.activeDebugSession]")).toEqual(["DebugStackFrame", 1, 7, true]);

    expect(await ext("return await vscode.debug.activeDebugSession.customRequest('ask', { a: 1 })")).toMatchObject({ got: { a: 1 } });
    expect(await ext("return vscode.debug.activeDebugSession.customRequest('dance').catch((error) => error.message)")).toBe("It cannot dance.");
    await ext("vscode.debug.activeDebugSession.name = 'renamed'; vscode.debug.activeDebugConsole.appendLine('from the extension')");
    await vi.waitFor(() => expect(focusedSession.value!.name).toBe("renamed"), settled);
    expect(printed()).toContain("from the extension");

    await executeCommand("workbench.action.debug.continue");
    await vi.waitFor(() => expect(sessions.value).toEqual([]), settled);
    expect(await ext("return [vscode.debug.activeDebugSession, vscode.debug.activeStackItem]")).toEqual([null, null]);
    expect(await seen()).toEqual([["picked for", "plain"], ["Start", "plain"], ["toyEvent", "plain", { n: 1 }], "disposed", ["Termi", "renamed"]]);
  });

  it.each(["program", "server", "pipe"])("reach an adapter that is a %s", async (name) => {
    expect(await startDebugging({ name })).toBe(true);
    await stopped();
    const answer = await ext<{ env?: string; cwd: string }>("return await vscode.debug.activeDebugSession.customRequest('ask')");
    if (name === "program") expect(answer).toMatchObject({ env: "from the extension", cwd: folder });
    await ext("await vscode.debug.stopDebugging()");
    await vi.waitFor(() => expect(sessions.value).toEqual([]), settled);
  });

  it("can have their adapter named in the manifest alone", async () => {
    await show(join(folder, "a.toy"));
    expect(await startDebugging({ name: "declared" })).toBe(true);
    await stopped();
    expect(focusedSession.value!.configuration.program).toBe(join(folder, "a.toy"));
  });

  it("say what is wrong", async () => {
    const trouble = async (name: string) => {
      expect(await startDebugging({ name })).toBe(false);
      return said();
    };
    expect(await trouble("nothing")).toBe("Cannot find the debug adapter of type 'toy': no extension says where it is.");
    expect(await trouble("broken")).toBe("The factory is closed.");
    expect(await trouble("bad")).toBe("This is no configuration.");
    expect(await trouble("refused")).toBe("It does not want to.");
    expect(await trouble("microsoft")).toContain("only in Microsoft's own products");
    expect(await trouble("unheard")).toContain("Configured debug type 'unheard' is not supported.");
    expect(sessions.value).toEqual([]);
    expect(await ext("return seen.filter(([what]) => what === 'Start')")).toEqual([]);

    const before = notificationList.value.length;
    expect(await startDebugging({ name: "stay" })).toBe(false);
    expect(notificationList.value).toHaveLength(before);
    expect(await startDebugging({ name: "look" })).toBe(false);
    expect(activePath()).toBe(join(folder, ".vscode", "launch.json"));
  });

  it("make configurations for the workspace as it is", async () => {
    const done = executeCommand("workbench.action.debug.selectandstart");
    expect(await choose("Toys...")).toContain("plain");
    await choose("Made for work");
    await done;
    await stopped();
    expect(focusedSession.value!.configuration).toMatchObject({ program: "/made.toy", first: true });
    await stopAll();
    await vi.waitFor(() => expect(sessions.value).toEqual([]), settled);
    // It is the selected one now.
    expect(await startDebugging()).toBe(true);
    expect(focusedSession.value!.name).toBe("Made for work");
  });

  it("debug the active file without a launch.json, or begin one", async () => {
    const path = join(folder, ".vscode", "launch.json");
    await rm(path);
    const { refreshLaunchChoices, selectChoice } = await import("../../debug/debugService");
    const toMade = (await import("../../debug/debugService")).launchChoices.value.find(({ config }) => config)!;
    await refreshLaunchChoices();
    selectChoice(undefined);
    await show(join(folder, "a.toy"));
    const picking = startDebugging();
    await choose("Toys");
    expect(await picking).toBe(true);
    await stopped();
    expect(await ext("return kept.asked")).toEqual({ folder: "work", config: {} });
    expect(focusedSession.value!.configuration).toMatchObject({ name: "Current file", program: join(folder, "a.toy") });
    await stopAll();

    await show(join(folder, "b.txt"));
    selectChoice(undefined);
    const beginning = startDebugging();
    await choose("Toys");
    expect(await beginning).toBe(false);
    expect((JSON.parse((await readFile(path, "utf8")).replace(/^\s*\/\/.*$/gm, "")) as typeof LAUNCH).configurations).toEqual([{ type: "toy", request: "launch", name: "From the extension", program: "${workspaceFolder}/a.toy" }]);

    const adding = addConfiguration(undefined, folder);
    expect(await choose("Toys: Launch")).toEqual(["Toys: Launch"]);
    await adding;
    const model = editors.activeCodeEditor()!.getModel()!;
    const { configurations } = JSON.parse(model.getValue().replace(/^\s*\/\/.*$/gm, "")) as { configurations: { name: string; program: string }[] };
    expect(configurations.map(({ name, program }) => [name, program])).toEqual([["Launch", "${workspaceFolder}/a.toy"], ["From the extension", "${workspaceFolder}/a.toy"]]);
    expect(model.getValueInRange(editors.activeCodeEditor()!.getSelection()!)).toBe("a.toy");
    // Starting saves it.
    model.setValue(JSON.stringify(LAUNCH));
    expect(await startDebugging({ name: "plain" })).toBe(true);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(LAUNCH);
    selectChoice(toMade);
  });
});

describe("extensions that debug", () => {
  it("start sessions of their own, also under others", async () => {
    expect(await ext(`
      const { debug } = vscode;
      const [work] = vscode.workspace.workspaceFolders;
      const a = await debug.startDebugging(work, "plain");
      const parentSession = debug.activeDebugSession;
      const b = await debug.startDebugging(undefined, { type: "toy", request: "launch", name: "child", program: "/b.toy" }, { parentSession, lifecycleManagedByParent: true, compact: true, suppressDebugToolbar: true });
      const c = await debug.startDebugging(work, "not there").then(undefined, ({ message }) => message);
      return [a, b, c];`)).toEqual([true, true, expect.stringContaining("not there")]);
    expect(sessions.value.map(({ name, parent, options }) => [name, parent?.name, options.compact, options.hideToolbar])).toEqual([["plain", undefined, undefined, undefined], ["child", "plain", true, true]]);
    // The parent manages it, so both end.
    await executeCommand("workbench.action.debug.stop");
    await vi.waitFor(() => expect(sessions.value).toEqual([]), settled);
    expect(await ext("return seen.filter(([what]) => what === 'Termi').length")).toBe(2);
  });

  it("end a session with the test run that it belongs to", async () => {
    await ext(`
      const tests = vscode.tests.createTestController("debugged", "Debugged"); const one = tests.createTestItem("one", "One"); tests.items.add(one);
      tests.createRunProfile("Debug", vscode.TestRunProfileKind.Debug, async (request) => {
        const run = tests.createTestRun(request); run.started(one);
        const over = new Promise((done) => vscode.debug.onDidTerminateDebugSession(done));
        await vscode.debug.startDebugging(undefined, { type: "toy", request: "launch", name: "a test", program: args.folder + "/a.toy" }, { testRun: run });
        await over; run.skipped(one); run.end(); tests.dispose();
      });`);
    await vi.waitFor(() => expect(controllers.value[0]?.profiles).toHaveLength(1), settled);
    const running = runTests("debug");
    await vi.waitFor(() => expect(sessions.value.map((session) => session.title.value)).toEqual(["a test"]), settled);
    const [result] = results.value;
    result!.cancel();
    await running;
    await vi.waitFor(() => expect([sessions.value, result!.ended]).toEqual([[], true]), settled);
    expect([...result!.tests.values()].map(({ state }) => state)).toEqual(["skipped"]);
  });

  it("hear what is said between the app and any adapter", async () => {
    await ext(`
      const log = (name) => (value) => seen.push([name, value?.command ?? value?.event ?? value ?? null]);
      kept.listening = [vscode.debug.registerDebugAdapterTrackerFactory("*", { createDebugAdapterTracker: (session) => session.name === "declared" ? undefined : ({ onWillStartSession: log("start"), onWillReceiveMessage: log("to"), onDidSendMessage: log("from"), onWillStopSession: log("stop"), onExit: log("exit") }) })];`);
    expect(await startDebugging({ name: "program" })).toBe(true);
    await stopped();
    const until = await seen<string[][]>();
    const first = until.filter(([, what]) => what !== "setExceptionBreakpoints").slice(0, 5);
    expect(first.slice(0, 3)).toEqual([["start", null], ["to", "initialize"], ["from", "initialize"]]);
    // These two do not wait for each other.
    expect(first.slice(3).sort()).toEqual([["from", "initialized"], ["to", "launch"]]);
    await expect(focusedSession.value!.client.request("die")).rejects.toThrow("The debug adapter has ended.");
    await vi.waitFor(() => expect(sessions.value).toEqual([]), settled);
    // The views may still have asked for something before.
    expect((await seen<string[][]>()).filter(([what, name]) => what === "exit" || name === "die")).toEqual([["to", "die"], ["exit", 3]]);
    expect(said()).toBe("Debug adapter process has terminated unexpectedly (exit code: 3)");
  });

  it("have the same breakpoints as the app", async () => {
    await ext(`kept.listening = [vscode.debug.onDidChangeBreakpoints(({ added, removed, changed }) => seen.push([added, removed, changed].map((list) => list.map((one) => one.functionName ?? one.location.range.start.line))))];`);
    const path = join(folder, "a.toy");
    const own = breakpoints.add(path, 2, { condition: "x > 0" });
    await vi.waitFor(async () => expect(await ext("return vscode.debug.breakpoints.map((one) => [one.id, one.location.uri.fsPath, one.location.range.start.line, one.condition, one.enabled])")).toEqual([[own.id, path, 1, "x > 0", true]]), settled);
    await ext("kept.same = vscode.debug.breakpoints[0]");
    breakpoints.setEnabled([own], false);
    await vi.waitFor(async () => expect(await ext("return [kept.same.enabled, vscode.debug.breakpoints[0] === kept.same]")).toEqual([false, true]), settled);

    await ext(`
      const { debug, SourceBreakpoint, FunctionBreakpoint, Location, Position, Uri } = vscode;
      kept.mine = new SourceBreakpoint(new Location(Uri.file(args.folder + "/a.toy"), new Position(2, 4)), true, undefined, "3", "hi");
      debug.addBreakpoints([kept.mine, new FunctionBreakpoint("main")]);
      seen.push(debug.breakpoints.length);`);
    await vi.waitFor(() => expect(breakpoints.count.value).toBe(3), settled);
    expect(breakpoints.source.value[1]).toMatchObject({ path, line: 3, column: 5, hitCondition: "3", logMessage: "hi", enabled: true });
    expect(await seen()).toEqual([[[1], [], []], [[], [], [1]], [[2, "main"], [], []], 3]);

    expect(await startDebugging({ name: "plain" })).toBe(true);
    await stopped();
    expect(await ext("return await vscode.debug.activeDebugSession.getDebugProtocolBreakpoint(kept.mine)")).toEqual({ id: 100, verified: true, line: 3, message: "toy" });
    await ext("vscode.debug.removeBreakpoints([kept.mine])");
    await vi.waitFor(() => expect(breakpoints.count.value).toBe(2), settled);
    // What the app tells in answer says nothing new.
    expect((await seen()).filter((one) => Array.isArray(one) && Array.isArray(one[0]))).toEqual([[[], [2], []]]);
  });

  it("find the sources that only the adapter has", async () => {
    await startDebugging({ name: "plain" });
    await stopped();
    expect(
      await ext(`
        const { asDebugSourceUri } = vscode.debug;
        const session = vscode.debug.activeDebugSession;
        const uri = asDebugSourceUri({ name: "made.toy", path: "inner/made.toy", sourceReference: 5 }, session);
        const document = await vscode.workspace.openTextDocument(uri);
        let missing; try { asDebugSourceUri({}); } catch (error) { missing = error.message; }
        return [uri.scheme, document.getText(), document.languageId, asDebugSourceUri({ path: "/a/b" }).toString(), asDebugSourceUri({ path: "made:/x" }).toString(), missing];`),
    ).toEqual(["debug", "made text 5", "toy", "file:///a/b", "made:/x", "Cannot create a uri from a source without a path or a reference."]);
    const { focusedThread, openFrame } = await import("../../debug/debugService");
    await openFrame(focusedSession.value!, focusedThread.value!.frames.value[1]!, false);
    await vi.waitFor(() => expect(editors.activeCodeEditor()?.getModel()?.getValue()).toBe("made text 5"), settled);
  });

  it("say what values stand beside the lines, and what is under the mouse", async () => {
    await ext(`kept.listening = [
      vscode.languages.registerInlineValuesProvider("toy", { provideInlineValues: (document, range, { frameId, stoppedLocation }) => [
        new vscode.InlineValueText(new vscode.Range(0, 0, 0, 1), "frame " + frameId + " at " + stoppedLocation.start.line),
        new vscode.InlineValueVariableLookup(new vscode.Range(1, 0, 1, 4), "SIZE", false),
        new vscode.InlineValueEvaluatableExpression(new vscode.Range(1, 7, 1, 8)),
      ] }),
      vscode.languages.registerEvaluatableExpressionProvider("toy", { provideEvaluatableExpression: (document, position) => new vscode.EvaluatableExpression(document.lineAt(position).range, "whole") }),
    ];`);
    await startDebugging({ name: "plain" });
    await stopped();
    const editor = await vi.waitFor(() => {
      const found = editors.activeCodeEditor()!;
      expect(found.getModel()!.uri.fsPath).toBe(join(folder, "a.toy"));
      return found;
    }, settled);
    const shown = () => editor.getModel()!.getAllDecorations().flatMap(({ range, options }) => (options.after?.inlineClassName === "debug-inline-value" ? [[range.startLineNumber, options.after.content]] : []));
    await vi.waitFor(() => expect(shown()).toEqual([[1, "frame 7 at 1"], [2, "SIZE = 20, x = <x>"]]), settled);
    const { languageFeatures } = await import("../../../editor-core/languageFeatures");
    const { monaco } = await import("../../../editor-core/monaco");
    const { getHover } = { getHover: () => Promise.all(languageFeatures().hoverProvider.ordered(editor.getModel()!).map((provider) => provider.provideHover(editor.getModel()! as never, new monaco.Position(3, 2) as never, new monaco.CancellationTokenSource().token))) };
    expect(JSON.stringify(await getHover())).toContain("<whole>");
    await executeCommand("workbench.action.debug.continue");
    await vi.waitFor(() => expect(shown()).toEqual([]), settled);
  });

  it("lose their sessions with the host", async () => {
    await startDebugging({ name: "plain" });
    await stopped();
    await executeCommand("workbench.action.restartExtensionHost").catch(() => undefined);
    const { restartExtensions } = await import("./hostService");
    await restartExtensions();
    await vi.waitFor(() => expect(sessions.value).toEqual([]), settled);
    await vi.waitFor(() => ext(""), settled);
    expect(await startDebugging({ name: "plain" })).toBe(true);
  });
});
