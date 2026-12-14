// One debug session (SRS WB-13): an adapter, spoken to over DAP, as VS Code's
// DebugSession and RawDebugSession run one: initialize, launch or attach,
// breakpoints once the adapter is initialized, configurationDone; threads
// and their stacks when it stops; stepping; terminate and disconnect.

import { computed, signal } from "@preact/signals";
import { language, t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { isAddress } from "../../extension-host/protocol/debug";
import type { BreakpointModel } from "./breakpoints";
import { DapClient, type DapTransport } from "./dapClient";
import type { LaunchConfig } from "./launchConfig";
import type {
  Breakpoint,
  Capabilities,
  EvaluateResponse,
  OutputEventBody,
  RunInTerminalArguments,
  Scope,
  Source,
  StackFrame,
  StartDebuggingArguments,
  StoppedEventBody,
  Thread,
  Variable,
} from "./protocol";

export type SessionState = "initializing" | "running" | "stopped" | "inactive";

export class ThreadModel {
  readonly frames = signal<readonly StackFrame[]>([]);
  /** Why it stopped; undefined while it runs. */
  readonly stopped = signal<StoppedEventBody | undefined>(undefined);
  totalFrames: number | undefined;

  constructor(
    readonly session: DebugSession,
    readonly id: number,
    public name: string,
  ) {}

  get canLoadMore(): boolean {
    return this.stopped.peek() !== undefined && (this.totalFrames === undefined ? false : this.frames.peek().length < this.totalFrames);
  }
}

/** What a session needs from the debug service. */
export interface SessionHost {
  readonly breakpoints: BreakpointModel;
  output(session: DebugSession, body: OutputEventBody): void;
  runInTerminal(session: DebugSession, args: RunInTerminalArguments): Promise<{ processId?: number; shellProcessId?: number }>;
  startDebugging(session: DebugSession, args: StartDebuggingArguments): Promise<void>;
  /** A thread stopped; its top frames are loaded. */
  stopped(session: DebugSession, thread: ThreadModel | undefined, details: StoppedEventBody): void;
  /** Threads ran on (their frames are gone). */
  continued(session: DebugSession): void;
  restartRequested(session: DebugSession, data: unknown): void;
  /** The adapter is gone. */
  ended(session: DebugSession): void;
  log(session: DebugSession, text: string): void;
  /** An event that the protocol does not have: an extension knows what it means. */
  custom?(session: DebugSession, event: string, body: unknown): void;
}

/** What whoever starts a session can ask for. */
export interface SessionOptions {
  /** Known before there is a session, as its adapter is there first. */
  id?: string;
  /** The session that it is under. */
  parent?: DebugSession;
  /** Stop and Restart go to the parent. */
  managedByParent?: boolean;
  folder?: string;
  /** The parent is not shown if this is its only one. */
  compact?: boolean;
  hideToolbar?: boolean;
  hideStatus?: boolean;
  hideView?: boolean;
  /** The run of an extension's tests that it is a part of. */
  testRun?: number;
}

/** Events of the protocol that nothing here has a use for. */
const UNUSED_EVENTS = new Set(["module", "loadedSource", "process", "memory", "progressStart", "progressUpdate", "progressEnd"]);

export class DebugSession {
  readonly id: string;
  /** Its name in views, which an extension can change. */
  readonly title = signal("");
  readonly threads = signal<readonly ThreadModel[]>([]);
  readonly initialized = signal(false);
  readonly ended = signal(false);
  /** The thread the person looks at, set by the debug service. */
  readonly focusedThreadId = signal<number | undefined>(undefined);
  capabilities: Capabilities = {};
  /** The debuggee's exit code, from an `exited` event. */
  exitCode: number | undefined;
  /** The adapter's own exit code, when it was a program and it ended. */
  adapterExitCode: number | null = null;
  /** Stop or Disconnect was asked for: the end is expected. */
  stopRequested = false;
  readonly client: DapClient;
  /** What the adapter said about each breakpoint, by our id. */
  readonly reported = new Map<string, Breakpoint>();
  private readyForBreakpoints = false;
  private terminateSent = false;
  private disconnecting = false;
  private threadsTimer: ReturnType<typeof setTimeout> | undefined;

  /** As VS Code's: stopped if the focused thread (else any) is stopped. */
  readonly state = computed<SessionState>(() => {
    if (this.ended.value) return "inactive";
    if (!this.initialized.value) return "initializing";
    const threads = this.threads.value;
    const focused = threads.find((t) => t.id === this.focusedThreadId.value);
    if (focused) return focused.stopped.value ? "stopped" : "running";
    return threads.some((t) => t.stopped.value) ? "stopped" : "running";
  });

  constructor(
    readonly configuration: LaunchConfig,
    transport: DapTransport,
    private readonly host: SessionHost,
    readonly options: SessionOptions = {},
  ) {
    this.id = options.id ?? crypto.randomUUID();
    this.title.value = configuration.name;
    this.client = new DapClient(transport);
    this.client.onEvent((event, body) => void this.onEvent(event, body));
    this.client.onClose((code) => this.onClose(code));
    this.client.reverseRequests = (command, args) => this.onRequest(command, args);
  }

  get name(): string {
    return this.title.value;
  }

  get parent(): DebugSession | undefined {
    return this.options.parent;
  }

  get isAttach(): boolean {
    return this.configuration.request === "attach";
  }

  /** initialize, then launch or attach; breakpoints go when the adapter says it is initialized. */
  async start(): Promise<void> {
    this.capabilities =
      (await this.client.request<Capabilities>("initialize", {
        clientID: "twominal-code",
        clientName: "Twominal Code",
        adapterID: this.configuration.type,
        pathFormat: "path",
        linesStartAt1: true,
        columnsStartAt1: true,
        supportsVariableType: true,
        supportsVariablePaging: true,
        supportsRunInTerminalRequest: true,
        locale: language,
        supportsProgressReporting: false,
        supportsInvalidatedEvent: true,
        supportsMemoryReferences: false,
        supportsArgsCanBeInterpretedByShell: true,
        supportsStartDebuggingRequest: true,
      })) ?? {};
    if (this.capabilities.exceptionBreakpointFilters) this.host.breakpoints.setExceptionFilters(this.capabilities.exceptionBreakpointFilters);
    await this.client.request(this.configuration.request, { ...this.configuration, __sessionId: this.id });
    this.initialized.value = true;
  }

  // ---- Events ----

  private async onEvent(event: string, body: unknown): Promise<void> {
    switch (event) {
      case "initialized":
        this.readyForBreakpoints = true;
        try {
          await this.sendAllBreakpoints();
        } finally {
          if (this.capabilities.supportsConfigurationDoneRequest) await this.client.request("configurationDone").catch((e: Error) => this.host.log(this, e.message));
        }
        break;
      case "stopped":
        await this.handleStopped(body as StoppedEventBody);
        break;
      case "continued": {
        const { threadId, allThreadsContinued } = (body ?? {}) as { threadId?: number; allThreadsContinued?: boolean };
        this.markContinued(threadId, allThreadsContinued !== false);
        break;
      }
      case "thread": {
        const { reason, threadId } = (body ?? {}) as { reason?: string; threadId?: number };
        if (reason === "exited") this.threads.value = this.threads.peek().filter((t) => t.id !== threadId);
        else this.scheduleThreads();
        break;
      }
      case "output": {
        const output = body as OutputEventBody;
        if (output && output.category !== "telemetry") this.host.output(this, output);
        break;
      }
      case "breakpoint": {
        const { reason, breakpoint } = (body ?? {}) as { reason?: string; breakpoint?: Breakpoint };
        if (breakpoint && reason === "changed") {
          for (const [id, known] of this.reported) if (known.id !== undefined && known.id === breakpoint.id) this.reported.set(id, { ...known, ...breakpoint });
          this.host.breakpoints.changedByAdapter(breakpoint);
        }
        break;
      }
      case "capabilities":
        this.capabilities = { ...this.capabilities, ...((body as { capabilities?: Capabilities })?.capabilities ?? {}) };
        break;
      case "exited":
        this.exitCode = (body as { exitCode?: number })?.exitCode;
        break;
      case "terminated": {
        const restart = (body as { restart?: unknown } | undefined)?.restart;
        if (restart !== undefined && restart !== false) this.host.restartRequested(this, restart);
        else await this.disconnect({ terminateDebuggee: false });
        break;
      }
      case "invalidated":
        for (const thread of this.threads.peek()) if (thread.stopped.peek()) await this.fetchFrames(thread, 0, Math.max(20, thread.frames.peek().length), true);
        this.host.continued(this);
        break;
      default:
        if (!UNUSED_EVENTS.has(event)) this.host.custom?.(this, event, body);
    }
  }

  private async handleStopped(details: StoppedEventBody): Promise<void> {
    await this.fetchThreads();
    const threads = this.threads.peek();
    for (const thread of threads) {
      if (details.allThreadsStopped || thread.id === details.threadId) {
        thread.stopped.value = details;
        thread.frames.value = [];
        thread.totalFrames = undefined;
      }
    }
    const thread = threads.find((t) => t.id === details.threadId) ?? (details.allThreadsStopped ? threads[0] : undefined);
    if (thread) await this.fetchFrames(thread, 0, 20);
    this.host.stopped(this, thread, details);
  }

  private markContinued(threadId: number | undefined, all: boolean): void {
    for (const thread of this.threads.peek()) {
      if (all || thread.id === threadId) {
        thread.stopped.value = undefined;
        thread.frames.value = [];
        thread.totalFrames = undefined;
      }
    }
    this.host.continued(this);
  }

  private scheduleThreads(): void {
    clearTimeout(this.threadsTimer);
    this.threadsTimer = setTimeout(() => void this.fetchThreads(), 50);
  }

  async fetchThreads(): Promise<void> {
    if (this.ended.peek()) return;
    const response = await this.client.request<{ threads?: Thread[] }>("threads").catch(() => undefined);
    if (!response) return;
    const previous = new Map(this.threads.peek().map((t) => [t.id, t]));
    this.threads.value = (response.threads ?? []).map((t) => {
      const existing = previous.get(t.id);
      if (existing) {
        existing.name = t.name;
        return existing;
      }
      return new ThreadModel(this, t.id, t.name);
    });
  }

  /** Loads frames of a stopped thread: from `start`, `levels` of them (appended unless `replace`). */
  async fetchFrames(thread: ThreadModel, start: number, levels: number, replace = start === 0): Promise<void> {
    const response = await this.client
      .request<{ stackFrames?: StackFrame[]; totalFrames?: number }>("stackTrace", { threadId: thread.id, startFrame: start, levels })
      .catch((e: Error) => {
        this.host.log(this, e.message);
        return undefined;
      });
    if (!response || !thread.stopped.peek()) return;
    const frames = response.stackFrames ?? [];
    thread.frames.value = replace ? frames : [...thread.frames.peek(), ...frames];
    // No total: more may follow while a full page came back.
    thread.totalFrames = response.totalFrames ?? (frames.length >= levels ? thread.frames.peek().length + 1 : thread.frames.peek().length);
  }

  // ---- Breakpoints ----

  private supports() {
    return {
      conditions: !!this.capabilities.supportsConditionalBreakpoints,
      hitConditions: !!this.capabilities.supportsHitConditionalBreakpoints,
      logPoints: !!this.capabilities.supportsLogPoints,
    };
  }

  async sendAllBreakpoints(): Promise<void> {
    const paths = [...new Set(this.host.breakpoints.source.peek().map((b) => b.path))];
    await Promise.all(paths.map((p) => this.sendBreakpoints(p)));
    await this.sendFunctionBreakpoints();
    await this.sendExceptionBreakpoints();
  }

  async sendBreakpoints(path: string): Promise<void> {
    if (!this.readyForBreakpoints || this.ended.peek()) return;
    const { sent, args } = this.host.breakpoints.sourceArgs(path, this.supports());
    const response = await this.client
      .request<{ breakpoints?: Breakpoint[] }>("setBreakpoints", { source: { path, name: basename(isAddress(path) ? path.replace(/[?#].*$/s, "") : path) }, lines: args.map((a) => a.line), breakpoints: args, sourceModified: false })
      .catch((e: Error) => {
        this.host.log(this, e.message);
        return undefined;
      });
    if (response) this.setStatus(sent, response.breakpoints ?? []);
  }

  private setStatus(sent: readonly { id: string }[], received: readonly Breakpoint[]): void {
    sent.forEach(({ id }, i) => received[i] && this.reported.set(id, received[i]));
    this.host.breakpoints.setStatus(sent, received);
  }

  async sendFunctionBreakpoints(): Promise<void> {
    if (!this.readyForBreakpoints || this.ended.peek() || !this.capabilities.supportsFunctionBreakpoints) return;
    const { sent, args } = this.host.breakpoints.functionArgs();
    const response = await this.client.request<{ breakpoints?: Breakpoint[] }>("setFunctionBreakpoints", { breakpoints: args }).catch((e: Error) => {
      this.host.log(this, e.message);
      return undefined;
    });
    if (response) this.setStatus(sent, response.breakpoints ?? []);
  }

  async sendExceptionBreakpoints(): Promise<void> {
    if (!this.readyForBreakpoints || this.ended.peek() || !this.capabilities.exceptionBreakpointFilters?.length) return;
    const offered = new Set(this.capabilities.exceptionBreakpointFilters.map((f) => f.filter));
    const { filters, filterOptions } = this.host.breakpoints.exceptionArgs();
    const args: Record<string, unknown> = { filters: filters.filter((f) => offered.has(f)) };
    if (this.capabilities.supportsExceptionFilterOptions) args.filterOptions = filterOptions.filter((f) => offered.has(f.filterId));
    await this.client.request("setExceptionBreakpoints", args).catch((e: Error) => this.host.log(this, e.message));
  }

  // ---- Execution ----

  async continue(threadId: number): Promise<void> {
    const response = await this.client.request<{ allThreadsContinued?: boolean } | undefined>("continue", { threadId });
    this.markContinued(threadId, response?.allThreadsContinued !== false);
  }

  private async step(command: "next" | "stepIn" | "stepOut", threadId: number): Promise<void> {
    const args: Record<string, unknown> = { threadId };
    if (this.capabilities.supportsSingleThreadExecutionRequests) args.singleThread = false;
    await this.client.request(command, args);
    // As VS Code: the stepped thread runs until the adapter says it stopped.
    this.markContinued(threadId, false);
  }

  next(threadId: number): Promise<void> {
    return this.step("next", threadId);
  }

  stepIn(threadId: number): Promise<void> {
    return this.step("stepIn", threadId);
  }

  stepOut(threadId: number): Promise<void> {
    return this.step("stepOut", threadId);
  }

  async pause(threadId: number): Promise<void> {
    await this.client.request("pause", { threadId });
  }

  /** Stop: terminate the debuggee if the adapter can (once), else disconnect. */
  async terminate(restart = false): Promise<void> {
    if (this.ended.peek()) return;
    this.stopRequested = true;
    if (this.capabilities.supportsTerminateRequest && this.configuration.request === "launch" && !this.terminateSent) {
      this.terminateSent = true;
      await this.withTimeout(this.client.request("terminate", { restart }), 2000).catch(() => undefined);
      // An adapter that ignores it is disconnected.
      if (!this.ended.peek()) setTimeout(() => void this.disconnect({ restart, terminateDebuggee: true }), 1000);
      return;
    }
    await this.disconnect({ restart, terminateDebuggee: true });
  }

  /** Ends the session; the adapter goes too. */
  async disconnect(options: { restart?: boolean; terminateDebuggee?: boolean } = {}): Promise<void> {
    if (this.ended.peek() || this.disconnecting) return;
    this.disconnecting = true;
    this.stopRequested = true;
    await this.withTimeout(this.client.request("disconnect", { restart: !!options.restart, terminateDebuggee: options.terminateDebuggee }), 2000).catch(() => undefined);
    this.client.close();
  }

  async restart(configuration: LaunchConfig): Promise<void> {
    await this.client.request("restart", { arguments: { ...configuration, __sessionId: this.id } });
  }

  // ---- Inspection ----

  async scopes(frameId: number): Promise<Scope[]> {
    const response = await this.client.request<{ scopes?: Scope[] }>("scopes", { frameId });
    return response?.scopes ?? [];
  }

  async variables(variablesReference: number, start?: number, count?: number): Promise<Variable[]> {
    const args: Record<string, unknown> = { variablesReference };
    if (start !== undefined) {
      args.start = start;
      args.count = count;
      args.filter = "indexed";
    }
    const response = await this.client.request<{ variables?: Variable[] }>("variables", args);
    return response?.variables ?? [];
  }

  evaluate(expression: string, frameId: number | undefined, context: "watch" | "repl" | "hover" | "clipboard"): Promise<EvaluateResponse> {
    return this.client.request<EvaluateResponse>("evaluate", { expression, frameId, context });
  }

  /** The text of a source that only the adapter has. */
  async source(source: Source): Promise<string> {
    const response = await this.client.request<{ content?: string }>("source", { sourceReference: source.sourceReference ?? 0, source });
    return response?.content ?? "";
  }

  async setVariable(variablesReference: number, name: string, value: string): Promise<{ value: string; type?: string; variablesReference?: number }> {
    return this.client.request("setVariable", { variablesReference, name, value });
  }

  // ---- The adapter's requests ----

  private async onRequest(command: string, args: unknown): Promise<unknown> {
    if (command === "runInTerminal") return this.host.runInTerminal(this, args as RunInTerminalArguments);
    if (command === "startDebugging") {
      await this.host.startDebugging(this, args as StartDebuggingArguments);
      return {};
    }
    throw new Error(t("Unsupported request '{0}'.", command));
  }

  private onClose(code: number | null): void {
    this.adapterExitCode = code;
    clearTimeout(this.threadsTimer);
    if (this.ended.peek()) return;
    for (const thread of this.threads.peek()) {
      thread.stopped.value = undefined;
      thread.frames.value = [];
    }
    this.ended.value = true;
    this.host.ended(this);
  }

  private withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
    return Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms))]);
  }
}
