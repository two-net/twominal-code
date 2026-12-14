// Debugging between the window and the extension host (SRS EXT-6). The
// window runs the sessions. Extensions complete their configurations, have
// adapters, and hear what happens in them.

import { batch, effect, untracked } from "@preact/signals";
import { toDisposable } from "../../../base/event";
import { t } from "../../../base/l10n";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { BreakpointData, ConfigurationData, SessionData, WindowDebug } from "../../../extension-host/protocol/debug";
import { getOutputChannel } from "../../output/output";
import type { DapTransport } from "../../debug/dapClient";
import type { DebugExtensions } from "../../debug/debugExtensions";
import { breakpoints, focusedFrame, focusedSession, focusedThread, sessionEvents, sessions, startDebugging, stopAll, stopSession } from "../../debug/debugService";
import type { DebugSession } from "../../debug/debugSession";
import type { LaunchConfig } from "../../debug/launchConfig";
import { repl } from "../../debug/repl";
import { placeOf, placeUri } from "../../debug/sources";
import { onDidCancel } from "../../testing/results";
import { monacoUri } from "./documents";

const sessionOf = (id: string): DebugSession => {
  const session = sessions.peek().find((one) => one.id === id);
  if (!session) throw new Error(t("The debug session is over."));
  return session;
};

const dataOf = ({ id, configuration, name, options }: DebugSession): SessionData => ({ id, type: configuration.type, name, parent: options.parent?.id, folder: options.folder, configuration });

// ---- Breakpoints ----

function breakpointData(): BreakpointData[] {
  return [
    ...breakpoints.source.value.map(({ id, enabled, condition, hitCondition, logMessage, path, line, column }) => ({ id, enabled, condition, hitCondition, logMessage, place: { uri: placeUri(path), line: line - 1, column: (column ?? 1) - 1 } })),
    ...breakpoints.functions.value.map(({ id, enabled, condition, hitCondition, name }) => ({ id, enabled, condition, hitCondition, place: { functionName: name } })),
  ];
}
function add({ place, ...options }: BreakpointData): void {
  if ("uri" in place) breakpoints.add(placeOf(monacoUri(place.uri)), place.line + 1, { ...options, ...(place.column ? { column: place.column + 1 } : {}) });
  else breakpoints.addFunction(place.functionName, options);
}

// ---- Adapters ----

/** An adapter that the host runs. What it says before anyone listens waits. */
class HostTransport implements DapTransport {
  private readonly early: string[] = [];
  private listener: ((message: string) => void) | undefined;
  private closeListener: ((code: number | null) => void) | undefined;
  private code: number | null | undefined;

  constructor(
    private readonly run: HostRun,
    private readonly id: string,
  ) {}

  send(message: string): void {
    if (this.code === undefined) this.run.host.debug.onMessage(this.id, message);
  }
  onMessage(listener: (message: string) => void): void {
    this.listener = listener;
    for (const message of this.early.splice(0)) listener(message);
  }
  onClose(listener: (code: number | null) => void): void {
    this.closeListener = listener;
    if (this.code !== undefined) queueMicrotask(() => listener(this.code!));
  }
  close(): void {
    if (this.code === undefined) this.run.host.debug.onStopAdapter(this.id);
  }

  receive(message: string): void {
    if (this.listener) this.listener(message);
    else this.early.push(message);
  }
  closed(code: number | null): void {
    if (this.code !== undefined) return;
    this.code = code;
    this.closeListener?.(code);
  }
}

interface Link {
  transports: Map<string, HostTransport>;
  /** How many changes of breakpoints by extensions have been made. */
  seen: number;
}
const links = new WeakMap<HostRun, Link>();
function linkOf(run: HostRun): Link {
  let link = links.get(run);
  if (!link) links.set(run, (link = { transports: new Map(), seen: 0 }));
  return link;
}

