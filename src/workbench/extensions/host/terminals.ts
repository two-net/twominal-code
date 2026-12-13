// Terminals between the window and the extension host (SRS EXT-6). The
// window has the terminals, whoever made them; the host hears of each, of
// what its shell runs, and gets the keys where an extension is the program.

import { effect, untracked } from "@preact/signals";
import { DisposableStore, toDisposable } from "../../../base/event";
import { monaco } from "../../../editor-core/monaco";
import { extensionKey } from "../../../extension-host/manifest/manifest";
import { extensionCatalog } from "../extensionsService";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { EnvironmentData, TerminalChange, TerminalOptionsData, TerminalPlaceData, WindowTerminals } from "../../../extension-host/protocol/terminals";
import { layout } from "../../layout/layout";
import { workspaceMemento } from "../../session/session";
import { environmentChanges, setEnvironmentChanges } from "../../terminal/environment";
import { createTerminalEditor, isInEditor } from "../../terminal/terminalEditor";
import { linkSources, type CloseReason, type FoundLink, type PseudoProgram, type PseudoTerminal, type TerminalInstance, type TerminalLaunch } from "../../terminal/terminalInstance";
import { activePanelTerminal, activeTerminal, createTerminal, defaultLaunch, everyTerminal, removeTerminal, showTerminal, TERMINAL_VIEW_ID, type ContributedProfile, type CreateOptions } from "../../terminal/terminalService";
import { programName } from "../../terminal/terminalModel";
import { groupFor } from "./editors";
import { iconOf } from "./quickInputs";

/** The API's numbers for why a terminal has ended. */
const REASONS: Record<CloseReason, number> = { process: 2, user: 3, extension: 4 };
/** The API's place beside the active editor. */
const BESIDE = -2;

const file = (path: string | undefined) => (path ? monaco.Uri.file(path) : undefined);
const lines = (text: string) => text.replace(/\r?\n/g, "\r\n");

/** The kind of a shell, as the API names them. */
function kindOf(shell: string): string {
  const name = programName(shell).toLowerCase();
  return name === "powershell" ? "pwsh" : name;
}

class HostTerminals {
  private readonly ids = new Map<TerminalInstance, string>();
  private readonly byId = new Map<string, TerminalInstance>();
  private readonly followed = new Map<TerminalInstance, DisposableStore>();
  /** What the host wants of terminals that are still being made. */
  private readonly waiting = new Map<string, ((instance: TerminalInstance) => void)[]>();
  private readonly programs = new Map<string, PseudoTerminal>();
  /** Somebody reads what commands write. */
  private watching = false;

  constructor(private readonly run: HostRun) {}

  start(): void {
    const { store } = this.run;
    store.add(
      toDisposable(
        effect(() => {
          const now = everyTerminal.value;
          const active = activeTerminal.value;
          untracked(() => {
            for (const instance of now) if (!this.followed.has(instance)) this.follow(instance);
            for (const instance of [...this.followed.keys()]) if (!now.includes(instance)) this.gone(instance);
            this.run.host.terminals.onActive(active && this.idOf(active));
          });
        }),
      ),
    );
    store.add(
      toDisposable(() => {
        linkSources.delete(this.links);
        for (const followed of this.followed.values()) followed.dispose();
        this.followed.clear();
        // Nobody fills them any more.
        for (const id of [...this.programs.keys()]) {
          const instance = this.byId.get(id);
          if (instance) removeTerminal(instance, "extension");
          else this.programs.get(id)?.exit(1);
        }
        for (const [extension, { persistent }] of sent) if (!persistent) setEnvironmentChanges(extension, undefined);
        sent.clear();
      }),
    );
  }

  private idOf(instance: TerminalInstance): string {
    return this.ids.get(instance) ?? this.know(instance, `w${instance.id}`);
  }
  private know(instance: TerminalInstance, id: string): string {
    this.ids.set(instance, id);
    this.byId.set(id, instance);
    return id;
  }

