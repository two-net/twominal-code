// The `tasks` namespace (SRS EXT-6): extensions have tasks, run them and
// hear of those that run. The window runs them all.

import type * as vscode from "vscode";
import type { HostTasks, ShellTextData, TaskData, TaskExecutionData } from "../../protocol/tasks";
import { tokenFor } from "../convert";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { Disposable, EventEmitter, reportError } from "./events";
import { CustomExecution, ProcessExecution, ShellExecution, Task, TaskGroup } from "./objects";
import type { Terminals } from "./terminals";
import type { Workspace } from "./workspace";

/** How many tasks the window may still ask for. Lists of them are made again and again. */
const MAX_KEPT = 5000;

interface Provider {
  type: string;
  extension: Extension;
  provider: vscode.TaskProvider;
}

const textData = (value: string | vscode.ShellQuotedString): ShellTextData => (typeof value === "string" ? value : { value: String(value.value), quoting: value.quoting });
const strings = (values: Record<string, unknown> | undefined) => values && Object.fromEntries(Object.entries(values).map(([key, value]) => [key, String(value)]));

function executionData(execution: vscode.Task["execution"]): TaskExecutionData | undefined {
  if (execution instanceof CustomExecution) return { kind: "custom" };
  if (execution instanceof ProcessExecution) {
    const { process, args, options } = execution;
    return { kind: "process", process, args: Array.from(args ?? [], String), cwd: options?.cwd, env: strings(options?.env) };
  }
  if (execution instanceof ShellExecution) {
    const { commandLine, command, args, options } = execution;
    return { kind: "shell", command: commandLine ?? textData(command ?? ""), args: commandLine === undefined ? (args ?? []).map(textData) : [], cwd: options?.cwd, env: strings(options?.env), executable: options?.executable, shellArgs: options?.shellArgs };
  }
  return undefined;
}

function toExecution(data: TaskExecutionData): vscode.Task["execution"] {
  if (data.kind === "process") return new ProcessExecution(data.process, data.args, { cwd: data.cwd, env: data.env });
  if (data.kind === "custom") return undefined;
  const { command, args, cwd, env, executable, shellArgs } = data;
  const options = { cwd, env, executable, shellArgs };
  return typeof command === "string" && !args.length ? new ShellExecution(command, options) : new ShellExecution(command, args, options);
}

/** With the keys in order, to compare. What is empty says nothing. */
const definitionText = (definition: object) => JSON.stringify(Object.entries(definition).filter(([, value]) => value !== undefined && value !== "").sort(([a], [b]) => (a < b ? -1 : 1)));
const agrees = (asked: Record<string, unknown>, given: Record<string, unknown>) => Object.entries(asked).every(([key, value]) => JSON.stringify(value) === JSON.stringify(given[key]));

export class Tasks {
  private readonly providers = new Set<Provider>();
  /** The task objects that the window has heard of. */
  private readonly kept = new Map<number, { task: vscode.Task; extension: Extension }>();
  private readonly handles = new WeakMap<vscode.Task, number>();
  /** Tasks from files, as they were when they were asked for. */
  private readonly configured = new WeakMap<vscode.Task, { id: string; text: string }>();
  private readonly executions = new Map<string, vscode.TaskExecution>();
  /** The runs that have been told of. */
  private readonly running = new Set<string>();
  private nextId = 0;

  private readonly started = new EventEmitter<vscode.TaskStartEvent>();
  private readonly ended = new EventEmitter<vscode.TaskEndEvent>();
  private readonly processStarted = new EventEmitter<vscode.TaskProcessStartEvent>();
  private readonly processEnded = new EventEmitter<vscode.TaskProcessEndEvent>();

  constructor(
    private readonly host: Host,
    private readonly workspace: Workspace,
    private readonly terminals: Terminals,
  ) {}

  // ---- Between the two forms ----

