// The `debug` namespace (SRS EXT-6): extensions know more about how to
// debug a kind of program than the app. They complete configurations, say
// how to reach an adapter or are one themselves, and listen to what is said.
// The window runs the sessions.

import { isAbsolute, join } from "node:path";
import type * as vscode from "vscode";
import { DEBUG_SCHEME, isAddress, placeOfSource, type AdapterData, type BreakpointData, type ConfigurationData, type HostDebug, type SessionData } from "../../protocol/debug";
import { tokenFor } from "../convert";
import { startAdapter, type AdapterListeners, type RunningAdapter } from "../debugAdapter";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { Location, Position, Uri } from "./basics";
import { DebugConfigurationProviderTriggerKind } from "./enums";
import { Disposable, EventEmitter, reportError } from "./events";
import { Breakpoint, DebugAdapterExecutable, DebugAdapterInlineImplementation, DebugAdapterNamedPipeServer, DebugAdapterServer, DebugStackFrame, DebugThread, FunctionBreakpoint, SourceBreakpoint } from "./objects";
import type { Tests } from "./tests";
import type { Workspace } from "./workspace";

/** For every type. */
const ANY = "*";
/** How often a provider may give a configuration another type, so that others go on with it. */
const MAX_TYPES = 10;
/** How long an extension may take to say whether it listens to a session, in ms. */
const TRACKER_LIMIT = 5000;

interface Provider {
  type: string;
  dynamic: boolean;
  extension: Extension;
  provider: vscode.DebugConfigurationProvider;
}
interface Tracker {
  extension: Extension;
  tracker: vscode.DebugAdapterTracker;
}
interface Session {
  object: vscode.DebugSession;
  rename(name: string): void;
  started: boolean;
  adapter?: RunningAdapter;
  /** It was to end while its adapter was starting. */
  stopped?: boolean;
  trackers: Tracker[];
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
const SECTIONS: Partial<Record<NodeJS.Platform, string>> = { win32: "windows", darwin: "osx", linux: "linux" };

/** The adapter that an extension's manifest names: a program in its folder, maybe for some runtime. */
export function declaredAdapter(manifest: Json, folder: string, type: string, platform: NodeJS.Platform = process.platform): AdapterData | undefined {
  const contributed = isObject(manifest.contributes) ? manifest.contributes.debuggers : undefined;
  const found = (Array.isArray(contributed) ? contributed : []).find((one): one is Json => isObject(one) && one.type === type);
  if (!found) return undefined;
  const section = SECTIONS[platform];
  const here = section && isObject(found[section]) ? { ...found, ...(found[section] as Json) } : found;
  const inside = (path: string) => (isAbsolute(path) ? path : join(folder, path));
  const program = typeof here.program === "string" ? inside(here.program) : undefined;
  if (typeof here.runtime !== "string") return program === undefined ? undefined : { kind: "executable", command: program, args: strings(here.args) };
  // Without a slash it is one that the machine has.
  const runtime = /[\\/]/.test(here.runtime) ? inside(here.runtime) : here.runtime;
  return { kind: "executable", command: runtime, args: [...strings(here.runtimeArgs), ...(program === undefined ? [] : [program]), ...strings(here.args)] };
}

function dataOf(breakpoint: vscode.Breakpoint): BreakpointData {
  const { id, enabled, condition, hitCondition, logMessage } = breakpoint;
  const common = { id, enabled, condition, hitCondition, logMessage };
  const { location, functionName } = breakpoint as Partial<vscode.SourceBreakpoint & vscode.FunctionBreakpoint>;
  if (!location) return { ...common, place: { functionName: String(functionName) } };
  const { line, character } = location.range.start;
  return { ...common, place: { uri: location.uri, line, column: character } };
}
function toBreakpoint({ id, enabled, condition, hitCondition, logMessage, place }: BreakpointData): vscode.Breakpoint {
  const made =
    "uri" in place
      ? new SourceBreakpoint(new Location(place.uri as vscode.Uri, new Position(place.line, place.column)), enabled, condition, hitCondition, logMessage)
      : new FunctionBreakpoint(place.functionName, enabled, condition, hitCondition, logMessage);
  return Breakpoint.known(id, made);
}

export class Debug {
  private readonly providers = new Set<Provider>();
  private readonly factories = new Map<string, { extension: Extension; factory: vscode.DebugAdapterDescriptorFactory }>();
  private readonly trackerFactories = new Set<{ type: string; extension: Extension; factory: vscode.DebugAdapterTrackerFactory }>();
  private readonly sessions = new Map<string, Session>();
  private active: vscode.DebugSession | undefined;
  private item: vscode.DebugThread | vscode.DebugStackFrame | undefined;
  private breakpoints: vscode.Breakpoint[] = [];
  /** How often extensions have changed breakpoints. */
  private changes = 0;