export function debugServices(run: HostRun): WindowDebug {
  const link = linkOf(run);
  const tellBreakpoints = () => run.host.debug.onBreakpoints(untracked(breakpointData), link.seen);
  // Its extension waits for the program, which would go on without the tests.
  run.store.add(
    onDidCancel((result) => {
      for (const session of sessions.peek()) if (session.options.testRun !== undefined && result.known.has(session.options.testRun)) void stopSession(session);
    }),
  );
  return {
    start: async (folder, what, { parent, ...options }) => {
      const given = typeof what === "string" ? { name: what, mustExist: true } : { config: what as LaunchConfig };
      return startDebugging({ ...given, ...options, folder, parent: parent === undefined ? undefined : sessionOf(parent) });
    },
    stop: async (id) => {
      if (id === undefined) return stopAll();
      const session = sessions.peek().find((one) => one.id === id);
      if (session) await stopSession(session);
    },
    request: async (id, command, args) => sessionOf(id).client.request(command, args),
    breakpoint: async (id, breakpoint) => sessionOf(id).reported.get(breakpoint),
    onRename: (id, name) => {
      const session = sessions.peek().find((one) => one.id === id);
      if (session) session.title.value = name;
    },
    onAddBreakpoints: (list) => {
      link.seen++;
      const known = new Set([...breakpoints.source.peek(), ...breakpoints.functions.peek()].map(({ id }) => id));
      batch(() => {
        for (const one of list) if (!known.has(one.id)) add(one);
      });
      tellBreakpoints();
    },
    onRemoveBreakpoints: (ids) => {
      link.seen++;
      const removed = new Set(ids);
      breakpoints.remove([...breakpoints.source.peek(), ...breakpoints.functions.peek()].filter(({ id }) => removed.has(id)));
      tellBreakpoints();
    },
    onPrint: (text) => repl.output(undefined, { category: "console", output: text }),
    onAdapterMessage: (id, message) => link.transports.get(id)?.receive(message),
    onAdapterLog: (id, text) => {
      const type = sessions.peek().find((one) => one.id === id)?.configuration.type;
      getOutputChannel("debugAdapters", "Debug Adapters").appendLine(type ? `[${type}] ${text}` : text);
    },
    onAdapterClosed: (id, code) => {
      link.transports.get(id)?.closed(code);
      link.transports.delete(id);
    },
  };
}

/** Tells the host of the sessions, the breakpoints, and what the user looks at. */
export function followDebug(run: HostRun): void {
  const { debug } = run.host;
  const { store } = run;
  const link = linkOf(run);
  // Those that were there before.
  for (const session of sessions.peek()) {
    debug.onSession(dataOf(session));
    if (session.initialized.peek()) debug.onStarted(session.id);
  }
  store.add(sessionEvents.onDidStart((session) => debug.onStarted(session.id)));
  store.add(sessionEvents.onDidEnd((session) => debug.onEnded(session.id)));
  store.add(sessionEvents.onDidReceiveCustom(({ session, event, body }) => debug.onCustomEvent(session.id, event, body)));
  const names = new Map<string, string>();
  const follow = [
    effect(() => {
      for (const { id, configuration, title } of sessions.value) {
        if (title.value !== (names.get(id) ?? configuration.name)) debug.onRenamed(id, title.value);
        names.set(id, title.value);
      }
    }),
    effect(() => {
      const session = focusedSession.value;
      const thread = focusedThread.value;
      const isThere = session && !session.ended.value;
      const frame = focusedFrame.value;
      debug.onActive(isThere ? session.id : undefined, isThere && thread?.stopped.value ? { session: thread.session.id, thread: thread.id, frame: frame?.id } : undefined);
    }),
    effect(() => debug.onBreakpoints(breakpointData(), link.seen)),
  ];
  store.add(
    toDisposable(() => {
      for (const stop of follow) stop();
      // Its adapters went with it.
      for (const transport of link.transports.values()) transport.closed(null);
      link.transports.clear();
    }),
  );
}

/** What the debug service asks extensions. `ready` gives the host that runs. */
export function debugExtensions(ready: () => Promise<HostRun | undefined>, activate: (event: string) => Promise<void>): DebugExtensions {
  return {
    provide: async (type, dynamic, folder) => {
      const event = dynamic ? "onDebugDynamicConfigurations" : "onDebugInitialConfigurations";
      await Promise.all([activate(event), activate(`${event}:${type}`), activate(`onDebugResolve:${type}`)]);
      const run = await ready();
      return run ? ((await run.host.debug.provide(type, dynamic, folder)) as LaunchConfig[]) : [];
    },
    dynamicTypes: async () => (await ready())?.host.debug.dynamicTypes() ?? [],
    resolve: async (step, type, folder, configuration) => {
      if (step === "first") await Promise.all([activate("onDebug"), activate(`onDebugResolve:${type}`)]);
      const run = await ready();
      return run ? ((await run.host.debug.resolve(step, type, folder, configuration)) as Partial<LaunchConfig> | null | undefined) : configuration;
    },
    connect: async (session, launch) => {
      await activate(`onDebugAdapterProtocolTracker:${session.type}`);
      const run = await ready();
      if (!run) return undefined;
      const { transports } = linkOf(run);
      const transport = new HostTransport(run, session.id);
      transports.set(session.id, transport);
      run.host.debug.onSession({ ...session, configuration: session.configuration as ConfigurationData });
      try {
        if (await run.host.debug.startAdapter(session.id, launch)) return transport;
        transports.delete(session.id);
        return undefined;
      } catch (error) {
        transports.delete(session.id);
        run.host.debug.onEnded(session.id);
        throw error;
      }
    },
  };
}