  private data(task: vscode.Task, extension: Extension): TaskData {
    let handle = this.handles.get(task);
    if (handle === undefined || !this.kept.has(handle)) {
      handle = ++this.nextId;
      this.handles.set(task, handle);
      this.kept.set(handle, { task, extension });
      if (this.kept.size > MAX_KEPT) this.kept.delete(this.kept.keys().next().value!);
    }
    const { name, source, definition, scope, detail, isBackground, group, presentationOptions, problemMatchers, runOptions, execution } = task;
    const { reveal, echo, focus, panel, showReuseMessage, clear, close } = presentationOptions ?? {};
    return {
      handle,
      name: String(name),
      source: String(source),
      definition: { ...definition, type: String(definition.type) },
      scope: typeof scope === "object" && scope !== null ? scope.uri.fsPath : scope,
      detail,
      background: !!isBackground,
      group: group && { id: group.id, isDefault: !!group.isDefault },
      presentation: { reveal, echo, focus, panel, showReuseMessage, clear, close },
      matchers: Array.from(problemMatchers ?? [], String),
      reevaluateOnRerun: runOptions?.reevaluateOnRerun,
      execution: executionData(execution),
    };
  }

  private task(data: TaskData): vscode.Task {
    const own = data.handle === undefined ? undefined : this.kept.get(data.handle)?.task;
    if (own) return own;
    const scope = typeof data.scope === "string" ? this.workspace.folders.find(({ uri }) => uri.fsPath === data.scope) : data.scope;
    const task = new Task(data.definition, scope as vscode.TaskScope.Workspace, data.name, data.source, data.execution && toExecution(data.execution), data.matchers) as vscode.Task;
    if (data.detail !== undefined) task.detail = data.detail;
    task.isBackground = data.background;
    const group = data.group && TaskGroup.from(data.group.id);
    // Each has its own answer to whether it is the default.
    if (group) task.group = Object.assign(Object.create(group), { isDefault: !!data.group!.isDefault }) as vscode.TaskGroup;
    task.presentationOptions = data.presentation;
    task.runOptions = { reevaluateOnRerun: data.reevaluateOnRerun };
    return task;
  }

  // ---- The tasks of extensions ----

  private async from({ extension, provider }: Provider, token: vscode.CancellationToken): Promise<vscode.Task[]> {
    const found = await extension.run(() => provider.provideTasks(token));
    return (found ?? []).filter((task) => task?.definition);
  }

  private async provide(type: string | undefined, token: vscode.CancellationToken): Promise<{ task: vscode.Task; extension: Extension }[]> {
    const asked = [...this.providers].filter((one) => type === undefined || one.type === type);
    const found = await Promise.all(
      asked.map(async (one) => {
        try {
          return (await this.from(one, token)).map((task) => ({ task, extension: one.extension }));
        } catch (error) {
          reportError(error);
          return [];
        }
      }),
    );
    return found.flat();
  }

  /** What a task from a file runs: the extension says so, or has the same task in its list. */
  private async complete(data: TaskData, token: vscode.CancellationToken): Promise<{ task: vscode.Task; extension: Extension } | undefined> {
    const providers = [...this.providers].filter(({ type }) => type === data.definition.type);
    for (const { extension, provider } of providers) {
      const asked = this.task({ ...data, handle: undefined });
      const task = provider.resolveTask ? await extension.run(() => provider.resolveTask(asked, token)) : undefined;
      if (task?.execution) return { task, extension };
    }
    for (const one of providers) {
      const tasks = await this.from(one, token);
      const task = tasks.find(({ definition }) => definitionText(definition) === definitionText(data.definition)) ?? tasks.find(({ definition }) => agrees(data.definition, definition));
      if (task) return { task, extension: one.extension };
    }
    return undefined;
  }

  // ---- For the window ----

  private execution(run: string, task: vscode.Task): vscode.TaskExecution {
    let found = this.executions.get(run);
    if (!found) {
      found = Object.freeze({ task, terminate: () => this.host.window.tasks.onTerminate(run) });
      this.executions.set(run, found);
    }
    return found;
  }