  /** Tells the host of a terminal, and of all that happens to it. */
  private follow(instance: TerminalInstance): void {
    const { terminals, extensions } = this.run.host;
    const id = this.idOf(instance);
    const store = new DisposableStore();
    this.followed.set(instance, store);
    const { name, title, shell, args, cwd, env, color } = instance.launch;
    terminals.onOpened({ id, name: instance.title.peek(), options: { name: title ?? name, shell, args, cwd: file(cwd), env, color } });
    const tell = (read: () => TerminalChange, known?: TerminalChange) => {
      let last = JSON.stringify(known ?? {});
      const stop = effect(() => {
        const change = read();
        const text = JSON.stringify(change);
        if (text === last) return;
        last = text;
        untracked(() => terminals.onChanged(id, change));
      });
      store.add(toDisposable(stop));
    };
    tell(() => ({ name: instance.title.value }), { name: instance.title.peek() });
    // The process is there once it is known which program it is.
    tell(() => (instance.launch.pseudo ? { pid: null } : instance.shell.value === undefined ? {} : { pid: instance.pid.value }));
    tell(() => (instance.interacted.value ? { interacted: true } : {}));
    let kind: string | undefined;
    tell(() => {
      const shell = instance.shell.value;
      if (shell === undefined) return {};
      if (kind !== (kind = kindOf(shell))) void extensions.activateByEvent(`onTerminal:${kind}`).catch(() => undefined);
      return { shell: kind };
    });

    let integrated = false;
    const stopShell = effect(() => {
      const integration = instance.integration.value;
      const cwd = integration?.cwd.value;
      const ready = !!integration?.ready.value;
      if (!ready && !integrated) return;
      if (ready && !integrated && kind) void extensions.activateByEvent(`onTerminalShellIntegration:${kind}`).catch(() => undefined);
      integrated = ready;
      untracked(() => terminals.onShell(id, ready ? { cwd: file(cwd) } : undefined));
    });
    store.add(toDisposable(stopShell));
    const stopCommands = effect(() => {
      const integration = instance.integration.value;
      if (!integration) return;
      const listening = [
        integration.onDidStart(({ key, line, trusted, cwd }) => terminals.onStarted(id, { key, line, trusted, cwd: file(cwd) })),
        integration.onDidWrite((text) => this.watching && terminals.onWritten(id, text)),
        integration.onDidEnd(({ code }) => terminals.onEnded(id, code)),
      ];
      return () => listening.forEach((one) => one.dispose());
    });
    store.add(toDisposable(stopCommands));
  }

  private gone(instance: TerminalInstance): void {
    const id = this.idOf(instance);
    this.followed.get(instance)?.dispose();
    this.followed.delete(instance);
    this.ids.delete(instance);
    this.byId.delete(id);
    this.programs.delete(id);
    const { closeReason = "user" } = instance;
    this.run.host.terminals.onClosed(id, closeReason === "process" ? (instance.exitCode.peek() ?? undefined) : undefined, REASONS[closeReason]);
  }

  /** Does something with a terminal, once it is there. */
  private with(id: string, what: (instance: TerminalInstance) => void): void {
    const waiting = this.waiting.get(id);
    if (waiting) return void waiting.push(what);
    const instance = this.byId.get(id);
    if (instance) what(instance);
  }

  // ---- Where an extension is the program ----

  pseudo(id: string): PseudoProgram {
    const { terminals } = this.run.host;
    return {
      open: (size, terminal) => {
        this.programs.set(id, terminal);
        terminals.onPseudoOpen(id, size && { columns: size.cols, rows: size.rows });
      },
      input: (data) => terminals.onInput(id, data),
      resize: (columns, rows) => terminals.onSize(id, { columns, rows }),
      close: () => {
        this.programs.delete(id);
        terminals.onPseudoClose(id);
      },
    };
  }

  private async launch(id: string, data: TerminalOptionsData): Promise<TerminalLaunch> {
    const { name, shell, args, cwd, env, strictEnv, message, icon, color, pseudo } = data;
    // Without a program it is the user's usual one, with what else they want of it.
    const usual = pseudo || shell ? {} : await defaultLaunch();
    return {
      ...usual,
      ...(shell && { shell }),
      ...(args && { args }),
      cwd: cwd && monaco.Uri.revive(cwd).fsPath,
      env: { ...usual.env, ...env },
      strictEnv,
      title: name,
      icon: icon ? iconOf(icon) : usual.icon,
      color,
      preamble: message === undefined ? undefined : `${lines(message)}\r\n`,
      pseudo: pseudo ? this.pseudo(id) : undefined,
    };
  }

  private async create(id: string, data: TerminalOptionsData, place: TerminalPlaceData): Promise<void> {
    const waiting: ((instance: TerminalInstance) => void)[] = [];
    this.waiting.set(id, waiting);
    try {
      const options: CreateOptions = { launch: await this.launch(id, data), hidden: data.hidden, reveal: false, created: (instance) => void this.know(instance, id) };
      const parent = place.kind === "split" ? this.byId.get(place.from) : undefined;
      const inEditor = place.kind === "editor" || (parent && isInEditor(parent));
      if (inEditor && !data.hidden) {
        const column = place.kind === "editor" ? place.column : BESIDE;
        await createTerminalEditor({ ...options, group: groupFor(column), preserveFocus: place.kind === "editor" && place.preserveFocus });
      } else await createTerminal({ ...options, splitFrom: parent });
    } finally {
      this.waiting.delete(id);
    }
    const instance = this.byId.get(id);
    if (instance) for (const what of waiting) what(instance);
  }

  /** What extensions find in a line of a terminal. */
  private readonly links = async (terminal: TerminalInstance, line: string): Promise<FoundLink[]> => {
    const { terminals } = this.run.host;
    const found = await terminals.links(this.idOf(terminal), line);
    return found.map(({ id, start, length, tooltip }) => ({ start, length, tooltip, open: () => terminals.onLink(id) }));
  };

