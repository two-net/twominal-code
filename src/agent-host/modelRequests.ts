// The user's agents as language models for extensions (SRS EXT-15, A2: this
// app has no access to models itself). An extension's request is a short
// conversation with an agent that may read in the workspace and do nothing
// else. It is not a thread: it is in no list, and nothing that was said is
// kept. What the agent does is recorded (`sideRecord.ts`).
//
// An extension can give tools along that it runs itself. The agent gets them
// in a tool server of this app's own (`ownServer.ts`). Its call ends the
// answer, as it does with a model; the agent waits meanwhile, and goes on
// when the extension asks again and brings what the tool answered.

import { realPaths } from "../platform/ipc";
import { closeRun, newRun, openConnection, type Run } from "./agentProcess";
import { promptOf, REQUEST_SERVER, resultsIn, type ModelPiece, type ModelQuestion } from "./modelText";
import { operationOf, type Boundary } from "./operations";
import { serveTools, type OwnServer, type ToolAnswer } from "./ownServer";
import { choicesOf } from "./permissions";
import { endedProblem, ProblemError, problemOf } from "./problems";
import { askingMode } from "./profiles";
import type { LaunchPlan } from "./catalog";
import type { AgentRequests, ConfigOption, SessionEvent, ToolCall } from "./protocol/types";
import { onlyReads } from "./readOnly";
import type { AgentServices } from "./session";
import { SideActions } from "./sideRecord";
import { Transcript } from "./transcript";

/** An agent that nobody asks anything is ended after this. */
const IDLE_LIMIT = 5 * 60_000;
/** An extension that does not bring what its tool answered is not waited for longer. */
const HOLD_LIMIT = 10 * 60_000;
/** Models use several tools at once: the calls that follow each other this fast are one answer. */
const GATHER = 150;

/** The request was stopped by whoever made it. */
export class RequestStopped extends Error {
  constructor() {
    super("The request was cancelled.");
  }
}
/** The agent refused to answer. */
export class RequestRefused extends Error {}

type Listener = (piece: ModelPiece) => void;

/** One conversation. It lives until its turn ends, over as many requests as that takes. */
class Conversation {
  private readonly transcript = new Transcript();
  /** Calls of tools that the agent waits for. `told`: the extension has heard of it. */
  private readonly held = new Map<string, { told: boolean; resolve(answer: ToolAnswer): void; reject(error: Error): void }>();
  /** What came while nobody listened. */
  private waiting: ModelPiece[] = [];
  private listener: Listener | undefined;
  private end: ((error?: Error) => void) | undefined;
  private over: { error?: Error } | undefined;
  private gathering: ReturnType<typeof setTimeout> | undefined;
  private holding: ReturnType<typeof setTimeout> | undefined;
  private calls = 0;
  sessionId = "";
  server: OwnServer | undefined;
  /** How often the agent was put back into a mode in which it asks. */
  resets = 0;

  constructor(
    private readonly boundary: () => Boundary,
    /** For the record. */
    readonly actions: SideActions,
    private readonly onClose: () => void,
  ) {}

  /** Its turn runs. */
  get open(): boolean {
    return this.sessionId !== "" && !this.over;
  }
  waitsFor(ids: Iterable<string>): boolean {
    return [...ids].some((id) => this.held.has(id));
  }

  /** The agent calls a tool of the extension's. */
  call(name: string, input: object, signal: AbortSignal): Promise<ToolAnswer> {
    this.actions.used(name);
    const id = `${this.sessionId}:${++this.calls}`;
    return new Promise((resolve, reject) => {
      this.held.set(id, { told: false, resolve, reject });
      signal.addEventListener("abort", () => this.held.delete(id), { once: true });
      this.tell({ type: "call", id, name, input });
    });
  }

  /** Brings what tools answered. Those that the extension left out failed. */
  answer(results: ReadonlyMap<string, ModelPiece[]>, more: readonly ModelPiece[]): void {
    clearTimeout(this.holding);
    const told = [...this.held].filter(([id, { told }]) => told || results.has(id));
    told.forEach(([id, { resolve, reject }], index) => {
      this.held.delete(id);
      const parts = results.get(id);
      if (!parts) return reject(new Error("The program gave no answer of this tool."));
      // An agent in the middle of its turn can be told something only so.
      const added = index === told.length - 1 && more.length ? [{ type: "text" as const, text: "\n\nThe program adds:\n" }, ...more] : [];
      resolve([...parts, ...added].flatMap((part): ToolAnswer => (part.type === "text" || part.type === "image" ? [part] : [])));
    });
  }

  private tell(piece: ModelPiece): void {
    if (!this.listener) return void this.waiting.push(piece);
    this.listener(piece);
    if (piece.type !== "call") return;
    const held = this.held.get(piece.id);
    if (held) held.told = true;
    clearTimeout(this.gathering);
    this.gathering = setTimeout(() => this.end?.(), GATHER);
  }

