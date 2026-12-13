// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// Tasks of extensions (SRS EXT-6) with the real extension host. Their
// programs are made up: the test says what they write.

import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, type TestWindow } from "./testWindow.node";
import { lastShell, shells, showTerminals, useTestShells } from "./testShells.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { readMarkers } from "../../markers/markers";
import { notificationList } from "../../notifications/notifications";
import { currentQuickInput, type QuickPickItem } from "../../quickinput/quickinput";
import { workspaceMemento } from "../../session/session";
import { configureTasks, runGroup, runningTasks, runTaskCommand, runTaskForDebug, terminate } from "../../tasks/taskService";
import { everyTerminal, removeTerminal } from "../../terminal/terminalService";

let home: string;
let folder: string;
let opened: TestWindow;

const ext = async <T = unknown>(body: string, args: object = {}): Promise<T> => JSON.parse((await opened.run("run", `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder, ...args })) as string) as T;
const seen = <T = unknown[]>() => ext<T>("return seen.splice(0)");
const settled = { timeout: 20_000, interval: 20 };
const commandLine = () => lastShell().options.args!.at(-1);
/** The only task that runs, once its program is there. */
const started = (label: string) =>
  vi.waitFor(() => {
    const [running, ...others] = runningTasks.value;
    if (others.length || running?.task.label !== label || running.terminal.pid.value === null) throw new Error(`There is ${runningTasks.value.map(({ task }) => task.label).join(", ") || "nothing"}.`);
    return running;
  }, settled);
const noneRuns = () => vi.waitFor(() => expect(runningTasks.value).toEqual([]), settled);

/** The list that is open, once it has something in it. */
async function list(): Promise<readonly QuickPickItem[]> {
  return vi.waitFor(() => {
    const items = currentQuickInput.value?.items.value ?? [];
    if (!items.length) throw new Error("There is no list.");
    return items;
  }, settled);
}
const choose = async (label: string) => {
  const items = await vi.waitFor(async () => {
    const all = await list();
    if (!all.some((item) => item.label === label)) throw new Error(`Only ${all.map((item) => item.label).join(", ")}`);
    return all;
  }, settled);
  currentQuickInput.value!.onAccept!(items.find((item) => item.label === label)!, { sideways: false } as never);
};

const PROGRAM = `${RUNNER}
  const first = exports.activate;
  exports.activate = (context) => {
    first(context);
    const make = (name, more = {}) => {
      const task = new vscode.Task({ type: "bake", recipe: name }, vscode.workspace.workspaceFolders[0], name, "bake", new vscode.ShellExecution("oven", [name, { value: "two words", quoting: vscode.ShellQuoting.Strong }], { env: { HEAT: "200" } }), "$tsc");
      return Object.assign(task, more);
    };
    kept.make = make;
    vscode.tasks.registerTaskProvider("bake", {
      provideTasks: () => { seen.push("asked"); return [make("bread", { group: vscode.TaskGroup.Build, detail: "Takes an hour" }), make("cake")]; },
      resolveTask: (task) => task.definition.recipe === "pie" ? new vscode.Task(task.definition, vscode.workspace.workspaceFolders[0], "pie", "bake", new vscode.ProcessExecution("/bin/oven", ["pie"])) : undefined,
    });
    vscode.tasks.registerTaskProvider("own", {
      provideTasks: () => [new vscode.Task({ type: "own", say: "hi" }, vscode.TaskScope.Workspace, "say", "own", new vscode.CustomExecution(async (definition) => {
        const write = new vscode.EventEmitter(), close = new vscode.EventEmitter();
        kept.pty = { write, close };
        return { onDidWrite: write.event, onDidClose: close.event, open: () => { seen.push(["open", definition]); write.fire("a.ts(1,2): error TS1: Bad\\r\\n"); }, close: () => seen.push("closed") };
      }), ["$tsc"])],
    });
    vscode.tasks.onDidStartTask(({ execution }) => seen.push(["start", execution.task.name]));
    vscode.tasks.onDidStartTaskProcess(({ execution, processId }) => seen.push(["process", execution.task.name, typeof processId]));
    vscode.tasks.onDidEndTaskProcess(({ execution, exitCode }) => seen.push(["exit", execution.task.name, exitCode]));
    vscode.tasks.onDidEndTask(({ execution }) => seen.push(["end", execution.task.name, execution === kept.execution]));
  };`;

const TASKS = {
  version: "2.0.0",
  tasks: [
    { label: "plain", type: "shell", command: "echo", args: ["${workspaceFolderBasename}"] },
    { label: "my bread", type: "bake", recipe: "bread", options: { env: { HEAT: "220" } }, presentation: { panel: "dedicated" } },
    { label: "my pie", type: "bake", recipe: "pie", problemMatcher: [] },
    { label: "all", dependsOn: ["bake: cake", "plain"], dependsOrder: "sequence" },
    { label: "burnt", type: "bake", recipe: "ash" },
    { label: "alien", type: "unheard", thing: 1 },
  ],
};

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-tasks-")));
  folder = join(home, "work");
  await writeFiles(folder, { ".vscode/tasks.json": JSON.stringify(TASKS), "a.ts": "let a;" });
  useTestShells();
  const { path } = await makeExtension(join(home, "extensions"), "oven", {
    manifest: {
      activationEvents: ["onCommand:run"],
      contributes: {
        commands: [{ command: "run", title: "Run" }],
        taskDefinitions: [{ type: "bake", required: ["recipe"], properties: { recipe: { type: "string" } } }, { type: "own", properties: { say: {} } }],
      },
    },
    files: { "extension.js": PROGRAM },
  });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(path)], launch: launchHost, settings: { "terminal.integrated.showExitAlert": false } });
  await showTerminals();
  await vi.waitFor(() => ext(""), settled);
}, 60_000);
afterAll(async () => {
  await opened?.dispose();
  await rm(home, { recursive: true, force: true });
});
beforeEach(async () => {
  for (const running of runningTasks.peek()) terminate(running);
  await noneRuns();
  for (const terminal of everyTerminal.peek()) removeTerminal(terminal);
  workspaceMemento.set("tasks.recent", undefined);
  await ext("delete kept.execution; seen.length = 0");
});

describe("tasks of extensions", () => {
  it("are in the list of Run Task, by their types", async () => {
    const done = runTaskCommand();
    expect((await list()).map(({ label, separator }) => [label, separator])).toEqual([["alien", "configured"], ["all", undefined], ["burnt", undefined], ["my bread", undefined], ["my pie", undefined], ["plain", undefined], ["bake", "contributed"], ["own", undefined]]);
    expect(await seen()).toEqual([]);
    await choose("bake");
    await choose("bake: bread");
    await started("bake: bread");
    expect(commandLine()).toBe("oven bread 'two words'");
    expect(lastShell().options).toMatchObject({ cwd: folder, env: { HEAT: "200" } });
    lastShell().exit(0);
    await done;
    await noneRuns();
    expect(await seen()).toEqual(["asked", ["start", "bread"], ["process", "bread", "number"], ["exit", "bread", 0], ["end", "bread", false]]);

    // It is offered again without anybody being asked.
    const again = runTaskCommand();
    expect((await list())[0]).toMatchObject({ label: "bake: bread", separator: "recently used" });
    await choose("bake: bread");
    await started("bake: bread");
    lastShell().exit(0);
    await again;
  });

  it("say what those of their types in the file run", async () => {
    const bread = runTaskCommand("my bread");
    await started("my bread");
    expect(commandLine()).toBe("oven bread 'two words'");
    expect(lastShell().options.env).toMatchObject({ HEAT: "220" });
    expect(runningTasks.value[0]!.task).toMatchObject({ label: "my bread", presentation: { panel: "dedicated" }, problemMatchers: [{ owner: "typescript" }] });
    lastShell().exit(0);
    await bread;

    const pie = runTaskCommand("my pie");
    await started("my pie");
    expect(lastShell().options).toMatchObject({ shell: "/bin/oven", args: ["pie"] });
    lastShell().exit(0);
    await pie;
    await noneRuns();

    const before = shells.length;
    await runTaskCommand("burnt");
    expect(notificationList.value.at(-1)?.message).toContain('no task provider registered for tasks of type "bake"');
    await runTaskCommand("alien");
    expect(notificationList.value.at(-1)?.message).toBe('There is no task provider registered for tasks of type "unheard".');
    expect(shells).toHaveLength(before);
  });

  it("can be what others wait for, and what a debug session starts with", async () => {
    const all = runTaskCommand("all");
    await started("bake: cake");
    lastShell().exit(0);
    await started("plain");
    expect(commandLine()).toBe("echo work");
    lastShell().exit(0);
    await all;

    const before = runTaskForDebug({ type: "bake", recipe: "cake" }, folder);
    await started("bake: cake");
    lastShell().exit(2);
    expect(await before).toEqual({ exitCode: 2 });
    await expect(runTaskForDebug("bake: soup", folder)).rejects.toThrow("Could not find the task 'bake: soup'.");
  });

  it("are there for Run Build Task, and can be put into the file", async () => {
    const build = runGroup("build");
    expect((await list()).map(({ label, detail }) => [label, detail])).toEqual([["bake: bread", "Takes an hour"]]);
    await choose("bake: bread");
    await started("bake: bread");
    lastShell().exit(0);
    await build;

    const configured = configureTasks();
    await choose("bake: cake");
    await configured;
    const { tasks } = JSON.parse(await readFile(join(folder, ".vscode", "tasks.json"), "utf8")) as typeof TASKS;
    expect(tasks.at(-1)).toEqual({ type: "bake", recipe: "cake", problemMatcher: ["$tsc"], label: "bake: cake" });
    await writeFiles(folder, { ".vscode/tasks.json": JSON.stringify(TASKS) });
  });

  it("can fill the terminal themselves", async () => {
    const done = runTaskForDebug("own: say", folder);
    await vi.waitFor(async () => expect(new Set(await ext<unknown[]>("return seen"))).toEqual(new Set([["start", "say"], ["open", { type: "own", say: "hi" }]])), settled);
    await ext("kept.pty.close.fire()");
    expect(await done).toEqual({ exitCode: 0 });
    expect(readMarkers({ path: join(folder, "a.ts") }).map(({ message }) => message)).toEqual(["Bad"]);
    expect((await seen()).slice(2)).toEqual([["end", "say", false]]);

    // The user ends it.
    void runTaskForDebug("own: say", folder);
    await vi.waitFor(() => expect(runningTasks.value).toHaveLength(1), settled);
    terminate(runningTasks.value[0]!);
    await vi.waitFor(async () => expect(await ext("return seen")).toContain("closed"), settled);
    await noneRuns();
  });
});

describe("several tasks at once", () => {
  it("all run, also those whose terminals nobody sees", async () => {
    const ended = await ext<number[]>(`
      const ends = [1, 2, 3, 4].map((number) => {
        const close = new vscode.EventEmitter();
        const task = new vscode.Task({ type: "own", say: String(number) }, vscode.TaskScope.Workspace, "say " + number, "own", new vscode.CustomExecution(async () => ({ onDidWrite: new vscode.EventEmitter().event, onDidClose: close.event, open: () => close.fire(number), close: () => undefined })));
        void vscode.tasks.executeTask(task);
        return new Promise((done) => close.event(done));
      });
      return Promise.all(ends);`);
    expect(ended).toEqual([1, 2, 3, 4]);
    await noneRuns();
  });
});

describe("extensions with tasks", () => {
  it("get all of them, and can run one from the file", async () => {
    const all = await ext<[string, string, string, string | null, string | undefined][]>(`
      kept.tasks = await vscode.tasks.fetchTasks();
      return kept.tasks.map((task) => [task.name, task.source, task.definition.type, typeof task.scope === "object" ? task.scope.name : task.scope, task.execution?.constructor.name]);`);
    expect(all).toEqual([
      ["plain", "Workspace", "shell", "work", "ShellExecution"],
      ["my bread", "Workspace", "bake", "work", "ShellExecution"],
      ["my pie", "Workspace", "bake", "work", "ProcessExecution"],
      ["all", "Workspace", "process", "work", null],
      ["burnt", "Workspace", "bake", "work", null],
      ["alien", "Workspace", "unheard", "work", null],
      ["cake", "bake", "bake", "work", "ShellExecution"],
      ["say", "own", "own", 2, "CustomExecution"],
    ]);
    expect(await ext(`return (await vscode.tasks.fetchTasks({ type: "bake" })).map((task) => task.name)`)).toEqual(["my bread", "my pie", "burnt", "cake"]);
    await seen();

    await ext(`kept.execution = await vscode.tasks.executeTask(kept.tasks.find((task) => task.name === "plain"));`);
    await started("plain");
    expect(commandLine()).toBe("echo work");
    expect(await ext("return [vscode.tasks.taskExecutions.length, vscode.tasks.taskExecutions[0] === kept.execution]")).toEqual([1, true]);
    lastShell().exit(0);
    await noneRuns();
    expect(await seen()).toEqual([["start", "plain"], ["process", "plain", "number"], ["exit", "plain", 0], ["end", "plain", true]]);
    expect(await ext("return vscode.tasks.taskExecutions.length")).toBe(0);

    // One that only starts others ends when those have.
    await ext(`kept.execution = await vscode.tasks.executeTask(kept.tasks.find((task) => task.name === "all"));`);
    await started("bake: cake");
    lastShell().exit(0);
    await started("plain");
    lastShell().exit(0);
    await vi.waitFor(async () => expect((await ext<unknown[]>("return seen")).at(-1)).toEqual(["end", "all", true]), settled);
  });

  it("run tasks that nobody else knows, and end them", async () => {
    await ext(`
      const task = new vscode.Task({ type: "mine" }, vscode.TaskScope.Workspace, "T", "mine", new vscode.ShellExecution("sleep 5 && echo '$HOME'", { cwd: args.folder }));
      task.presentationOptions = { reveal: vscode.TaskRevealKind.Never, panel: vscode.TaskPanelKind.New };
      kept.execution = await vscode.tasks.executeTask(task);
      return kept.execution.task === task;`);
    await started("mine: T");
    expect(commandLine()).toBe("sleep 5 && echo '$HOME'");
    expect(runningTasks.value[0]!.task).toMatchObject({ label: "mine: T", presentation: { reveal: "never", panel: "new" } });
    await ext("kept.execution.terminate()");
    await noneRuns();
    expect(await seen()).toEqual([["start", "T"], ["process", "T", "number"], ["exit", "T", null], ["end", "T", true]]);
    expect(await ext(`try { await vscode.tasks.executeTask(new vscode.Task({ type: "mine" }, vscode.TaskScope.Workspace, "T", "mine")) } catch (error) { return error.message }`)).toBe("Tasks to execute must include an execution");
  });
});
