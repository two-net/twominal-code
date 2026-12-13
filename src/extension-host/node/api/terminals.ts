// Terminals, as extensions know them (SRS EXT-6). The window has them, with
// their programs. An extension can be such a program itself; then what it
// writes goes to the window, and what is typed comes from there.

import type * as vscode from "vscode";
import type { EnvironmentData, ExecutionData, HostTerminals, SizeData, TerminalChange, TerminalData, TerminalOptionsData, TerminalPlaceData } from "../../protocol/terminals";
import { asUri, fromIcon, tokenFor } from "../convert";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { isUri, ThemeColor, Uri } from "./basics";
import { EnvironmentVariableMutatorType, TerminalExitReason, TerminalLocation, TerminalShellExecutionCommandLineConfidence } from "./enums";
import { Disposable, EventEmitter, reportError } from "./events";

type Options = vscode.TerminalOptions | vscode.ExtensionTerminalOptions;
const isPseudo = (options: Options): options is vscode.ExtensionTerminalOptions => "pty" in options && !!options.pty;

/** An argument as a shell takes it. */
export function quoted(argument: string, shell: string | undefined): string {
  if (/^[\w@%+=:,./-]+$/.test(argument)) return argument;
  if (shell === "cmd") return `"${argument.replace(/"/g, '""')}"`;
  return shell === "pwsh" || shell === "powershell" ? `'${argument.replace(/'/g, "''")}'` : `'${argument.replace(/'/g, "'\\''")}'`;
}

/** What a command writes, for each who reads it from the time when they ask. */
class Output {
  private readonly readers = new Set<{ waiting: string[]; wake(): void }>();
  private ended = false;

  write(text: string): void {
    for (const reader of this.readers) {
      reader.waiting.push(text);
      reader.wake();
    }
  }
  end(): void {
    this.ended = true;
    for (const reader of this.readers) reader.wake();
  }
  read(): AsyncIterable<string> {
    const reader = { waiting: [] as string[], wake: () => undefined as void };
    // What comes before the first piece is asked for counts as well.
    this.readers.add(reader);
    const output = this;
    return {
      async *[Symbol.asyncIterator]() {
        try {
          for (;;) {
            const next = reader.waiting.shift();
            if (next !== undefined) yield next;
            else if (output.ended) return;
            else await new Promise<void>((wake) => (reader.wake = wake));
          }
        } finally {
          output.readers.delete(reader);
        }
      },
    };
  }
}

/** A command that a shell runs, or will run. */
class Execution {
  readonly output = new Output();
  private data: ExecutionData;
  readonly api: vscode.TerminalShellExecution;

  constructor(data: ExecutionData) {
    this.data = data;
    const execution = this;
    this.api = Object.freeze({
      get commandLine() {
        return execution.line;
      },
      get cwd() {
        return execution.data.cwd && asUri(execution.data.cwd);
      },
      read: () => this.output.read(),
    });
  }
  /** It has started, and the shell says what it is. */
  start(data: ExecutionData): void {
    this.data = data;
  }
  private get line(): vscode.TerminalShellExecutionCommandLine {
    return { value: this.data.line, isTrusted: this.data.trusted, confidence: TerminalShellExecutionCommandLineConfidence.High };
  }
}

class HostTerminal {
  readonly api: vscode.Terminal;
  name: string;
  exit: vscode.TerminalExitStatus | undefined;
  state: vscode.TerminalState = Object.freeze({ isInteractedWith: false, shell: undefined });
  shell: vscode.TerminalShellIntegration | undefined;
  running: Execution | undefined;
  /** Tells that the last command has ended, if that is still to be told. */
  ending: (() => void) | undefined;
  /** What `executeCommand` gave and has not started yet. */
  readonly asked = new Map<string, Execution>();
  readonly processId: Promise<number | undefined>;
  resolvePid!: (pid: number | undefined) => void;

  constructor(
    readonly id: string,
    name: string,
    readonly options: Options,
    host: Host,
    readonly extension?: Extension,
  ) {
    this.name = name;
    this.processId = new Promise((resolve) => (this.resolvePid = resolve));
    const { terminals } = host.window;
    const open = () => {
      if (this.exit) throw new Error("Terminal has already been disposed");
    };
    const terminal = this;
    // Extensions put things of their own on it, and change the options that they gave.
    this.api = {
      get name() {
        return terminal.name;
      },
      processId: this.processId,
      creationOptions: Object.freeze({ ...options }),
      get exitStatus() {
        return terminal.exit;
      },
      get state() {
        return terminal.state;
      },
      get shellIntegration() {
        return terminal.shell;
      },
      sendText: (text, run = true) => (open(), terminals.onText(id, String(text), !!run)),
      show: (preserveFocus) => (open(), terminals.onShow(id, !!preserveFocus)),
      hide: () => (open(), terminals.onHide(id)),
      dispose: () => void (terminal.exit || terminals.onDispose(id)),
    };
  }
}