  /** Done when the turn is over, or the extension has to run tools. */
  async listen(listener: Listener, signal: AbortSignal): Promise<void> {
    try {
      await new Promise<void>((resolve, reject) => {
        this.end = (error) => (error ? reject(error) : resolve());
        signal.addEventListener("abort", () => reject(new RequestStopped()), { once: true });
        if (signal.aborted) return reject(new RequestStopped());
        this.listener = listener;
        for (const piece of this.waiting.splice(0)) this.tell(piece);
        if (this.over) this.end(this.over.error);
      });
    } catch (error) {
      this.close();
      throw error;
    } finally {
      clearTimeout(this.gathering);
      this.listener = this.end = undefined;
    }
    if (this.over) return this.close();
    this.holding = setTimeout(() => this.close(), HOLD_LIMIT);
  }

  onEvent(event: SessionEvent): void {
    if (event.type === "message" && event.role === "agent" && event.part.type === "text") this.tell({ type: "text", text: event.part.text });
    else if (event.type === "tool") {
      this.transcript.tool(event.patch);
      if (event.patch.status === "completed" || event.patch.status === "failed") this.record(this.transcript.toolCall(event.patch.id)!);
    } else if (event.type === "turn" && event.state === "idle") this.finish(event.stopReason === "refusal" ? new RequestRefused("The agent refused to answer.") : undefined);
    else if (event.type === "turn" && event.state === "failed") this.finish(event.error);
  }
  private record(call: ToolCall): void {
    // A tool of the extension's is on the record when it is used.
    if (!this.isOwnTool(call)) this.actions.ended(call);
  }
  finish(error?: Error): void {
    this.over ??= error ? { error } : {};
    for (const call of this.transcript.openCalls()) this.record(call);
    this.end?.(error);
  }

  /** A tool of the extension's is the extension's matter. Of the agent's own, only those that read. */
  async permission({ tool, options }: Parameters<AgentRequests["permission"]>[0]): Promise<string | undefined> {
    this.transcript.tool(tool);
    const call: ToolCall = this.transcript.toolCall(tool.id)!;
    const { allow } = choicesOf(options, call.kind);
    if (allow && this.isOwnTool(call)) return allow.id;
    const operation = await operationOf(call, this.boundary());
    const allowed = allow !== undefined && (await onlyReads(operation));
    this.actions.answered(tool.id, operation, allowed);
    if (allowed) return allow.id;
    return (options.find((option) => option.kind === "reject_once") ?? options.find((option) => option.kind === "reject_always"))?.id;
  }
  private isOwnTool({ title, kind, content, rawInput }: ToolCall): boolean {
    if (!this.server || ["execute", "edit", "delete", "move", "switch_mode"].includes(kind) || content.some((item) => item.type === "diff")) return false;
    return title.includes(REQUEST_SERVER) || (rawInput as { server?: unknown } | undefined)?.server === REQUEST_SERVER;
  }

  close(): void {
    clearTimeout(this.holding);
    this.server?.close();
    for (const call of this.transcript.openCalls()) this.record(call);
    for (const { reject } of this.held.values()) reject(new Error("The request is over."));
    this.held.clear();
    this.onClose();
  }
}