  private readonly started = new EventEmitter<vscode.DebugSession>();
  private readonly ended = new EventEmitter<vscode.DebugSession>();
  private readonly custom = new EventEmitter<vscode.DebugSessionCustomEvent>();
  private readonly activeChanged = new EventEmitter<vscode.DebugSession | undefined>();
  private readonly itemChanged = new EventEmitter<vscode.DebugThread | vscode.DebugStackFrame | undefined>();
  private readonly breakpointsChanged = new EventEmitter<vscode.BreakpointsChangeEvent>();

  constructor(
    private readonly host: Host,
    private readonly workspace: Workspace,
    private readonly tests: Tests,
  ) {}

  private folder(path: string | undefined): vscode.WorkspaceFolder | undefined {
    return this.workspace.folders.find(({ uri }) => uri.fsPath === path);
  }

  // ---- Sessions ----

  private add({ id, type, name, parent, folder, configuration }: SessionData): void {
    if (this.sessions.has(id)) return;
    const { debug } = this.host.window;
    const parentSession = parent === undefined ? undefined : this.sessions.get(parent)?.object;
    const workspaceFolder = this.folder(folder);
    let current = name;
    const object: vscode.DebugSession = Object.freeze({
      id,
      type,
      parentSession,
      workspaceFolder,
      configuration,
      get name() {
        return current;
      },
      set name(value) {
        current = String(value);
        debug.onRename(id, current);
      },
      customRequest: (command: string, args?: unknown) => debug.request(id, command, args),
      getDebugProtocolBreakpoint: async (breakpoint: vscode.Breakpoint) => (await debug.breakpoint(id, breakpoint.id)) as vscode.DebugProtocolBreakpoint | undefined,
    });
    this.sessions.set(id, { object, rename: (value) => (current = value), started: false, trackers: [] });
  }

  private session(id: string): Session {
    const session = this.sessions.get(id);
    if (!session) throw new Error("There is no such debug session.");
    return session;
  }

  // ---- Adapters ----

  private async trackersFor(session: vscode.DebugSession): Promise<Tracker[]> {
    const found = await Promise.all(
      [...this.trackerFactories]
        .filter(({ type }) => type === session.type || type === ANY)
        .map(async ({ extension, factory }) => {
          try {
            const late = new Promise<undefined>((done) => setTimeout(done, TRACKER_LIMIT, undefined).unref());
            const tracker = await Promise.race([extension.run(() => factory.createDebugAdapterTracker(session)), late]);
            return tracker ? [{ extension, tracker }] : [];
          } catch (error) {
            reportError(error);
            return [];
          }
        }),
    );
    return found.flat();
  }