interface PseudoState {
  pty: vscode.Pseudoterminal;
  extension: Extension;
  listening: { dispose(): unknown }[];
}

export class Terminals {
  private readonly all = new Map<string, HostTerminal>();
  private readonly pseudo = new Map<string, PseudoState>();
  private activeId: string | undefined;
  private nextId = 0;
  private watching = false;
  private readonly linkProviders = new Map<vscode.TerminalLinkProvider, Extension>();
  private readonly links = new Map<number, { extension: Extension; provider: vscode.TerminalLinkProvider; link: vscode.TerminalLink }>();
  private readonly profiles = new Map<string, { extension: Extension; provider: vscode.TerminalProfileProvider }>();

  private readonly opened = new EventEmitter<vscode.Terminal>();
  private readonly closed = new EventEmitter<vscode.Terminal>();
  private readonly activeChanged = new EventEmitter<vscode.Terminal | undefined>();
  private readonly stateChanged = new EventEmitter<vscode.Terminal>();
  private readonly shellChanged = new EventEmitter<vscode.TerminalShellIntegrationChangeEvent>();
  private readonly started = new EventEmitter<vscode.TerminalShellExecutionStartEvent>();
  private readonly ended = new EventEmitter<vscode.TerminalShellExecutionEndEvent>();

  constructor(private readonly host: Host) {}

  // ---- Made by extensions ----