  /** Has an extension start the terminal of a profile of its own. */
  async openProfile({ id, icon, color }: ContributedProfile, { splitFrom, hidden, reveal, focus, place }: CreateOptions): Promise<TerminalInstance | undefined> {
    const { terminals, extensions } = this.run.host;
    await extensions.activateByEvent(`onTerminalProfile:${id}`);
    const made = await terminals.openProfile(id, splitFrom ? { kind: "split", from: this.idOf(splitFrom) } : { kind: "panel" });
    return new Promise((resolve) => {
      // It cannot be gone already: the host makes it, and then says which it is.
      if (!this.waiting.has(made) && !this.byId.has(made)) resolve(undefined);
      this.with(made, (instance) => {
        instance.look({ icon, color });
        if (place && !isInEditor(instance)) place(instance);
        else if (!hidden && reveal !== false) showTerminal(instance, focus === false);
        resolve(instance);
      });
    });
  }

  readonly services: WindowTerminals = {
    create: (id, data, place) => this.create(id, data, place),
    onText: (id, text, run) => this.with(id, (instance) => instance.sendText(text, run)),
    onShow: (id, preserveFocus) => this.with(id, (instance) => showTerminal(instance, preserveFocus)),
    onHide: (id) =>
      this.with(id, (instance) => {
        if (layout.activePanel.peek() === TERMINAL_VIEW_ID && activePanelTerminal.peek() === instance) layout.panelVisible.value = false;
      }),
    onDispose: (id) => this.with(id, (instance) => removeTerminal(instance, "extension")),
    onExecute: (id, line, key) => this.with(id, (instance) => instance.execute(line, key)),
    onWatch: () => void (this.watching = true),
    onLinks: (wanted) => void (wanted ? linkSources.add(this.links) : linkSources.delete(this.links)),
    onWrite: (id, text) => this.programs.get(id)?.write(text),
    onExit: (id, code) => this.programs.get(id)?.exit(code),
    onName: (id, name) => this.programs.get(id)?.rename(name),
    onFixedSize: (id, size) => this.programs.get(id)?.size(size && { cols: size.columns, rows: size.rows }),
    onEnvironment: (extension, changes) => changeEnvironment(extensionKey(extension), changes),
  };
}

const known = new WeakMap<HostRun, HostTerminals>();
function terminalsOf(run: HostRun): HostTerminals {
  let found = known.get(run);
  if (!found) known.set(run, (found = new HostTerminals(run)));
  return found;
}
export const terminalServices = (run: HostRun): WindowTerminals => terminalsOf(run).services;
/** An extension as the program of a terminal that the window makes. One that ends without a code has done well. */
export function programOf(run: HostRun, id: string): PseudoProgram {
  const program = terminalsOf(run).pseudo(id);
  return { ...program, open: (size, terminal) => program.open(size, { ...terminal, exit: (code) => terminal.exit(code ?? 0) }) };
}
export const followTerminals = (run: HostRun): void => terminalsOf(run).start();
export const openProfile = (run: HostRun, profile: ContributedProfile, options: CreateOptions) => terminalsOf(run).openProfile(profile, options);

// ---- The environment of terminals ----

const ENVIRONMENT_KEY = "terminal.environment";
const KINDS: Record<number, "replace" | "append" | "prepend"> = { 1: "replace", 2: "append", 3: "prepend" };

/** What the extensions that run now have said. */
const sent = new Map<string, EnvironmentData>();

/** What extensions changed the last time, by their ids in lower case. */
export const keptEnvironment = (): Record<string, EnvironmentData> => workspaceMemento.get<Record<string, EnvironmentData>>(ENVIRONMENT_KEY) ?? {};

function applyEnvironment(extension: string, { description, mutators }: EnvironmentData): void {
  setEnvironmentChanges(extension, { description, mutators: mutators.flatMap(({ type, ...rest }) => (KINDS[type] ? [{ ...rest, kind: KINDS[type] }] : [])) });
}

function changeEnvironment(extension: string, changes: EnvironmentData): void {
  sent.set(extension, changes);
  applyEnvironment(extension, changes);
  const { [extension]: _, ...others } = keptEnvironment();
  const kept = changes.persistent && changes.mutators.length ? { ...others, [extension]: changes } : others;
  workspaceMemento.set(ENVIRONMENT_KEY, Object.keys(kept).length ? kept : undefined);
}

/** Terminals are opened before the extensions run: what was kept counts for them, while the extension is enabled. */
export function startEnvironment(): void {
  effect(() => {
    const enabled = new Set(extensionCatalog.enabled.value.map(({ key }) => key));
    untracked(() => {
      for (const extension of environmentChanges.peek().keys()) if (!enabled.has(extension)) setEnvironmentChanges(extension, undefined);
      for (const [extension, changes] of Object.entries(keptEnvironment())) if (enabled.has(extension) && !environmentChanges.peek().has(extension)) applyEnvironment(extension, changes);
    });
  });
}