  /** What an extension has for a session. */
  private async describe(session: vscode.DebugSession): Promise<{ adapter: AdapterData } | { inline: vscode.DebugAdapter; extension: Extension }> {
    let declared: AdapterData | undefined;
    for (const { data } of this.host.extensions.all) declared ??= declaredAdapter(data.manifest, data.path, session.type);
    const entry = this.factories.get(session.type);
    if (entry) {
      const executable = declared?.kind === "executable" ? new DebugAdapterExecutable(declared.command, declared.args) : undefined;
      const found = await entry.extension.run(() => entry.factory.createDebugAdapterDescriptor(session, executable));
      if (found instanceof DebugAdapterInlineImplementation) return { inline: found.implementation, extension: entry.extension };
      if (found instanceof DebugAdapterServer) return { adapter: { kind: "server", port: found.port, host: found.host } };
      if (found instanceof DebugAdapterNamedPipeServer) return { adapter: { kind: "pipe", path: found.path } };
      if (found instanceof DebugAdapterExecutable) return { adapter: { kind: "executable", command: found.command, args: strings(found.args), cwd: found.options?.cwd, env: found.options?.env } };
      if (found) throw new Error(`The extension ${entry.extension.id} gave a debug adapter that nothing can use.`);
    }
    if (!declared) throw new Error(`Cannot find the debug adapter of type '${session.type}': no extension says where it is.`);
    return { adapter: declared };
  }

  private async start(id: string, own: AdapterData | undefined): Promise<boolean> {
    const session = this.session(id);
    const { object } = session;
    const { debug } = this.host.window;
    const made = own ? undefined : await this.describe(object);
    const trackers = (session.trackers = await this.trackersFor(object));
    if (own && !trackers.length) return false;

    const tell = (what: (tracker: vscode.DebugAdapterTracker) => void) => {
      for (const { extension, tracker } of trackers) {
        try {
          extension.run(() => what(tracker));
        } catch (error) {
          reportError(error);
        }
      }
    };
    const listeners: AdapterListeners = {
      message: (message) => {
        tell((tracker) => tracker.onDidSendMessage?.(message));
        debug.onAdapterMessage(id, JSON.stringify(message));
      },
      log: (text) => debug.onAdapterLog(id, text),
      closed: (code, signal, error) => {
        session.adapter = undefined;
        if (error) tell((tracker) => tracker.onError?.(error));
        tell((tracker) => tracker.onExit?.(code ?? undefined, signal ?? undefined));
        debug.onAdapterClosed(id, code);
      },
    };
    tell((tracker) => tracker.onWillStartSession?.());
    let adapter: RunningAdapter;
    try {
      adapter = made && "inline" in made ? runInline(made.extension, made.inline, listeners) : await startAdapter(own ?? (made as { adapter: AdapterData }).adapter, listeners);
    } catch (error) {
      tell((tracker) => tracker.onError?.(error as Error));
      throw error;
    }
    session.adapter = {
      send: (message) => {
        tell((tracker) => tracker.onWillReceiveMessage?.(message));
        adapter.send(message);
      },
      stop: () => {
        tell((tracker) => tracker.onWillStopSession?.());
        adapter.stop();
      },
    };
    if (session.stopped) session.adapter.stop();
    return true;
  }

  // ---- For the window ----