  private optionsData(extension: Extension, options: Options): TerminalOptionsData {
    const { name, iconPath, color } = options;
    const shown = { name: name === undefined ? undefined : String(name), icon: iconPath && fromIcon(extension, iconPath), color: color instanceof ThemeColor ? color.id : undefined };
    if (isPseudo(options)) return { ...shown, pseudo: true };
    const { shellPath, shellArgs, cwd, env, strictEnv, hideFromUser, message } = options;
    const variables = env && Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value === undefined || value === null ? null : String(value)]));
    return {
      ...shown,
      shell: shellPath || undefined,
      // One text is a command line for Windows; elsewhere it is one argument.
      args: typeof shellArgs === "string" ? [shellArgs] : shellArgs && Array.from(shellArgs, String),
      cwd: typeof cwd === "string" ? (cwd ? Uri.file(cwd) : undefined) : isUri(cwd) ? cwd : undefined,
      env: variables,
      strictEnv: !!strictEnv,
      hidden: !!hideFromUser,
      message: message === undefined ? undefined : String(message),
    };
  }

  private placeOf(location: Options["location"]): TerminalPlaceData {
    if (typeof location === "object" && location !== null) {
      if ("parentTerminal" in location) {
        const parent = [...this.all.values()].find(({ api }) => api === location.parentTerminal);
        return parent ? { kind: "split", from: parent.id } : { kind: "panel" };
      }
      return { kind: "editor", column: location.viewColumn, preserveFocus: !!location.preserveFocus };
    }
    return location === TerminalLocation.Editor ? { kind: "editor", preserveFocus: false } : { kind: "panel" };
  }

  create(extension: Extension, options: Options, place = this.placeOf(options.location)): HostTerminal {
    const id = `e${++this.nextId}`;
    const data = this.optionsData(extension, options);
    const terminal = new HostTerminal(id, data.name ?? "", options, this.host, extension);
    this.all.set(id, terminal);
    if (isPseudo(options)) this.pseudo.set(id, { pty: options.pty, extension, listening: [] });
    void this.host.window.terminals.create(id, data, place).catch((error: unknown) => {
      reportError(error);
      this.close(id, undefined, TerminalExitReason.Unknown);
    });
    return terminal;
  }

  private close(id: string, code: number | undefined, reason: number): void {
    const terminal = this.all.get(id);
    if (!terminal) return;
    this.finish(terminal, undefined);
    terminal.ending?.();
    terminal.exit = Object.freeze({ code, reason });
    terminal.resolvePid(undefined);
    this.all.delete(id);
    this.endPseudo(id, reason !== TerminalExitReason.Process);
    this.closed.fire(terminal.api);
  }

  /** An extension fills a terminal that the window makes, such as that of a task. */
  adopt(id: string, pty: vscode.Pseudoterminal, extension: Extension): void {
    this.pseudo.set(id, { pty, extension, listening: [] });
  }

  /** `tell`: it was not the extension itself that ended. */
  private endPseudo(id: string, tell: boolean): void {
    const state = this.pseudo.get(id);
    if (!state) return;
    this.pseudo.delete(id);
    for (const one of state.listening) one.dispose();
    if (!tell) return;
    try {
      state.extension.run(() => state.pty.close());
    } catch (error) {
      reportError(error);
    }
  }

  private openPseudo(id: string, size: SizeData | undefined): void {
    const state = this.pseudo.get(id);
    if (!state) return;
    const { pty, extension, listening } = state;
    const { terminals } = this.host.window;
    // What is written at once goes at once.
    let waiting = "";
    const write = (text: string) => {
      if (!waiting) {
        queueMicrotask(() => {
          terminals.onWrite(id, waiting);
          waiting = "";
        });
      }
      waiting += text;
    };
    extension.run(() => {
      listening.push(pty.onDidWrite((text) => write(String(text))));
      const ended = (code: number | undefined) => {
        terminals.onExit(id, code);
        this.endPseudo(id, false);
      };
      if (pty.onDidClose) listening.push(pty.onDidClose((code) => queueMicrotask(() => ended(typeof code === "number" ? code : undefined))));
      if (pty.onDidChangeName) listening.push(pty.onDidChangeName((name) => terminals.onName(id, String(name))));
      if (pty.onDidOverrideDimensions) listening.push(pty.onDidOverrideDimensions((given) => terminals.onFixedSize(id, given && { columns: given.columns, rows: given.rows })));
      pty.open(size);
    });
  }

  // ---- What shells run ----

  private shellOf(terminal: HostTerminal, cwd: vscode.Uri | undefined): vscode.TerminalShellIntegration {
    return Object.freeze<vscode.TerminalShellIntegration>({
      cwd,
      executeCommand: (command: string, args?: string[]) => {
        const line = args ? [command, ...args].map((one) => quoted(String(one), terminal.state.shell)).join(" ") : String(command);
        const key = `${terminal.id}.${++this.nextId}`;
        const execution = new Execution({ line, trusted: true, cwd });
        terminal.asked.set(key, execution);
        this.watch();
        this.host.window.terminals.onExecute(terminal.id, line, key);
        return execution.api;
      },
    });
  }

  /** From now on somebody may read what commands write. */
  private watch(): void {
    if (!this.watching) this.host.window.terminals.onWatch();
    this.watching = true;
  }

  private finish(terminal: HostTerminal, code: number | undefined): void {
    const { running, shell } = terminal;
    if (!running || !shell) return;
    terminal.running = undefined;
    running.output.end();
    const event = Object.freeze({ terminal: terminal.api, shellIntegration: shell, execution: running.api, exitCode: code });
    const tell = (terminal.ending = () => {
      if (terminal.ending !== tell) return;
      terminal.ending = undefined;
      this.ended.fire(event);
    });
    // Those who read what it wrote come to the end of that first.
    setImmediate(tell);
  }

  // ---- For the window ----

  readonly service: HostTerminals = {
    onOpened: ({ id, name, options }: TerminalData) => {
      let terminal = this.all.get(id);
      if (!terminal) {
        const { shell, args, cwd, env, icon, color } = options;
        const known: vscode.TerminalOptions = { name: options.name, shellPath: shell, shellArgs: args, cwd: cwd && asUri(cwd), env, iconPath: icon && "id" in icon ? { id: icon.id } : undefined, color: color ? new ThemeColor(color) : undefined };
        terminal = new HostTerminal(id, name, known, this.host);
        this.all.set(id, terminal);
      }
      terminal.name = name;
      this.opened.fire(terminal.api);
    },
    onClosed: (id, code, reason) => this.close(id, code, reason),
    onActive: (id) => {
      if (id === this.activeId) return;
      this.activeId = id;
      this.activeChanged.fire(this.active);
    },
    onChanged: (id, { name, pid, interacted, shell }: TerminalChange) => {
      const terminal = this.all.get(id);
      if (!terminal) return;
      if (name !== undefined) terminal.name = name;
      if (pid !== undefined) terminal.resolvePid(pid ?? undefined);
      if (interacted === undefined && shell === undefined) return;
      terminal.state = Object.freeze({ isInteractedWith: interacted ?? terminal.state.isInteractedWith, shell: shell ?? terminal.state.shell });
      this.stateChanged.fire(terminal.api);
    },
    onShell: (id, shell) => {
      const terminal = this.all.get(id);
      if (!terminal) return;
      terminal.shell = shell && this.shellOf(terminal, shell.cwd && (asUri(shell.cwd) as vscode.Uri));
      if (terminal.shell) this.shellChanged.fire(Object.freeze({ terminal: terminal.api, shellIntegration: terminal.shell }));
    },
    onStarted: (id, data) => {
      const terminal = this.all.get(id);
      if (!terminal?.shell) return;
      terminal.ending?.();
      const execution = (data.key && terminal.asked.get(data.key)) || new Execution(data);
      if (data.key) terminal.asked.delete(data.key);
      execution.start(data);
      terminal.running = execution;
      this.started.fire(Object.freeze({ terminal: terminal.api, shellIntegration: terminal.shell, execution: execution.api }));
    },
    onWritten: (id, text) => this.all.get(id)?.running?.output.write(text),
    onEnded: (id, code) => {
      const terminal = this.all.get(id);
      if (terminal) this.finish(terminal, code);
    },

    onPseudoOpen: (id, size) => this.openPseudo(id, size),
    onInput: (id, text) => {
      const state = this.pseudo.get(id);
      if (state) state.extension.run(() => state.pty.handleInput?.(text));
    },
    onSize: (id, size) => {
      const state = this.pseudo.get(id);
      if (state) state.extension.run(() => state.pty.setDimensions?.(size));
    },
    onPseudoClose: (id) => this.endPseudo(id, true),

    links: async (id, line, cancel) => {
      const terminal = this.all.get(id);
      if (!terminal) return [];
      // Only the links of the last line that was looked at can be clicked.
      this.links.clear();
      const token = tokenFor(cancel);
      const found = await Promise.all(
        [...this.linkProviders].map(async ([provider, extension]) => {
          try {
            const links = (await extension.run(() => provider.provideTerminalLinks({ line, terminal: terminal.api }, token))) ?? [];
            return links.map((link) => ({ extension, provider, link }));
          } catch (error) {
            reportError(error);
            return [];
          }
        }),
      );
      return found.flat().map((one) => {
        const link = ++this.nextId;
        this.links.set(link, one);
        return { id: link, start: one.link.startIndex, length: one.link.length, tooltip: one.link.tooltip };
      });
    },
    onLink: (id) => {
      const found = this.links.get(id);
      if (found) void (async () => found.extension.run(() => found.provider.handleTerminalLink(found.link)))().catch(reportError);
    },
    openProfile: async (id, place, cancel) => {
      const { extension, provider } = this.profiles.get(id) ?? {};
      if (!extension || !provider) throw new Error(`No extension has the terminal profile '${id}'.`);
      const profile = await extension.run(() => provider.provideTerminalProfile(tokenFor(cancel)));
      if (!profile?.options) throw new Error(`The extension ${extension.id} gave no terminal profile.`);
      return this.create(extension, profile.options, profile.options.location === undefined ? place : undefined).id;
    },
  };

  private get active(): vscode.Terminal | undefined {
    return this.activeId === undefined ? undefined : this.all.get(this.activeId)?.api;
  }

  // ---- For extensions ----

  api(extension: Extension) {
    const terminals = this;
    const { window } = this.host;
    const watched = <T>(event: vscode.Event<T>): vscode.Event<T> => {
      const own = extension.event(event);
      return (...args) => (terminals.watch(), own(...args));
    };
    return {
      get terminals() {
        return [...terminals.all.values()].map(({ api }) => api);
      },
      get activeTerminal() {
        return terminals.active;
      },
      onDidOpenTerminal: extension.event(this.opened.event),
      onDidCloseTerminal: extension.event(this.closed.event),
      onDidChangeActiveTerminal: extension.event(this.activeChanged.event),
      onDidChangeTerminalState: extension.event(this.stateChanged.event),
      onDidChangeTerminalShellIntegration: extension.event(this.shellChanged.event),
      onDidStartTerminalShellExecution: watched(this.started.event),
      onDidEndTerminalShellExecution: extension.event(this.ended.event),
      createTerminal: ((first?: string | Options, shellPath?: string, shellArgs?: readonly string[] | string) =>
        this.create(extension, typeof first === "object" && first !== null ? first : { name: first, shellPath, shellArgs: shellArgs as string[] | string }).api) as typeof vscode.window.createTerminal,
      registerTerminalLinkProvider: (provider: vscode.TerminalLinkProvider) => {
        this.linkProviders.set(provider, extension);
        window.terminals.onLinks(true);
        return new Disposable(() => {
          this.linkProviders.delete(provider);
          if (!this.linkProviders.size) window.terminals.onLinks(false);
        });
      },
      registerTerminalProfileProvider: (id: string, provider: vscode.TerminalProfileProvider) => {
        if (this.profiles.has(id)) throw new Error(`Terminal profile provider "${id}" already registered`);
        const entry = { extension, provider };
        this.profiles.set(id, entry);
        return new Disposable(() => this.profiles.get(id) === entry && this.profiles.delete(id));
      },
    };
  }

  // ---- The environment of terminals ----

  /** What an extension changes, with what it changed the last time the window was open. */
  environment(extension: Extension): vscode.GlobalEnvironmentVariableCollection {
    const kept = this.host.init.environment[extension.key];
    const { terminals } = this.host.window;
    type Entry = { variable: string; mutator: vscode.EnvironmentVariableMutator; folder: string | undefined };
    const entries = new Map<string, Entry>();
    const keyOf = (variable: string, folder: string | undefined) => `${folder ?? ""}\n${variable}`;
    for (const { name, type, value, atStart, inShell, folder } of kept?.mutators ?? []) {
      entries.set(keyOf(name, folder), { variable: name, folder, mutator: Object.freeze({ type, value, options: Object.freeze({ applyAtProcessCreation: atStart, applyAtShellIntegration: inShell }) }) });
    }
    let persistent = true;
    let description: string | vscode.MarkdownString | undefined = kept?.description;
    let waiting = false;
    const send = () => {
      if (waiting) return;
      waiting = true;
      queueMicrotask(() => {
        waiting = false;
        const data: EnvironmentData = {
          persistent,
          description: typeof description === "object" ? description.value : description,
          mutators: [...entries.values()].map(({ variable, folder, mutator: { type, value, options } }) => ({ name: variable, folder, type, value, atStart: !!options.applyAtProcessCreation, inShell: !!options.applyAtShellIntegration })),
        };
        terminals.onEnvironment(extension.id, data);
      });
    };
    const collection = (folder: string | undefined): vscode.EnvironmentVariableCollection => {
      const own = () => [...entries.values()].filter((entry) => entry.folder === folder);
      const set = (type: vscode.EnvironmentVariableMutatorType) => (variable: string, value: string, options?: vscode.EnvironmentVariableMutatorOptions) => {
        const given = { applyAtProcessCreation: options ? !!options.applyAtProcessCreation : true, applyAtShellIntegration: !!options?.applyAtShellIntegration };
        if (!given.applyAtProcessCreation && !given.applyAtShellIntegration) throw new Error("EnvironmentVariableMutatorOptions must apply at either process creation or shell integration");
        const before = entries.get(keyOf(variable, folder))?.mutator;
        if (before?.type === type && before.value === value && before.options.applyAtProcessCreation === given.applyAtProcessCreation && before.options.applyAtShellIntegration === given.applyAtShellIntegration) return;
        entries.set(keyOf(variable, folder), { variable, folder, mutator: Object.freeze({ type, value: String(value), options: Object.freeze(given) }) });
        send();
      };
      const result: vscode.EnvironmentVariableCollection = {
        get persistent() {
          return persistent;
        },
        set persistent(value) {
          persistent = !!value;
          send();
        },
        get description() {
          return description;
        },
        set description(value) {
          description = value;
          send();
        },
        replace: set(EnvironmentVariableMutatorType.Replace),
        append: set(EnvironmentVariableMutatorType.Append),
        prepend: set(EnvironmentVariableMutatorType.Prepend),
        get: (variable) => entries.get(keyOf(variable, folder))?.mutator,
        forEach: (call, thisArg) => {
          for (const { variable, mutator } of own()) call.call(thisArg, variable, mutator, result);
        },
        delete: (variable) => {
          if (entries.delete(keyOf(variable, folder))) send();
        },
        clear: () => {
          for (const { variable } of own()) entries.delete(keyOf(variable, folder));
          send();
        },
        *[Symbol.iterator]() {
          for (const { variable, mutator } of own()) yield [variable, mutator];
        },
      };
      return result;
    };
    const getScoped = ({ workspaceFolder }: vscode.EnvironmentVariableScope) => collection(workspaceFolder?.uri.fsPath);
    return Object.defineProperties({ getScoped }, Object.getOwnPropertyDescriptors(collection(undefined))) as vscode.GlobalEnvironmentVariableCollection;
  }
}
