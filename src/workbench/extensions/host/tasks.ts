// Tasks between the window and the extension host (SRS EXT-6). The window
// runs all of them; extensions have tasks of their own, start some, and hear
// of those that run.

import { effect, untracked } from "@preact/signals";
import { toDisposable } from "../../../base/event";
import { t } from "../../../base/l10n";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { ShellTextData, TaskData, TaskExecutionData, WindowTasks } from "../../../extension-host/protocol/tasks";
import { contributedTypes, DEFAULT_PRESENTATION, type CommandString, type Task } from "../../tasks/taskConfig";
import { parseMatcher } from "../../tasks/problemMatcher";
import { loadTasks, runningTasks, runTask, taskKey, terminate, type TaskProviders } from "../../tasks/taskService";
import { workspaceFolders } from "../../workspace";
import { programOf } from "./terminals";

/** How long extensions may take to list their tasks, in ms. */
const LIST_LIMIT = 30_000;

/** The API's numbers, and what the app calls them. */
const REVEALS = ["always", "silent", "never"] as const;
const PANELS = ["shared", "dedicated", "new"] as const;
const QUOTINGS = ["escape", "strong", "weak"] as const;
const WORKSPACE = 2;
/** What the API says of where tasks from files are from. */
const FILES = "Workspace";

const commandOf = (text: ShellTextData): CommandString => (typeof text === "string" ? text : { value: text.value, quoting: QUOTINGS[text.quoting - 1] });
const textOf = (command: CommandString): ShellTextData =>
  typeof command === "string" ? command : { value: Array.isArray(command.value) ? command.value.join(" ") : command.value, quoting: command.quoting ? QUOTINGS.indexOf(command.quoting) + 1 : 2 };

/** The types that running extensions have tasks of. */
const registered = new Set<string>();
let nextProgram = 0;

/** A task of an extension, as the app runs tasks. */
function taskOf(run: HostRun, data: TaskData): Task {
  const { name, source, definition, scope, presentation, matchers, group, execution, handle } = data;
  const folders = workspaceFolders.peek();
  const folder = (typeof scope === "string" ? folders.find(({ path }) => path === scope) : undefined) ?? folders[0];
  const process = execution?.kind === "process" ? execution : undefined;
  const shell = execution?.kind === "shell" ? execution : undefined;
  const { reveal, panel, ...plain } = presentation;
  return {
    label: source && source !== FILES ? `${source}: ${name}` : name,
    type: definition.type,
    runtime: execution?.kind ?? "shell",
    folder: folder && { path: folder.path, name: folder.name },
    inWorkspaceFile: false,
    index: -1,
    command: process?.process ?? (shell && commandOf(shell.command)),
    args: process?.args ?? shell?.args.map(commandOf) ?? [],
    options: {
      cwd: (process ?? shell)?.cwd ?? (folder ? "${workspaceFolder}" : "${userHome}"),
      env: (process ?? shell)?.env,
      shell: shell?.executable || shell?.shellArgs ? { executable: shell.executable, args: shell.shellArgs } : undefined,
    },
    group: group?.id === "build" || group?.id === "test" ? { kind: group.id, isDefault: !!group.isDefault } : undefined,
    dependsOn: [],
    dependsOrder: "parallel",
    isBackground: data.background,
    problemMatchers: matchers.flatMap((matcher) => parseMatcher(matcher) ?? []),
    matcherNames: matchers,
    presentation: {
      ...DEFAULT_PRESENTATION,
      ...Object.fromEntries(Object.entries(plain).filter(([, value]) => value !== undefined)),
      reveal: REVEALS[(reveal ?? 1) - 1] ?? "always",
      panel: PANELS[(panel ?? 1) - 1] ?? "shared",
    },
    detail: data.detail,
    hide: false,
    runOn: "default",
    instanceLimit: 1,
    reevaluateOnRerun: data.reevaluateOnRerun ?? true,
    identity: definition,
    provided: { source, name },
    handle,
    open:
      execution?.kind === "custom" && handle !== undefined
        ? async (resolved) => {
            const program = `t${++nextProgram}`;
            await run.host.tasks.startCustom(program, handle, resolved);
            return programOf(run, program);
          }
        : undefined,
  };
}