  readonly service: HostDebug = {
    provide: async (type, dynamic, folder, cancel) => {
      const asked = [...this.providers].filter((one) => one.type === type && one.dynamic === dynamic);
      const token = tokenFor(cancel);
      const found = await Promise.all(asked.map(({ extension, provider }) => extension.run(() => provider.provideDebugConfigurations?.(this.folder(folder), token))));
      return found.flatMap((configurations) => (configurations ?? []) as ConfigurationData[]);
    },
    dynamicTypes: async () => [...new Set([...this.providers].filter(({ dynamic }) => dynamic).map(({ type }) => type))],
    resolve: async (step, type, folder, configuration, cancel) => {
      const method = step === "first" ? "resolveDebugConfiguration" : "resolveDebugConfigurationWithSubstitutedVariables";
      const token = tokenFor(cancel);
      const asked = new Set<vscode.DebugConfigurationProvider>();
      let current = configuration;
      let kind = type;
      for (let turn = 0; turn < MAX_TYPES; turn++) {
        const providers = [...this.providers].filter((one) => one.type === kind).concat([...this.providers].filter((one) => one.type === ANY));
        for (const { extension, provider } of providers) {
          // One can be there twice, for the two lists that it gives.
          if (asked.has(provider) || !provider[method]) continue;
          asked.add(provider);
          const result = await extension.run(() => provider[method]!(this.folder(folder), current as vscode.DebugConfiguration, token));
          if (!result) return result === null ? null : undefined;
          current = result;
        }
        // Another type has providers of its own.
        if (step === "last" || !current.type || current.type === kind) break;
        kind = current.type;
        asked.clear();
        await this.host.activator.activateByEvent(`onDebugResolve:${kind}`);
      }
      return current;
    },
    onSession: (session) => this.add(session),
    startAdapter: (session, own) => this.start(session, own),
    onMessage: (session, message) => this.sessions.get(session)?.adapter?.send(JSON.parse(message) as object),
    onStopAdapter: (id) => {
      const session = this.sessions.get(id);
      if (!session) return;
      session.stopped = true;
      session.adapter?.stop();
    },
    onStarted: (id) => {
      const session = this.sessions.get(id);
      if (!session || session.started) return;
      session.started = true;
      this.started.fire(session.object);
    },
    onEnded: (id) => {
      const session = this.sessions.get(id);
      this.sessions.delete(id);
      if (session?.started) this.ended.fire(session.object);
    },
    onRenamed: (session, name) => this.sessions.get(session)?.rename(name),
    onCustomEvent: (id, event, body) => {
      const session = this.sessions.get(id)?.object;
      if (session) this.custom.fire(Object.freeze({ session, event, body }));
    },
    onActive: (id, item) => {
      const session = id === undefined ? undefined : this.sessions.get(id)?.object;
      if (session !== this.active) {
        this.active = session;
        this.activeChanged.fire(session);
      }
      const of = item && this.sessions.get(item.session)?.object;
      const before = this.item;
      if (!of) this.item = undefined;
      else this.item = item.frame === undefined ? new DebugThread(of, item.thread) : new DebugStackFrame(of, item.thread, item.frame);
      if (before || this.item) this.itemChanged.fire(this.item);
    },
    onBreakpoints: (list, seen) => {
      // It does not know yet what an extension has just done.
      if (seen < this.changes) return;
      const before = new Map(this.breakpoints.map((breakpoint) => [breakpoint.id, breakpoint]));
      const [added, changed]: vscode.Breakpoint[][] = [[], []];
      this.breakpoints = list.map((data) => {
        const known = before.get(data.id);
        before.delete(data.id);
        const now = toBreakpoint(data);
        if (!known) {
          added!.push(now);
          return now;
        }
        if (JSON.stringify(dataOf(known)) !== JSON.stringify(dataOf(now))) changed!.push(Object.assign(known, now));
        return known;
      });
      const removed = [...before.values()];
      if (added!.length || changed!.length || removed.length) this.breakpointsChanged.fire(Object.freeze({ added: added!, changed: changed!, removed }));
    },
  };

  // ---- For extensions ----