  readonly service: HostTasks = {
    provide: async (type, cancel) => (await this.provide(type, tokenFor(cancel))).map(({ task, extension }) => this.data(task, extension)),
    resolve: async (data, cancel) => {
      const found = await this.complete(data, tokenFor(cancel));
      return found && this.data(found.task, found.extension);
    },
    startCustom: async (program, handle, definition) => {
      const { task, extension } = this.kept.get(handle) ?? {};
      const execution = task?.execution;
      if (!extension || !(execution instanceof CustomExecution)) throw new Error("The extension does not have this task any more.");
      const pty = await extension.run(() => (execution as unknown as { callback(definition: object): Thenable<vscode.Pseudoterminal> }).callback(definition));
      if (!pty) throw new Error(`The extension ${extension.id} gave no terminal for it.`);
      this.terminals.adopt(program, pty, extension);
    },
    onStarted: (run, data) => {
      const execution = this.execution(run, this.task(data));
      this.running.add(run);
      this.started.fire(Object.freeze({ execution }));
    },
    onProcessStarted: (run, processId) => {
      const execution = this.executions.get(run);
      if (execution) this.processStarted.fire(Object.freeze({ execution, processId }));
    },
    onProcessEnded: (run, exitCode) => {
      const execution = this.executions.get(run);
      if (execution) this.processEnded.fire(Object.freeze({ execution, exitCode }));
    },
    onEnded: (run) => {
      const execution = this.executions.get(run);
      this.executions.delete(run);
      this.running.delete(run);
      if (execution) this.ended.fire(Object.freeze({ execution }));
    },
  };

  // ---- For extensions ----

  api(extension: Extension): typeof vscode.tasks {
    const tasks = this;
    const { window } = this.host;
    return Object.freeze<typeof vscode.tasks>({
      registerTaskProvider: (type, provider) => {
        const entry: Provider = { type: String(type), extension, provider };
        this.providers.add(entry);
        window.tasks.onProvider(entry.type, true);
        return new Disposable(() => {
          if (!this.providers.delete(entry)) return;
          if (![...this.providers].some((other) => other.type === entry.type)) window.tasks.onProvider(entry.type, false);
        });
      },
      fetchTasks: async (filter) => {
        // The files are version 2 always.
        if (filter?.version && filter.version !== "2.0.0") return [];
        const token = tokenFor(undefined);
        const files = await window.tasks.configured(filter?.type);
        const configured = await Promise.all(
          files.map(async (data) => {
            const complete = data.execution ? undefined : await this.complete(data, token).catch(() => undefined);
            const { execution, matchers } = complete ? this.data(complete.task, complete.extension) : data;
            const task = this.task({ ...data, execution, matchers: data.matchers.length ? data.matchers : matchers });
            // What an extension fills itself cannot be told in data.
            if (complete?.task.execution instanceof CustomExecution) task.execution = complete.task.execution;
            this.configured.set(task, { id: data.configured!, text: JSON.stringify({ ...this.data(task, extension), handle: undefined }) });
            return task;
          }),
        );
        const taken = new Set(configured.map(({ definition }) => definitionText(definition)));
        const provided = (await this.provide(filter?.type, token)).map(({ task }) => task).filter(({ definition }) => !taken.has(definitionText(definition)));
        return [...configured, ...provided];
      },
      executeTask: async (task) => {
        const data = this.data(task, extension);
        // One from a file that nobody has changed runs as it is there, with what it depends on.
        const known = this.configured.get(task);
        const configured = known && known.text === JSON.stringify({ ...data, handle: undefined }) ? known.id : undefined;
        if (configured === undefined && !data.execution) throw new Error("Tasks to execute must include an execution");
        const run = `e${++this.nextId}`;
        const execution = this.execution(run, task);
        try {
          await window.tasks.execute(run, { ...data, configured });
        } catch (error) {
          this.executions.delete(run);
          throw error;
        }
        return execution;
      },
      get taskExecutions() {
        return [...tasks.executions].filter(([run]) => tasks.running.has(run)).map(([, execution]) => execution);
      },
      onDidStartTask: extension.event(this.started.event),
      onDidEndTask: extension.event(this.ended.event),
      onDidStartTaskProcess: extension.event(this.processStarted.event),
      onDidEndTaskProcess: extension.event(this.processEnded.event),
    });
  }
}