/** One agent process, for the requests of all extensions. */
class ModelAgent {
  private readonly run: Run = newRun();
  private readonly conversations = new Set<Conversation>();
  private readonly ready: Promise<void>;
  private plan: LaunchPlan | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly agent: { id: string; name: string },
    private readonly folder: string,
    private readonly services: AgentServices,
    private readonly onEnd: () => void,
  ) {
    this.ready = this.start();
    this.ready.catch(() => this.close());
  }

  private async start(): Promise<void> {
    this.plan = await this.services.launchPlan(this.agent.id, this.folder);
    // Ended while the user was asked, or with the workspace's trust.
    if (this.run.stopping) throw new RequestStopped();
    this.run.connection = await openConnection(
      this.run,
      this.plan,
      this.folder,
      this.services,
      this.agent.name,
      this.requests(),
      (id, event) => {
        const conversation = this.of(id);
        conversation?.onEvent(event);
        if (conversation && event.type === "options") this.holdAskMode(conversation, event.options).catch((error: unknown) => conversation.finish(error as Error));
      },
      (code, signal) => {
        const error = new ProblemError(endedProblem(this.agent.name, code, signal, this.run.log));
        for (const one of this.conversations) one.finish(error);
        this.close();
      },
    );
  }

  private of = (sessionId: string) => [...this.conversations].find((one) => one.sessionId === sessionId);

  private boundary = (): Boundary => {
    const { home } = this.services;
    return { roots: this.services.roots(), cwd: this.folder, ...(home ? { home } : {}), realPaths };
  };

  private requests(): AgentRequests {
    const refuse = () => {
      throw new Error("Nothing is changed or run from here. Only give the answer.");
    };
    const actionsOf = (sessionId: string) => {
      const conversation = this.of(sessionId);
      if (!conversation) throw new Error("The request is over.");
      return conversation.actions;
    };
    return {
      permission: async (request) => this.of(request.sessionId)?.permission(request),
      readTextFile: async (request) => (await actionsOf(request.sessionId).read(request)).text,
      writeTextFile: async ({ sessionId, path }) => {
        await actionsOf(sessionId).refuse({ path });
        return refuse();
      },
      createTerminal: async ({ sessionId, command, args }) => {
        await actionsOf(sessionId).refuse({ command: [command, ...args].join(" ") });
        return refuse();
      },
      terminalOutput: refuse,
      waitForTerminal: async () => refuse(),
      killTerminal: refuse,
      releaseTerminal: refuse,
    };
  }

  /** What it must not do can be refused only if it asks. */
  private async holdAskMode(conversation: Conversation, options: readonly ConfigOption[]): Promise<void> {
    const { change, decidesItself } = askingMode(this.plan, options);
    if (decidesItself || (change && ++conversation.resets > 5)) throw new Error(`${this.agent.name} cannot be made to ask before it changes something, so extensions cannot use it as a language model.`);
    if (change) await this.run.connection!.setOption(conversation.sessionId, change.option, change.target);
  }

  private async open(question: ModelQuestion, asker: string): Promise<Conversation> {
    clearTimeout(this.idle);
    const actions = new SideActions(this.services.sideRecord, this.agent.name, asker, this.boundary);
    const conversation = new Conversation(this.boundary, actions, () => {
      this.conversations.delete(conversation);
      const { connection } = this.run;
      if (conversation.sessionId && connection && !this.run.stopping) {
        if (conversation.open) connection.cancel(conversation.sessionId);
        if (connection.capabilities.close) void connection.closeSession(conversation.sessionId).catch(() => undefined);
      }
      this.rest();
    });
    this.conversations.add(conversation);
    try {
      await this.ready;
      const connection = this.run.connection!;
      if (question.tools.length) {
        const tools = question.tools.map(({ name, description, schema }) => ({ name, description, inputSchema: { type: "object", properties: {}, ...schema } }));
        conversation.server = await serveTools({ name: REQUEST_SERVER, title: "Tools of the program that asks", version: this.services.version, list: () => tools, call: (name, input, signal) => conversation.call(name, input, signal) });
      }
      // Without the user's tool servers: they would take time to start, and are refused anyway.
      const { sessionId, options } = await connection.newSession({ cwd: this.folder, additionalDirectories: this.services.roots().filter((root) => root !== this.folder), toolServers: conversation.server ? [conversation.server.server] : [], ...(this.plan?.meta ? { meta: this.plan.meta } : {}) });
      conversation.sessionId = sessionId;
      await this.holdAskMode(conversation, options);
      connection.prompt(sessionId, promptOf(question, connection.capabilities.images));
      return conversation;
    } catch (error) {
      conversation.close();
      // The user may do something about it, such as sign in, which a process that runs would not notice.
      if (!this.conversations.size) this.close();
      throw error;
    }
  }

  /** Starting an agent takes a while. Whoever stops the request does not wait for that. */
  private opened(question: ModelQuestion, asker: string, signal: AbortSignal): Promise<Conversation> {
    const opening = this.open(question, asker);
    return new Promise((resolve, reject) => {
      const stop = () => {
        reject(new RequestStopped());
        opening.then((conversation) => conversation.close()).catch(() => undefined);
      };
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      opening.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
    });
  }

  async ask(question: ModelQuestion, asker: string, listener: Listener, signal: AbortSignal): Promise<void> {
    const { results, more } = resultsIn(question);
    let conversation = [...this.conversations].find((one) => one.waitsFor(results.keys()));
    try {
      if (conversation) conversation.answer(results, more);
      else conversation = await this.opened(question, asker, signal);
      await conversation.listen(listener, signal);
    } catch (error) {
      if (error instanceof RequestStopped || error instanceof RequestRefused) throw error;
      const { message, advice } = problemOf(error, this.agent, this.run.connection?.authMethods);
      throw new Error(advice ? `${message} ${advice}` : message);
    }
  }

  private rest(): void {
    clearTimeout(this.idle);
    if (!this.conversations.size && !this.run.stopping) this.idle = setTimeout(() => this.close(), IDLE_LIMIT);
  }

  close(): void {
    if (this.run.stopping) return;
    this.run.stopping = true;
    for (const one of [...this.conversations]) one.close();
    clearTimeout(this.idle);
    closeRun(this.run);
    this.onEnd();
  }
}

export class ModelRequests {
  private readonly agents = new Map<string, ModelAgent>();

  constructor(private readonly services: AgentServices) {}

  /** Asks an agent for an extension, `asker`. What it says comes piece by piece; done when the answer is whole. */
  async ask(agent: { id: string; name: string }, folder: string, asker: string, question: ModelQuestion, listener: Listener, signal: AbortSignal): Promise<void> {
    const key = JSON.stringify([agent.id, folder]);
    let running = this.agents.get(key);
    if (!running) {
      const started: ModelAgent = (running = new ModelAgent(agent, folder, this.services, () => this.agents.get(key) === started && this.agents.delete(key)));
      this.agents.set(key, started);
    }
    await running.ask(question, asker, listener, signal);
  }

  stop(): void {
    for (const agent of [...this.agents.values()]) agent.close();
  }
}