  api(extension: Extension): typeof vscode.debug {
    const debug = this;
    const { window } = this.host;
    return Object.freeze<typeof vscode.debug>({
      get activeDebugSession() {
        return debug.active;
      },
      activeDebugConsole: Object.freeze({
        append: (value: string) => window.debug.onPrint(String(value)),
        appendLine: (value: string) => window.debug.onPrint(`${value}\n`),
      }),
      get breakpoints() {
        return [...debug.breakpoints];
      },
      get activeStackItem() {
        return debug.item;
      },
      onDidChangeActiveDebugSession: extension.event(this.activeChanged.event),
      onDidStartDebugSession: extension.event(this.started.event),
      onDidReceiveDebugSessionCustomEvent: extension.event(this.custom.event),
      onDidTerminateDebugSession: extension.event(this.ended.event),
      onDidChangeBreakpoints: extension.event(this.breakpointsChanged.event),
      onDidChangeActiveStackItem: extension.event(this.itemChanged.event),
      registerDebugConfigurationProvider: (type, provider, trigger) => {
        const entry: Provider = { type: String(type), dynamic: trigger === DebugConfigurationProviderTriggerKind.Dynamic, extension, provider };
        this.providers.add(entry);
        return new Disposable(() => this.providers.delete(entry));
      },
      registerDebugAdapterDescriptorFactory: (type, factory) => {
        const { contributes } = extension.data.manifest as { contributes?: { debuggers?: { type?: unknown }[] } };
        if (!Array.isArray(contributes?.debuggers) || !contributes.debuggers.some((one) => one?.type === type)) throw new Error(`The extension ${extension.id} does not contribute the debug type '${type}', so it cannot have its adapter.`);
        if (this.factories.has(type)) throw new Error(`There is a DebugAdapterDescriptorFactory for the debug type '${type}' already.`);
        const entry = { extension, factory };
        this.factories.set(type, entry);
        return new Disposable(() => this.factories.get(type) === entry && this.factories.delete(type));
      },
      registerDebugAdapterTrackerFactory: (type, factory) => {
        const entry = { type: String(type), extension, factory };
        this.trackerFactories.add(entry);
        return new Disposable(() => this.trackerFactories.delete(entry));
      },
      startDebugging: (folder, what, given) => {
        const options: vscode.DebugSessionOptions = given && "customRequest" in given ? { parentSession: given } : ((given as vscode.DebugSessionOptions | undefined) ?? {});
        return window.debug.start(folder?.uri.fsPath, typeof what === "string" ? what : { ...what }, {
          parent: options.parentSession?.id,
          managedByParent: options.lifecycleManagedByParent,
          compact: options.compact,
          noDebug: options.noDebug,
          keepUnsaved: options.suppressSaveBeforeStart,
          hideToolbar: options.suppressDebugToolbar,
          hideStatus: options.suppressDebugStatusbar,
          hideView: options.suppressDebugView,
          testRun: this.tests.idOfRun(options.testRun),
        });
      },
      stopDebugging: (session) => window.debug.stop(session?.id),
      addBreakpoints: (breakpoints) => {
        const added = breakpoints.filter(({ id }) => !this.breakpoints.some((known) => known.id === id));
        if (!added.length) return;
        this.changes++;
        this.breakpoints.push(...added);
        window.debug.onAddBreakpoints(added.map(dataOf));
        this.breakpointsChanged.fire(Object.freeze({ added, removed: [], changed: [] }));
      },
      removeBreakpoints: (breakpoints) => {
        const ids = new Set(breakpoints.map(({ id }) => id));
        const removed = this.breakpoints.filter(({ id }) => ids.has(id));
        if (!removed.length) return;
        this.changes++;
        this.breakpoints = this.breakpoints.filter(({ id }) => !ids.has(id));
        window.debug.onRemoveBreakpoints(removed.map(({ id }) => id));
        this.breakpointsChanged.fire(Object.freeze({ added: [], removed, changed: [] }));
      },
      asDebugSourceUri: (source, session) => {
        const place = placeOfSource(source as { path?: string }, session?.id);
        if (!place) throw new Error("Cannot create a uri from a source without a path or a reference.");
        if (place.query !== undefined) return Uri.from({ scheme: DEBUG_SCHEME, path: place.path, query: place.query });
        return isAddress(place.path) ? Uri.parse(place.path) : Uri.file(place.path);
      },
    });
  }
}

/** An extension that is the adapter itself. */
function runInline(extension: Extension, adapter: vscode.DebugAdapter, listeners: AdapterListeners): RunningAdapter {
  const listening = extension.run(() => adapter.onDidSendMessage((message) => listeners.message(message)));
  return {
    send: (message) => {
      try {
        extension.run(() => adapter.handleMessage(message));
      } catch (error) {
        reportError(error);
      }
    },
    stop: () => {
      listening.dispose();
      try {
        extension.run(() => adapter.dispose());
      } catch (error) {
        reportError(error);
      }
      listeners.closed(null, null);
    },
  };
}