/** A task as extensions know tasks. */
function dataOf(task: Task): TaskData {
  const { label, type, runtime, command, args, options, folder, inWorkspaceFile, presentation, provided, identity } = task;
  const common = { cwd: options.cwd, env: options.env };
  let execution: TaskExecutionData | undefined;
  if (runtime === "custom") execution = { kind: "custom" };
  else if (task.needsProvider || command === undefined) execution = undefined;
  else if (runtime === "process") execution = { kind: "process", process: String(typeof command === "string" ? command : command.value), args: args.map((arg) => String(typeof arg === "string" ? arg : arg.value)), ...common };
  else execution = { kind: "shell", command: textOf(command), args: args.map(textOf), executable: options.shell?.executable, shellArgs: options.shell?.args, ...common };
  return {
    handle: task.handle,
    configured: provided ? undefined : taskKey(task),
    name: provided?.name ?? label,
    source: provided?.source ?? FILES,
    definition: { ...identity, type },
    scope: folder && !inWorkspaceFile ? folder.path : WORKSPACE,
    detail: task.detail,
    background: task.isBackground,
    group: task.group && { id: task.group.kind, isDefault: task.group.isDefault === true },
    presentation: { ...presentation, reveal: REVEALS.indexOf(presentation.reveal) + 1, panel: PANELS.indexOf(presentation.panel) + 1 },
    matchers: task.matcherNames ?? [],
    reevaluateOnRerun: task.reevaluateOnRerun,
    execution,
  };
}

const typeNames = () => [...new Set([...contributedTypes().map(({ type }) => type), ...registered])];
const activate = (run: HostRun, types: readonly string[]) => Promise.all(types.map((type) => run.host.extensions.activateByEvent(`onTaskType:${type}`)));

export function taskServices(run: HostRun): WindowTasks {
  const { store } = run;
  store.add(toDisposable(() => registered.clear()));
  return {
    onProvider: (type, there) => void (there ? registered.add(type) : registered.delete(type)),
    configured: async (type) => {
      await activate(run, type === undefined ? typeNames() : [type]);
      const { tasks } = await loadTasks();
      return tasks.filter((task) => type === undefined || task.type === type).map(dataOf);
    },
    execute: async (id, data) => {
      const set = await loadTasks();
      const configured = data.configured === undefined ? undefined : set.tasks.find((task) => taskKey(task) === data.configured);
      if (data.configured !== undefined && !configured) throw new Error(t("Task not found"));
      const started = runTask(configured ?? taskOf(run, data), { set, id });
      // One that did not start, or only groups others, has not been told of.
      const told = () => runs.get(run)?.has(id);
      void started.then(
        () => told() || run.host.tasks.onEnded(id),
        () => run.host.tasks.onEnded(id),
      );
    },
    onTerminate: (id) => {
      const running = runningTasks.peek().find((one) => one.id === id);
      if (running) terminate(running);
    },
  };
}

/** The runs that a host was told of. */
const runs = new WeakMap<HostRun, Set<string>>();

/** Tells the host of every task that runs, and of its end. */
export function followTasks(run: HostRun): void {
  const { tasks } = run.host;
  const told = new Set<string>();
  runs.set(run, told);
  let over = false;
  const stop = effect(() => {
    const now = runningTasks.value;
    untracked(() => {
      for (const { id, task, terminal, exited } of now) {
        if (told.has(id)) continue;
        told.add(id);
        tasks.onStarted(id, dataOf(task));
        let hasProcess = false;
        const stopPid = effect(() => {
          const pid = terminal.pid.value;
          if (pid === null || hasProcess || over) return;
          hasProcess = true;
          untracked(() => tasks.onProcessStarted(id, pid));
        });
        void exited.then((code) => {
          stopPid();
          if (over) return;
          if (hasProcess) tasks.onProcessEnded(id, code ?? undefined);
          tasks.onEnded(id);
        });
      }
    });
  });
  run.store.add(
    toDisposable(() => {
      over = true;
      stop();
    }),
  );
}

/** What the app's own task commands ask extensions. `ready` gives the host that runs. */
export function taskProviders(ready: () => Promise<HostRun | undefined>): TaskProviders {
  const limited = async <T>(what: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(t("The extension takes too long."))), LIST_LIMIT)));
    return Promise.race([what, late]).finally(() => clearTimeout(timer));
  };
  return {
    types: typeNames,
    provide: async (type) => {
      const run = await ready();
      if (!run) return [];
      return limited(activate(run, [type]).then(() => run.host.tasks.provide(type))).then((all) => all.map((data) => taskOf(run, data)));
    },
    resolve: async (task) => {
      const run = await ready();
      if (!run) return undefined;
      const found = await limited(activate(run, [task.type]).then(() => run.host.tasks.resolve(dataOf(task))));
      return found && taskOf(run, found);
    },
  };
}
