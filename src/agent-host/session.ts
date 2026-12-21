// A session with an agent: one thread of the Agents view, and later one
// column of the Harness (SRS ARC-5). It has an agent process of its own while
// it runs (ACP-9), and a transcript that stays when the process has gone.

import { computed, signal, type ReadonlySignal } from "@preact/signals";
import { Emitter } from "../base/event";
import { t, tIn } from "../base/l10n";
import { hunksOf } from "../base/lines";
import { basename, isEqualOrParent, join, relative } from "../base/paths";
import { currentText, presentText, replaceFileText } from "../editor-core/workspaceEdit";
import { realPaths, transcriptRead, transcriptWriteMeta, errorMessage, isPlatformError } from "../platform/ipc";
import { closeRun, inText, newRun, openConnection, placeOf, type Run } from "./agentProcess";
import { AppendLog } from "./appendLog";
import { changesFiles, operationOf, resolveTargets, type Boundary, type Operation, type Target } from "./operations";
import { framed } from "./laneText";
import { type AgentEdits, asksFor, type ExtensionTool, type ExtensionTools, serveExtensionTools } from "./extensionTools";
import type { OwnServer, ToolAnswer } from "./ownServer";
import { allowedBy, choicesOf, PERMISSION_MODES, stricter, turnLabel, turnScope, type Choices } from "./permissions";
import type { FileStep } from "./changes";
import { endedProblem, ProblemError, problemOf, type Problem } from "./problems";
import { PromptQueue, wordsOf, type QueuedPrompt } from "./promptQueue";
import { askingMode } from "./profiles";
import type { LaunchPlan } from "./catalog";
import {
  AuthRequiredError,
  type AgentCommand,
  type AgentConnection,
  type AgentRequests,
  type AuthMethod,
  type ConfigOption,
  type ContentPart,
  type PermissionOption,
  type SessionEvent,
  type SessionSetup,
  type ToolCall,
  type ToolContent,
  type ToolLocation,
  type ToolServer,
  type Usage,
} from "./protocol/types";
import { ChangeRecorder, type KnownTexts, type ToldDiff, type Version } from "./recorder";
import { Review } from "./review";
import type { SideRecord } from "./sideRecord";
import { AgentTerminals, type RunInTerminal } from "./terminals";
import { Transcript, TranscriptWriter, type AccessEntry, type PermissionEntry, type PermissionMode, type Sender, type TurnEntry } from "./transcript";
import { exists, type Worktree } from "./worktrees";

/** What a session needs from the workbench. */
export interface AgentServices {
  version: string;
  home?: string;
  /** The workspace's folders. */
  roots(): readonly string[];
  /** How to start an agent in a folder. Rejects if the user does not want it started there. */
  launchPlan(agentId: string, cwd: string): Promise<LaunchPlan>;
  /** The version an agent can be updated to, if it is not the newest. */
  updateOf(agentId: string): string | undefined;
  /** The user's tool (MCP) servers for a workspace folder. `place` is where the agent works: the folder, or the same folder in a worktree. `skipped` says which are left out, and why. */
  toolServers(folder: string, place: string): Promise<{ servers: ToolServer[]; skipped: string[] }>;
  /** Whether the user trusts the workspace. Only then may Bypass be chosen, and may agents follow what its folders set up for them (SEC-2). */
  trusted(): boolean;
  /** The permission mode the user picked last in this workspace, which new threads start in (ACP-13). */
  lastMode?: { get(): PermissionMode | undefined; set(mode: PermissionMode): void };
  /** Asks whether an agent may start in a workspace that is not trusted although it may follow what its folders set up for it. */
  allowUntrusted(agentId: string, name: string): Promise<boolean>;
  /** The Git program, for finding what commands change. Undefined if there is none or the user does not want it used. */
  git(): Promise<string | undefined>;
  runInTerminal: RunInTerminal;
  /** Runs an agent's own sign-in where the user can answer it. Resolves with its exit code. */
  signInTerminal(title: string, program: { command: string; args: string[]; env: Record<string, string>; cwd: string }): Promise<number | null>;
  log(agent: string, line: string): void;
  /** Keeps what agents do where there is no thread (SEC-6). */
  sideRecord: SideRecord;
  /** The tools for other lanes, for the agent that a thread starts now (SRS HAR-8). */
  laneServer(thread: AgentSession): Promise<OwnServer>;
  /** The tools that extensions have for agents (SRS EXT-15). */
  extensionTools?: ExtensionTools;
  /** What answers in a thread whose agent is no program of its own: a chat participant of an extension (SRS EXT-15). */
  ownAgent?(thread: AgentSession): OwnAgent | undefined;
  /** What such a one is called. */
  ownAgentName?(agentId: string): string | undefined;
}

/** How an agent uses a tool of this app: what to ask the user, if the agent did not, and then what to do. */
export interface OwnToolUse<T> {
  request(signal: AbortSignal): Promise<{ title: string; targets: Target[]; text: string }> | { title: string; targets: Target[]; text: string };
  use(signal: AbortSignal): Promise<T> | T;
}

/** Opens the conversation with it. */
export type OwnAgent = (requests: AgentRequests, onEvent: (sessionId: string, event: SessionEvent) => void) => Promise<{ connection: AgentConnection; close(): void }>;

/** "waiting": its turn is over, and it goes on when another lane answers (SRS HAR-4). */
export type SessionStatus = "starting" | "idle" | "busy" | "permission" | "waiting" | "error" | "stopped";

/** What is kept of a thread next to its transcript. */
export interface ThreadMeta {
  version: 1;
  agent: string;
  agentName: string;
  title: string;
  folder: string;
  /** The agent's own id of the session, to resume it. */
  sessionId?: string;
  /** The session began outside this app. */
  imported?: boolean;
  created: number;
  updated: number;
  usage?: Usage;
  /** The worktree it works in. Without one, it works in `folder` itself (SRS AP-7). */
  worktree?: Worktree;
  /** The folders of worktrees it had. */
  removed?: string[];
  /** How many files have changes that are not reviewed, so that they can be shown before the thread is. */
  open?: number;
  /** Its permission mode: the one the user left it in, or for a new thread the one picked last (ACP-13). */
  mode?: PermissionMode;
}

/** A request that waits for the user. */
export interface PendingRequest {
  id: number;
  toolCallId?: string;
  operation: Operation;
  /** What would change, for edits. */
  content: ToolContent[];
  /** The words of "allow for this turn"; none if there is no plain Allow. */
  turnLabel?: string;
  canReject: boolean;
  /** The agent's other options, in its words. */
  more: PermissionOption[];
  answer(choice: { type: "once" | "turn" | "reject" } | { type: "option"; id: string }): void;
}

interface Waiting extends PendingRequest {
  choices: Choices;
  settle(decision: Decision): void;
}

interface Decision {
  decision: PermissionEntry["decision"];
  by: PermissionEntry["by"];
  /** The option to answer the agent with. */
  option?: PermissionOption;
  /** The user chose one of the agent's own options. */
  own?: boolean;
}

/** A turn that began or ended. */
export interface TurnEvent {
  /** The id of the message that began it. */
  message: string;
  from?: Sender;
}

export interface TurnEndEvent extends TurnEvent {
  stopReason: TurnEntry["stopReason"];
}

export interface LeaveEvent {
  /** Why, unless the user stopped it. */
  problem?: string;
  inTurn: boolean;
}

const CANCEL_LIMIT = 15_000;
/** How long an agent may take to say whether it took a message into a turn that has ended. */
const STEER_LIMIT = 5_000;

const nameOfPart = (part: ContentPart) => (part.type === "link" ? part.name : part.type === "resource" ? placeOf(part.uri) : t("Picture"));

export class AgentSession {
  readonly transcript = new Transcript();
  readonly title = signal("");
  readonly updated = signal(0);
  readonly mode = signal<PermissionMode>("ask");
  readonly options = signal<readonly ConfigOption[]>([]);
  readonly commands = signal<readonly AgentCommand[]>([]);
  readonly usage = signal<Usage>({});
  readonly problem = signal<Problem | undefined>(undefined);
  readonly pending = signal<readonly PendingRequest[]>([]);
  /** The worktree it works in, if it has one. */
  readonly worktree = signal<Worktree | undefined>(undefined);
  /** Where in the workspace the agent worked last, for an editor that follows it (SRS AP-6). `line` is 1-based. */
  readonly location = signal<{ path: string; line?: number } | undefined>(undefined);
  /** Set if the agent cannot be made to ask, so that it decides what it asks. */
  readonly decidesItself = signal(false);
  /** Accepting, rejecting and undoing what the agent changed (`transcript.changes`). */
  readonly review: Review;
  /** What it is to be told next. */
  readonly queue = new PromptQueue(() => this.goOn());
  /** The agent takes messages into the turn that runs. */
  readonly steers = signal(false);
  private readonly begins = new Emitter<TurnEvent>();
  private readonly ends = new Emitter<TurnEndEvent>();
  private readonly leaves = new Emitter<LeaveEvent>();
  readonly onDidBeginTurn = this.begins.event;
  readonly onDidEndTurn = this.ends.event;
  /** Its agent has ended. If that was in a turn, the end of the turn comes next. */
  readonly onDidLeave = this.leaves.event;
  /** The transcript was read from disk, or is new. */
  readonly loaded = signal(false);
  private readonly waits = signal<readonly string[]>([]);
  /** The lanes whose answers it waits for, by name. */
  readonly waitsFor: ReadonlySignal<readonly string[]> = this.waits;
  private readonly phase = signal<Exclude<SessionStatus, "permission" | "waiting">>("stopped");
  readonly status = computed<SessionStatus>(() => (this.pending.value.length ? "permission" : (this.phase.value === "idle" || this.phase.value === "stopped") && this.waitsFor.value.length ? "waiting" : this.phase.value));

  private readonly turnLimit = signal<PermissionMode | undefined>(undefined);
  /** What the turn that runs may do at most, if another lane asked for it. */
  readonly limit: ReadonlySignal<PermissionMode | undefined> = this.turnLimit;
  /** What it may do now without asking: its mode, or less. */
  readonly rights = computed<PermissionMode>(() => (this.limit.value ? stricter(this.limit.value, this.mode.value) : this.mode.value));

  private run: Run | undefined;
  private starting: Promise<void> | undefined;
  private readonly writer: TranscriptWriter;
  private metaTimer: ReturnType<typeof setTimeout> | undefined;
  private writes: Promise<void> = Promise.resolve();
  private readonly log: AppendLog;
  private readonly terminals: AgentTerminals;
  private readonly recorder: ChangeRecorder;
  private plan: LaunchPlan | undefined;

  // For the turn that runs.
  private turn = 0;
  private cancelTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly turnGrants = new Set<string>();
  /** The message that began it. */
  private began: TurnEvent | undefined;
  /** A prompt is on its way: the agent may have to start first. */
  private sending = false;
  /** The agent has the prompt, so that it can be told more. */
  private prompted = false;
  /** The user stopped it. */
  private cancelled = false;
  /** The agent did something in it but talk. */
  private acted = false;
  /** Files that this app wrote for the agent in this turn: each was allowed. */
  private readonly written = new Set<string>();
  /** What was allowed for a tool call, until it ends: its files and command. */
  private readonly approved = new Map<string, { files: Set<string>; command?: string }>();
  /** Uses of extensions' tools that were allowed when the agent asked, until they happen. */
  private allowedTools: { title: string; input: unknown }[] = [];
  /** Extensions' tools that run. */
  private readonly toolRuns = new Set<AbortController>();
  /** Tool calls that asked and were not allowed. */
  private readonly refused = new Set<string>();
  private nextRequest = 1;
  /** It is on the disk. */
  private kept = false;
  /** Counts the places the agent went to: the last one counts, not the one found last. */
  private places = 0;
  private modeResets = 0;
  /** History the agent tells again is not taken twice. */
  private muted = false;

  constructor(
    readonly id: string,
    private meta: ThreadMeta,
    private readonly services: AgentServices,
    isNew: boolean,
    known: KnownTexts,
  ) {
    this.title.value = meta.title;
    this.updated.value = meta.updated;
    this.usage.value = meta.usage ?? {};
    this.worktree.value = meta.worktree;
    // In a workspace that is not trusted it starts in Ask, whatever it was in (SEC-2).
    if (meta.mode && meta.mode !== "ask" && PERMISSION_MODES.some(({ id }) => id === meta.mode) && services.trusted()) this.mode.value = meta.mode;
    this.kept = !isNew;
    this.loaded.value = isNew;
    this.log = new AppendLog(id, (error) =>
      this.transcript.notice("error", t("What happens in this thread could not be saved: {0}. Twominal Code keeps it and tries again as long as this window is open.", errorMessage(error))),
    );
    this.writer = new TranscriptWriter((lines) => this.write(() => this.log.append(lines)));
    this.transcript.onRecord = (record) => this.writer.add(record);
    this.terminals = new AgentTerminals(services.runInTerminal, (record) => this.transcript.keepTerminal(record));
    this.recorder = new ChangeRecorder(id, this.transcript.changes, known, {
      git: () => services.git(),
      roots: () => this.roots(),
      log: (line) => services.log(this.agentName, line),
      found: (steps) => this.wentToChange(steps),
    });
    this.transcript.changes.files.subscribe(({ length }) => {
      if (this.loaded.peek() && length !== (this.meta.open ?? 0)) this.setMeta({ open: length });
    });
    this.review = new Review(this.transcript.changes, known, () => this.recorder.settled());
  }

  get agentId(): string {
    return this.meta.agent;
  }

  get agentName(): string {
    return this.meta.agentName;
  }

  /** The workspace folder it belongs to. */
  get home(): string {
    return this.meta.folder;
  }

  /** Where its agent works: the workspace folder, or the same folder in its worktree. */
  get folder(): string {
    const { folder, worktree } = this.meta;
    return worktree ? join(worktree.path, relative(worktree.repository, folder) ?? "") : folder;
  }

  /** What its agent may change without leaving its workspace. With a worktree that is all it has: the working copy is outside. */
  private roots(): readonly string[] {
    return this.meta.worktree ? [this.meta.worktree.path] : this.services.roots();
  }

  /** Where a file of the working copy is for this thread. What is not in its worktree stays what it is. */
  async placeOf(path: string): Promise<string> {
    const { worktree } = this.meta;
    const inside = worktree && relative(worktree.repository, path);
    if (inside === undefined) return path;
    const there = join(worktree!.path, inside);
    return (await exists(there)) ? there : path;
  }

  get created(): number {
    return this.meta.created;
  }

  /** It has changes to review, whether its transcript has been read or not. */
  get hasOpenChanges(): boolean {
    return this.loaded.peek() ? this.transcript.changes.files.peek().length > 0 : (this.meta.open ?? 0) > 0;
  }

  /** It began outside this app. */
  get imported(): boolean {
    return this.meta.imported === true;
  }

  /** The agent has a session that this thread can go on with. */
  get hasAgentSession(): boolean {
    return this.meta.sessionId !== undefined;
  }

  terminal(id: string) {
    return this.terminals.get(id);
  }

  /** Reads the transcript, the first time the thread is shown. */
  async load(): Promise<void> {
    if (this.loaded.peek()) return;
    this.transcript.read(await transcriptRead(this.id));
    this.loaded.value = true;
  }

  /** One write after the other, so that lines stay in order. */
  private write(work: () => Promise<void>): void {
    this.writes = this.writes.then(work).catch((error: unknown) => console.error(`Cannot keep the thread: ${errorMessage(error)}`));
  }

  private saveMeta(now = false): void {
    clearTimeout(this.metaTimer);
    this.metaTimer = undefined;
    // A thread in which nothing happened is not worth keeping, unless it has a worktree: somebody has to know of it.
    if (!this.transcript.items.length && !this.meta.worktree && !this.kept) return;
    this.kept = true;
    const save = () => {
      this.metaTimer = undefined;
      this.write(() => transcriptWriteMeta(this.id, this.meta));
    };
    if (now) save();
    else this.metaTimer = setTimeout(save, 500);
  }

  private setMeta(change: Partial<ThreadMeta>): void {
    this.meta = { ...this.meta, ...change };
    this.saveMeta();
  }

  // ---- The process ----

  /** Starts the agent, and its session or the one this thread had. */
  start(): Promise<void> {
    this.starting ??= this.doStart().finally(() => (this.starting = undefined));
    return this.starting;
  }

  private async doStart(): Promise<void> {
    if (this.run) return;
    const run = newRun();
    this.run = run;
    this.phase.value = "starting";
    this.problem.value = undefined;
    try {
      await this.load();
      const { worktree } = this.meta;
      if (worktree && !(await exists(worktree.path))) {
        throw new ProblemError({ kind: "failed", message: t("The worktree “{0}” is not in {1} any more.", worktree.branch, worktree.path), advice: t("Discard it in the menu of this thread to go on in the working copy.") });
      }
      const connection = await this.connect(run);
      if (!connection || this.run !== run) return;
      run.connection = connection;
      this.steers.value = connection.capabilities.steer;
      await this.openSession(run, connection);
      if (this.run !== run) return;
      await this.holdAskMode(run);
      if (this.run !== run) return;
      this.phase.value = "idle";
      this.saveMeta(true);
    } catch (error) {
      // Whoever ended this run has said why, if there is something to say.
      if (this.run !== run) return;
      this.fail(run, error);
    }
  }

  /** Undefined if it was ended meanwhile. */
  private async connect(run: Run): Promise<AgentConnection | undefined> {
    const onEvent = (sessionId: string, event: SessionEvent) => this.onEvent(run, sessionId, event);
    const own = this.services.ownAgent?.(this);
    if (own) {
      const { connection, close } = await own(this.requests(run), onEvent);
      run.tools = { close };
      if (run.stopping) close();
      return connection;
    }
    const plan = await this.services.launchPlan(this.agentId, this.folder);
    this.plan = plan;
    if (this.run !== run) return undefined;
    return openConnection(run, plan, this.folder, this.services, this.agentName, this.requests(run), onEvent, (code, signal) => this.onExit(run, code, signal));
  }

  private fail(run: Run, error: unknown): void {
    const update = this.services.updateOf(this.agentId);
    this.problem.value = problemOf(error, { name: this.agentName, ...(update ? { update } : {}) }, run.connection?.authMethods);
    // To sign in, the agent is needed; otherwise it has nothing more to do.
    if (!(error instanceof AuthRequiredError)) this.endRun(run);
    this.phase.value = "error";
  }

  /** The tool servers for its agent: the user's, and this app's own. */
  private async serversFor(run: Run, can: AgentConnection["capabilities"]): Promise<{ toolServers: ToolServer[]; notices: string[] }> {
    const { servers, skipped } = await this.services.toolServers(this.home, this.folder);
    const usable = servers.filter((server) => server.type === "stdio" || (server.type === "http" ? can.httpServers : can.sseServers));
    const refused = servers.filter((server) => !usable.includes(server));
    const own = await this.services.laneServer(this).catch((error: unknown) => {
      this.services.log(this.agentName, `Cannot give it the tools for lanes: ${errorMessage(error)}`);
      return undefined;
    });
    const tools = await this.extensionServer(run).catch((error: unknown) => {
      this.services.log(this.agentName, `Cannot give it the tools of extensions: ${errorMessage(error)}`);
      return undefined;
    });
    const served = [own, tools].filter((one) => one !== undefined);
    // A sign-in comes here a second time.
    run.tools?.close();
    run.tools = { close: () => served.forEach((one) => one.close()) };
    // Ended meanwhile.
    if (run.stopping) run.tools.close();
    if (refused.length) skipped.push(t("{0} does not take tool servers of this kind, so it was not given {1}.", this.agentName, refused.map((server) => server.name).join(", ")));
    return { toolServers: [...usable, ...served.map(({ server }) => server)], notices: skipped };
  }

  private async openSession(run: Run, connection: AgentConnection): Promise<void> {
    const can = connection.capabilities;
    // A participant has the tools of its extension, and starts no others.
    const { toolServers, notices } = this.services.ownAgent?.(this) ? { toolServers: [], notices: [] } : await this.serversFor(run, can);
    const setup: SessionSetup = {
      cwd: this.folder,
      additionalDirectories: this.roots().filter((root) => root !== this.folder),
      toolServers,
      ...(this.plan?.meta ? { meta: this.plan.meta } : {}),
    };
    // An agent does not keep a session in which nothing was said.
    const begun = this.meta.imported || this.transcript.items.some((item) => item.entry.peek().type === "user");
    const earlier = begun ? this.meta.sessionId : undefined;
    this.transcript.startProcess();
    let opened;
    if (earlier === undefined) {
      opened = await connection.newSession(setup);
    } else {
      // An imported session has no transcript here yet: the agent tells it.
      const known = this.transcript.items.length > 0;
      const how = can.resume && (known || !can.load) ? "resume" : can.load ? "load" : undefined;
      if (!how) {
        throw new ProblemError({
          kind: "cannotResume",
          message: t("{0} cannot go on with an earlier session.", this.agentName),
          advice: t("What was said stays here to read. Start a new thread to go on."),
        });
      }
      run.sessionId = earlier;
      this.muted = known;
      try {
        opened = await connection.openSession(earlier, how, setup);
      } finally {
        this.muted = false;
      }
      if (!known && how === "resume") this.transcript.notice("info", t("The agent remembers this session but cannot show what was said before."));
    }
    run.sessionId = opened.sessionId;
    run.opened = true;
    this.options.value = opened.options;
    this.meta = { ...this.meta, sessionId: opened.sessionId };
    for (const reason of notices) this.transcript.notice("warning", reason);
  }

  /** Ends the agent, and the turn with it. The thread stays. */
  stop(): void {
    const run = this.run;
    if (!run) return;
    const wasBusy = this.phase.peek() === "busy";
    this.queue.pause();
    this.endTurn();
    this.recorder.end(this.acted);
    this.endRun(run);
    this.phase.value = "stopped";
    this.leaves.fire({ inTurn: wasBusy });
    if (wasBusy) this.turnEnded("cancelled");
    this.lookAgain();
  }

  /**
   * The workspace is not trusted any more. What was allowed here ends, and so
   * does the agent: it was started with what the folder sets up for it (SEC-2).
   */
  trustEnded(): void {
    this.changeMode("ask");
    if (!this.run) return;
    this.stop();
    this.transcript.notice("warning", t("This workspace is not trusted any more, so {0} was stopped. With your next message it starts again, in Restricted Mode.", this.agentName));
  }

  async restart(): Promise<void> {
    this.stop();
    await this.starting?.catch(() => undefined);
    await this.start();
  }

  // ---- Where it works ----

  /** Goes to a worktree, or back to the working copy, before anything is said. The agent starts again there. */
  async moveTo(worktree: Worktree | undefined): Promise<void> {
    this.stop();
    await this.starting?.catch(() => undefined);
    this.setWorktree(worktree);
    await this.start();
  }

  private setWorktree(worktree: Worktree | undefined): void {
    // The agent's own session belongs to the folder it was made for.
    const { sessionId: _, worktree: __, ...meta } = this.meta;
    this.meta = { ...meta, ...(worktree ? { worktree } : {}) };
    this.worktree.value = worktree;
    this.saveMeta(true);
  }

  /** Its branch was merged into the working copy, up to this commit. */
  mergedBack(commit: string | undefined): void {
    const { worktree } = this.meta;
    if (!worktree || commit === undefined) return;
    this.setMeta({ worktree: { ...worktree, merged: commit } });
    this.worktree.value = this.meta.worktree;
    this.transcript.notice("info", t("“{0}” was merged into the working copy.", worktree.branch));
  }

  /** Whether the files of a turn are gone with the worktree they were in, so that it cannot be undone. */
  isGone(turn: string): boolean {
    const { removed, worktree } = this.meta;
    const files = this.transcript.changes.turns.peek().get(turn)?.files ?? [];
    return !!removed?.some((folder) => folder !== worktree?.path && files.some((file) => isEqualOrParent(file.path, folder)));
  }

  /** Ends the agent and waits until it has nothing open any more, so that its worktree can go. */
  async rest(): Promise<void> {
    this.stop();
    await this.starting?.catch(() => undefined);
    await this.recorder.settled();
  }

  /** The worktree is gone. The next message goes to an agent in the working copy. */
  async worktreeRemoved(): Promise<void> {
    const { worktree } = this.meta;
    if (!worktree) return;
    // There is nothing left to review.
    await this.review.acceptAll();
    this.meta = { ...this.meta, removed: [...(this.meta.removed ?? []), worktree.path] };
    this.setWorktree(undefined);
    // What was allowed in a copy that could be thrown away is not allowed in the working copy.
    this.changeMode("ask");
    this.problem.value = undefined;
    if (this.phase.peek() === "error") this.phase.value = "stopped";
    if (this.transcript.items.length) this.transcript.notice("info", t("The worktree “{0}” was removed. With your next message, {1} starts anew in the working copy and does not know what was said before.", worktree.branch, this.agentName));
  }

  private endRun(run: Run): void {
    run.stopping = true;
    if (this.run === run) this.run = undefined;
    closeRun(run);
    this.terminals.killAll();
    this.recorder.close();
    this.commands.value = [];
    this.options.value = [];
    this.steers.value = false;
  }

  private onExit(run: Run, code: number | null, signal: number | null): void {
    if (this.run !== run) return;
    const wasBusy = this.phase.peek() === "busy";
    this.queue.pause();
    this.endTurn();
    this.recorder.end(this.acted);
    this.endRun(run);
    const problem = endedProblem(this.agentName, code, signal, run.log);
    this.problem.value = problem;
    this.phase.value = "error";
    this.leaves.fire({ problem: problem.message, inTurn: wasBusy });
    if (wasBusy) this.turnEnded("error");
    this.lookAgain();
    this.writer.flush();
  }

  // ---- Signing in ----

  /** Starts one of the agent's own ways to sign in, then goes on. */
  async signIn(method: AuthMethod): Promise<void> {
    const run = this.run;
    const plan = this.plan;
    if (!plan) return this.start();
    this.phase.value = "starting";
    try {
      if (method.type === "terminal") {
        const code = await this.services.signInTerminal(`${this.agentName}: ${method.name}`, {
          command: plan.command,
          args: [...plan.args, ...method.args],
          env: { ...plan.env, ...method.env },
          cwd: this.folder,
        });
        if (code !== 0) throw new AuthRequiredError();
        await this.restart();
        return;
      }
      if (!run?.connection) return await this.restart();
      await run.connection.authenticate(method.id);
      if (this.run !== run) return;
      if (!run.opened) await this.openSession(run, run.connection);
      await this.holdAskMode(run);
      this.problem.value = undefined;
      this.phase.value = "idle";
      this.saveMeta(true);
    } catch (error) {
      if (run && this.run !== run) return;
      const failed = error instanceof AuthRequiredError ? error : new AuthRequiredError();
      const problem = problemOf(failed, { name: this.agentName }, run?.connection?.authMethods ?? [method]);
      const why = error instanceof AuthRequiredError ? "" : errorMessage(error);
      this.problem.value = { ...problem, message: `${t("{0} could not sign in.", this.agentName)} ${why}`.trim() };
      this.phase.value = "error";
    }
  }

  // ---- Turns ----

  /**
   * Takes what the user, or another lane, wants to say: at once if the agent is
   * free. Otherwise the user's own words go into the turn that runs, if the agent
   * can take them, and everything else waits in the queue. False if it could not
   * be sent; rejects if the agent cannot take what is in it.
   */
  async submit(parts: ContentPart[], { queue = false, from }: { queue?: boolean; from?: Sender } = {}): Promise<"sent" | "queued" | false> {
    if (!parts.length) return false;
    if (this.run?.connection) this.check(this.run.connection, parts);
    const working = this.sending || this.phase.peek() === "busy";
    const held = this.queue.paused.peek();
    // Another lane does not undo that the user stopped this one, and waits for its turn.
    if (from ? working || this.queue.items.peek().length > 0 || this.isForLater({ from }) : working) {
      const steer = !queue && !from;
      // What the user says after a stop is what is wanted now. An answer is a part of what this thread does already.
      const first = from ? from.kind === "answer" || from.kind === "failure" : held || (steer && this.canSteer());
      const item = this.queue.add({ parts, steer, ...(from ? { from } : {}) }, first);
      if (!from) this.queue.unpause();
      if (steer) void this.offer(item);
      else if (!working) this.goOn();
      return "queued";
    }
    if (!from) this.queue.unpause();
    let sent = false;
    try {
      sent = await this.send(parts, from);
    } finally {
      if (!sent) this.queue.pause();
    }
    return sent && "sent";
  }

  /** What another lane asks waits while this one waits itself: its next answer is for what it was asked before. */
  private isForLater = ({ from }: { from?: Sender }): boolean => from !== undefined && from.kind === undefined && this.waits.peek().length > 0;

  /** Says whom it waits for now. What waited for that goes on when it is nobody. */
  setWaitsFor(lanes: readonly string[]): void {
    const before = this.waits.peek().length;
    this.waits.value = lanes;
    if (before && !lanes.length) this.goOn();
  }

  /** When this turn is done, the next one begins by itself. */
  get goesOn(): boolean {
    return !this.queue.paused.peek() && this.queue.next(this.isForLater) !== undefined;
  }

  /** The user lets the queue go on, after a turn that was stopped or went wrong. */
  resumeQueue(): void {
    this.queue.unpause();
    this.drain();
  }

  /** Begins a turn with what is first in the queue, once what is done now is done. */
  private goOn(): void {
    queueMicrotask(() => this.drain());
  }

  private drain(): void {
    if (this.queue.paused.peek() || this.sending || this.phase.peek() === "busy") return;
    const item = this.queue.next(this.isForLater);
    if (!item) return this.missedOffers();
    this.queue.take(item.id);
    const back = () => {
      this.queue.putBack(item);
      this.queue.pause();
    };
    this.send(item.parts, item.from).then(
      (sent) => !sent && back(),
      (error: unknown) => {
        this.transcript.notice("error", errorMessage(error));
        back();
      },
    );
  }

  private canSteer(): boolean {
    return this.prompted && !this.cancelled && this.steers.peek();
  }

  /** Asks the agent to take a message into the turn that runs. If it does not, the message is the next prompt. */
  private async offer(item: QueuedPrompt): Promise<void> {
    const run = this.run;
    if (!this.canSteer() || !run?.connection || !run.sessionId || this.queue.find(item.id)?.state !== "waiting") return;
    this.queue.mark(item.id, "offered");
    const { connection, sessionId } = run;
    const taken = await connection.steer(sessionId, this.readable(connection, item.parts)).catch((error: unknown) => {
      this.services.log(this.agentName, `Cannot say something in the turn: ${errorMessage(error)}`);
      return false;
    });
    const still = this.queue.find(item.id)?.state === "offered";
    if (taken) {
      // Also if the user has removed it meanwhile: the agent did hear it.
      if (still || !this.queue.find(item.id)) this.transcript.add({ type: "user", parts: item.parts, steered: true });
      if (still) this.queue.take(item.id);
    } else if (still) {
      this.queue.mark(item.id, "waiting");
    }
    this.goOn();
  }

  /** The turn is over, and the agent has not said whether it took what is first. It gets a moment; then it is told again. */
  private missedOffers(): void {
    const first = this.queue.items.peek()[0];
    if (first?.state !== "offered") return;
    setTimeout(() => {
      if (this.phase.peek() === "busy" || this.queue.find(first.id)?.state !== "offered") return;
      this.queue.mark(first.id, "waiting");
      this.drain();
    }, STEER_LIMIT);
  }

  private check(connection: AgentConnection, parts: readonly ContentPart[]): void {
    if (!connection.capabilities.images && parts.some((part) => part.type === "image")) throw new Error(t("{0} does not take pictures.", this.agentName));
  }

  /** An agent that takes no texts that go along gets them in the message. */
  private readable(connection: AgentConnection, parts: ContentPart[]): ContentPart[] {
    return connection.capabilities.embeddedContext ? parts : parts.map((part) => (part.type === "resource" ? inText(part) : part));
  }

  /** Sends a prompt, starting the agent first if it does not run. False if it works already or does not start. */
  prompt(content: ContentPart[]): Promise<boolean> {
    return this.send(content);
  }

  private async send(content: ContentPart[], from?: Sender): Promise<boolean> {
    if (!content.length || this.sending || this.phase.peek() === "busy") return false;
    this.sending = true;
    let run: Run | undefined;
    try {
      await this.start();
      run = this.run;
      if (!run?.connection || !run.sessionId || !run.opened || this.phase.peek() !== "idle") return false;
      this.check(run.connection, content);
      const message = this.transcript.add({ type: "user", parts: content, ...(from ? { from } : {}) });
      this.began = { message, ...(from ? { from } : {}) };
      this.turnLimit.value = from?.mode;
      this.phase.value = "busy";
    } finally {
      this.sending = false;
    }
    this.acted = this.prompted = this.cancelled = false;
    if (!this.title.peek()) this.setTitle((wordsOf(content).trim() || content.map(nameOfPart).join(", ")).split("\n", 1)[0].slice(0, 80));
    this.touch();
    this.problem.value = undefined;
    const turn = ++this.turn;
    this.modeResets = 0;
    this.begins.fire(this.began);
    // How the files are now, before the agent can touch them.
    await this.recorder.begin(this.began.message);
    if (this.run !== run) return true;
    if (turn !== this.turn) {
      // Stopped already: the agent never hears of it.
      this.onTurn(run, { type: "turn", state: "idle", stopReason: "cancelled" });
      return true;
    }
    run.connection!.prompt(run.sessionId!, this.readable(run.connection!, from ? framed(from, content) : content));
    this.prompted = true;
    // What was said while it started.
    for (const item of this.queue.items.peek()) if (item.steer) void this.offer(item);
    return true;
  }

  setTitle(title: string): void {
    if (!title || title === this.title.peek()) return;
    this.title.value = title;
    this.setMeta({ title });
  }

  private touch(): void {
    this.updated.value = Date.now();
    this.setMeta({ updated: this.updated.peek() });
  }

  /** Someone changed these files. While the agent works it may be the agent: they are looked at when the turn ends. */
  filesChanged(paths: readonly string[]): void {
    if (this.phase.peek() === "busy") return;
    for (const path of paths) if (this.transcript.changes.file(path)) void this.review.look(path);
  }

  /** What changed in the open files during the turn. */
  private lookAgain(): void {
    this.filesChanged(this.transcript.changes.files.peek().map((file) => file.path));
  }

  /** Called when the session is ready for the next turn, or has ended. */
  private turnEnded(stopReason: TurnEntry["stopReason"]): void {
    const { began } = this;
    this.prompted = false;
    this.turnLimit.value = undefined;
    this.transcript.add({ type: "turn", stopReason, ...(began ? { began: began.message } : {}) });
    if (began) this.ends.fire({ ...began, stopReason });
    this.goOn();
  }

  /** Stops the turn. The agent may take a moment to say that it did. */
  cancel(): void {
    const run = this.run;
    if (this.phase.peek() === "starting") return this.stop();
    if (!run?.connection || !run.sessionId || this.phase.peek() !== "busy") return;
    this.cancelled = true;
    this.queue.pause();
    run.connection.cancel(run.sessionId);
    this.endTurn();
    clearTimeout(this.cancelTimer);
    this.cancelTimer = setTimeout(() => {
      if (this.run !== run || this.phase.peek() !== "busy") return;
      this.transcript.notice("warning", t("{0} did not stop, so it was ended. It starts again with your next message.", this.agentName));
      const goOn = !this.queue.paused.peek();
      this.stop();
      // The user has said more since.
      if (goOn) this.resumeQueue();
    }, CANCEL_LIMIT);
  }

  /** What was asked and allowed was for this turn only. */
  private endTurn(): void {
    this.turn++;
    for (const request of this.pending.peek()) (request as Waiting).settle({ decision: "cancelled", by: "user" });
    for (const call of this.transcript.openCalls()) this.transcript.tool({ id: call.id, status: "cancelled" });
    this.turnGrants.clear();
    this.approved.clear();
    this.allowedTools = [];
    for (const running of this.toolRuns) running.abort();
    this.refused.clear();
    this.written.clear();
  }

  private onEvent(run: Run, sessionId: string, event: SessionEvent): void {
    // The first updates of a new session may come before its id is known.
    if (this.run !== run || (run.sessionId !== undefined && run.sessionId !== sessionId)) return;
    if (this.muted && (event.type === "message" || event.type === "tool" || event.type === "output" || event.type === "plan")) return;
    switch (event.type) {
      case "message":
        // What the user said in this turn is already there.
        if (event.role === "user" && this.phase.peek() === "busy") return;
        this.transcript.message(event);
        return;
      case "tool":
        this.transcript.tool(event.patch);
        this.acted = true;
        if (event.patch.locations) void this.wentTo(event.patch.locations);
        if (event.patch.status === "completed" || event.patch.status === "failed") {
          this.terminals.toldAll(event.patch.id);
          void this.ended(event.patch.id);
        } else {
          this.sighted(event.patch.id);
        }
        return;
      case "output":
        this.terminals.told(event.terminalId, event);
        return;
      case "plan":
        this.transcript.setPlan(event.entries);
        return;
      case "commands":
        this.commands.value = event.commands;
        return;
      case "options":
        this.options.value = event.options;
        if (this.phase.peek() !== "starting") void this.holdAskMode(run);
        return;
      case "title":
        this.setTitle(event.title);
        return;
      case "usage":
        this.usage.value = { ...this.usage.peek(), ...event.usage };
        this.setMeta({ usage: this.usage.peek() });
        return;
      case "turn":
        this.onTurn(run, event);
    }
  }

  private onTurn(run: Run, event: Extract<SessionEvent, { type: "turn" }>): void {
    if (event.state === "running") {
      this.phase.value = "busy";
      return;
    }
    clearTimeout(this.cancelTimer);
    this.endTurn();
    this.recorder.end(this.acted);
    if (event.state === "idle") {
      // Not if the user stopped it: then the queue is paused already, and may have been let go on.
      if (event.stopReason === "cancelled" && !this.cancelled) this.queue.pause();
      this.phase.value = "idle";
      this.turnEnded(event.stopReason);
    } else {
      // The session itself goes on, unless it needs a sign-in.
      this.queue.pause();
      const signIn = event.error instanceof AuthRequiredError;
      this.problem.value = problemOf(event.error, { name: this.agentName }, run.connection?.authMethods);
      this.phase.value = signIn ? "error" : "idle";
      this.turnEnded("error");
    }
    this.lookAgain();
    this.touch();
    this.writer.flush();
  }

  // ---- What it works on ----

  /** What a tool call says of its place. An edit says more exactly where it was once it is done. */
  private async wentTo(locations: readonly ToolLocation[]): Promise<void> {
    const last = locations.at(-1);
    if (!last) return;
    const at = ++this.places;
    const [target] = await resolveTargets([last.path], this.boundary());
    if (target && !target.outside && at === this.places) this.location.value = { path: target.file, ...(last.line === undefined ? {} : { line: Math.max(1, last.line) }) };
  }

  private wentToChange(steps: readonly FileStep[]): void {
    const step = steps.findLast((one) => one.after !== null);
    if (!step) return;
    const [first] = hunksOf(step.before, step.after);
    this.location.value = { path: step.path, ...(first ? { line: first.modifiedStart + 1 } : {}) };
  }

  // ---- The agent's settings ----

  async setOption(option: ConfigOption, value: string | boolean): Promise<void> {
    const run = this.run;
    if (!run?.connection || !run.sessionId) return;
    await run.connection.setOption(run.sessionId, option, value);
  }

  /** The options to offer: of the agent's modes, only those that ask. */
  readonly choices = computed<readonly ConfigOption[]>(() =>
    this.options.value.flatMap((option): ConfigOption[] => {
      if (option.category !== "mode" || option.type !== "select" || !this.plan?.askModes.length) return [option];
      const values = option.values.filter((value) => this.plan!.askModes.includes(value.value));
      return values.length > 1 ? [{ ...option, values }] : [];
    }),
  );

  /** The agent's own setting that has the last word on what it asks, if there is one. */
  get askSetting(): string | undefined {
    return this.plan?.setting;
  }

  /**
   * Keeps the agent in a mode of its own in which it asks. What then happens
   * with a request is for this session's mode to say (see `profiles.ts`).
   */
  private async holdAskMode(run: Run): Promise<void> {
    const { change, decidesItself } = askingMode(this.plan, this.options.peek());
    if (!change) {
      this.decidesItself.value = decidesItself;
      return;
    }
    const { option, target } = change;
    const from = option.values.find((value) => value.value === option.value)?.name ?? option.value;
    if (++this.modeResets > 5 || !run.connection || !run.sessionId) {
      this.decidesItself.value = true;
      return;
    }
    try {
      await run.connection.setOption(run.sessionId, option, target);
      this.decidesItself.value = decidesItself;
      if (this.phase.peek() === "busy") {
        const name = option.values.find((value) => value.value === target)?.name ?? target;
        this.transcript.notice("info", t("{0} changed to its mode “{1}”. Twominal Code set it back to “{2}”, so that it keeps asking.", this.agentName, from, name));
      }
    } catch (error) {
      this.services.log(this.agentName, `Cannot set the mode "${target}": ${errorMessage(error)}`);
      this.decidesItself.value = true;
    }
  }

  // ---- Permissions ----

  /** The user picks a mode. The thread keeps it, also after a restart, and new threads of the workspace start in it (ACP-13). */
  setMode(mode: PermissionMode): void {
    this.changeMode(mode);
    if (this.mode.peek() === mode) this.services.lastMode?.set(mode);
  }

  private changeMode(mode: PermissionMode): void {
    if (mode === this.mode.peek() || (mode === "bypass" && !this.services.trusted())) return;
    this.mode.value = mode;
    this.setMeta({ mode });
    const label = PERMISSION_MODES.find((m) => m.id === mode)?.label ?? mode;
    if (this.transcript.items.length) this.transcript.notice("info", t("Permission mode: {0}", label));
    // What waits may be allowed now.
    for (const request of this.pending.peek()) {
      const { choices, operation, settle } = request as Waiting;
      const by = choices.allow && allowedBy(operation, this.rights.peek(), this.turnGrants);
      if (by) settle({ decision: "allowed", by, option: choices.allow! });
    }
  }

  private boundary(cwd = this.folder): Boundary {
    const { home } = this.services;
    return { roots: this.roots(), cwd, ...(home ? { home } : {}), realPaths };
  }

  /** Decides about an operation, asking the user if need be, and records it. */
  private async decide(operation: Operation, content: ToolContent[], choices: Choices, toolCallId: string | undefined, signal: AbortSignal): Promise<Decision> {
    const by = choices.allow && allowedBy(operation, this.rights.peek(), this.turnGrants);
    const result: Decision = by ? { decision: "allowed", by, option: choices.allow! } : await this.ask(operation, content, choices, toolCallId, signal);
    const outside = operation.targets.filter((target) => target.outside).map((target) => target.real);
    this.transcript.add({
      type: "permission",
      title: operation.title,
      kind: operation.kind,
      paths: operation.targets.map((target) => target.real),
      outside,
      decision: result.decision,
      by: result.by,
      mode: this.rights.peek(),
      ...(toolCallId === undefined ? {} : { toolCallId }),
      ...(operation.command === undefined ? {} : { command: operation.command }),
      ...(result.own && result.option ? { option: result.option.name } : {}),
    });
    return result;
  }

  private ask(operation: Operation, content: ToolContent[], choices: Choices, toolCallId: string | undefined, signal: AbortSignal): Promise<Decision> {
    return new Promise((resolve) => {
      const id = this.nextRequest++;
      const settle = (decision: Decision) => {
        if (!this.pending.peek().some((request) => request.id === id)) return;
        this.pending.value = this.pending.peek().filter((request) => request.id !== id);
        resolve(decision);
      };
      const request: Waiting = {
        id,
        operation,
        content,
        choices,
        more: choices.more,
        canReject: choices.reject !== undefined || choices.allow !== undefined,
        settle,
        ...(toolCallId === undefined ? {} : { toolCallId }),
        ...(choices.allow ? { turnLabel: turnLabel(operation) } : {}),
        answer: (choice) => {
          if (choice.type === "option") {
            const option = choices.more.find((o) => o.id === choice.id);
            if (option) settle({ decision: option.kind.startsWith("reject") ? "rejected" : "allowed", by: "user", option, own: true });
          } else if (choice.type === "reject") {
            settle({ decision: "rejected", by: "user", ...(choices.reject ? { option: choices.reject } : {}) });
          } else if (choices.allow) {
            if (choice.type === "turn") this.allowForTurn(operation, id);
            settle({ decision: "allowed", by: "user", option: choices.allow });
          }
        },
      };
      if (signal.aborted) return resolve({ decision: "cancelled", by: "user" });
      signal.addEventListener("abort", () => settle({ decision: "cancelled", by: "user" }), { once: true });
      this.pending.value = [...this.pending.peek(), request];
    });
  }

  /** Also answers the requests that wait beside it, if they are covered. */
  private allowForTurn(operation: Operation, except: number): void {
    this.turnGrants.add(turnScope(operation).key);
    for (const request of this.pending.peek()) {
      const other = request as Waiting;
      if (other.id === except || !other.choices.allow) continue;
      const by = allowedBy(other.operation, this.rights.peek(), this.turnGrants);
      if (by) other.settle({ decision: "allowed", by, option: other.choices.allow });
    }
  }

  private approve(toolCallId: string, operation: Operation): void {
    const before = this.approved.get(toolCallId);
    const files = new Set([...(before?.files ?? []), ...operation.targets.map((target) => target.real)]);
    const command = operation.command ?? before?.command;
    this.approved.set(toolCallId, { files, ...(command === undefined ? {} : { command }) });
  }

  private wasApproved(target: Target): boolean {
    return [...this.approved.values()].some((approval) => approval.files.has(target.real));
  }

  /** The first that is heard of a tool call, if it does not ask: its files may still be as they were. */
  private sighted(toolCallId: string): void {
    const call = this.transcript.toolCall(toolCallId);
    if (call && changesFiles(call)) void this.recorder.before(toolCallId, this.filesOf(operationOf(call, this.boundary())), false).catch(() => undefined);
  }

  private async filesOf(operation: Promise<Operation>): Promise<string[]> {
    return [...new Set((await operation).targets.map((target) => target.file))];
  }

  /** A tool call has ended: what it changed is recorded, and what it did without asking is shown. */
  private async ended(toolCallId: string): Promise<void> {
    const call = this.transcript.toolCall(toolCallId);
    const approval = this.approved.get(toolCallId);
    this.approved.delete(toolCallId);
    if (!call || ["think", "fetch", "switch_mode"].includes(call.kind)) return;
    // It asked, was told not to, and did not.
    if (this.refused.delete(toolCallId) && call.status !== "completed") return;
    const changed = call.status === "completed" && changesFiles(call);
    // As they are now: the turn may end meanwhile.
    const [mode, grants, written] = [this.rights.peek(), new Set(this.turnGrants), new Set(this.written)];
    const working = operationOf(call, this.boundary());
    if (changed) this.recorder.ended(toolCallId, this.told(call, working));
    else if (call.kind !== "read" && call.kind !== "search") this.recorder.compare();
    const operation = await working;
    const unseen = operation.targets.filter((target) => !approval?.files.has(target.real) && !written.has(target.real));
    // What the mode allows was not for the agent to ask.
    if (allowedBy(operation, mode, grants)) return;
    const strayed = unseen.filter((target) => target.outside).map((target) => target.real);
    if (strayed.length) this.transcript.strayed(toolCallId, [...new Set(strayed)]);
    else if (changed && !approval && (unseen.length || !operation.targets.length)) this.transcript.unasked(toolCallId);
  }

  private async told(call: ToolCall, working: Promise<Operation>): Promise<{ files: string[]; diffs: ToldDiff[] }> {
    const files = new Map((await working).targets.map((target) => [target.path, target.file]));
    const diffs = call.content.flatMap((item) => (item.type === "diff" ? [{ ...item, path: files.get(item.path) ?? item.path }] : []));
    return { files: [...new Set(files.values())], diffs };
  }

  // ---- What the agent asks of this app ----

  private requests(run: Run): AgentRequests {
    const guard = () => {
      if (this.run !== run) throw new Error("The session has ended.");
    };
    return {
      permission: async ({ tool, options }, signal) => {
        guard();
        const turn = this.turn;
        // The request may be the first that is heard of the tool call.
        this.transcript.tool(tool);
        const call: ToolCall = this.transcript.toolCall(tool.id)!;
        this.acted = true;
        const working = operationOf(call, this.boundary());
        // The last moment at which the files are sure to be as they were.
        await (changesFiles(call) ? this.recorder.before(tool.id, this.filesOf(working), true) : this.recorder.ready());
        const operation = await working;
        if (turn !== this.turn || signal.aborted) return undefined;
        const { decision, option } = await this.decide(operation, call.content, choicesOf(options, call.kind), tool.id, signal);
        if (decision === "allowed") {
          this.approve(tool.id, operation);
          this.allowedTools.push({ title: call.title, input: call.rawInput });
        }
        else this.refused.add(tool.id);
        return option?.id;
      },

      readTextFile: async ({ path, line, limit }) => {
        guard();
        const [target] = await resolveTargets([path], this.boundary());
        if (!target) throw new Error("The path is empty.");
        if (target.outside && !this.wasApproved(target)) {
          const operation: Operation = { kind: "read", title: tIn("request", "Read {0}", basename(target.file)), targets: [target] };
          await this.demand(operation, [], new AbortController().signal);
        }
        void this.wentTo([{ path, ...(line === undefined ? {} : { line }) }]);
        return this.access("read", target.file, async () => {
          const text = await currentText(target.file);
          if (line === undefined && limit === undefined) return text;
          const start = Math.max(1, line ?? 1) - 1;
          return text.split("\n").slice(start, limit === undefined ? undefined : start + limit).join("\n");
        });
      },

      writeTextFile: async ({ path, text }, signal) => {
        guard();
        const [target] = await resolveTargets([path], this.boundary());
        if (!target) throw new Error("The path is empty.");
        if (!this.wasApproved(target)) {
          const before = await presentText(target.file).catch(() => null);
          const operation: Operation = { kind: "edit", title: before === null ? t("Create {0}", basename(target.file)) : t("Edit {0}", basename(target.file)), targets: [target] };
          await this.demand(operation, [{ type: "diff", path: target.file, oldText: before, newText: text }], signal);
        }
        this.written.add(target.real);
        this.acted = true;
        await this.recorder.settled();
        const before = await presentText(target.file).then(
          (known): Version => (known === null ? null : { text: known, crlf: false }),
          (): Version => ({ mark: "?" }),
        );
        await this.access("write", target.file, () => replaceFileText(target.file, text));
        this.recorder.wrote(target.file, before, text.replace(/\r\n?/g, "\n"));
      },

      createTerminal: async (request, signal) => {
        guard();
        const line = [request.command, ...request.args].join(" ");
        // Variables change what a command does, so they are part of it.
        const variables = Object.entries(request.env).map(([name, value]) => `${name}=${value}`);
        const command = [...variables, line].join(" ");
        const cwd = request.cwd ?? this.folder;
        const operation = await operationOf({ id: "", title: line, kind: "execute", status: "pending", content: [], locations: [], rawInput: { command, cwd } }, this.boundary(cwd));
        if (!this.commandApproved(line, operation)) await this.demand(operation, [], signal);
        this.acted = true;
        await this.recorder.ready();
        return this.access("terminal", command, () => this.terminals.create(request, cwd));
      },

      terminalOutput: (id) => this.terminals.output(id),
      waitForTerminal: (id) => this.terminals.wait(id),
      killTerminal: (id) => this.terminals.kill(id),
      releaseTerminal: (id) => this.terminals.release(id),
    };
  }

  /** The user allowed a tool call with this very command. */
  private commandApproved(line: string, operation: Operation): boolean {
    const plain = (text: string) => text.replace(/["'\\]/g, "").replace(/\s+/g, " ").trim();
    return [...this.approved.values()].some(
      // The approved line may be wrapped in a shell, as in `zsh -c "npm test"`.
      (approval) =>
        approval.command !== undefined &&
        plain(approval.command) !== "" &&
        (plain(line) === plain(approval.command) || /^\S*sh(\.exe)? -\w*c /.test(plain(line)) && plain(line).endsWith(` ${plain(approval.command)}`)) &&
        operation.targets.every((target) => !target.outside || approval.files.has(target.real)),
    );
  }

  /** The tools of extensions. An agent that starts when there are none does without. */
  private async extensionServer(run: Run): Promise<OwnServer | undefined> {
    const { extensionTools, version } = this.services;
    if (!extensionTools?.tools.peek().length) return undefined;
    return serveExtensionTools(extensionTools, version, (tool, input, signal) => {
      if (this.run !== run) throw new Error("The session has ended.");
      return this.useExtensionTool(extensionTools, tool, input, signal);
    });
  }

  private useExtensionTool(tools: ExtensionTools, { name, title, from }: ExtensionTool, input: object, signal: AbortSignal): Promise<ToolAnswer> {
    return this.useTool(name, input, signal, {
      request: async (stopped) => {
        const { confirm, message } = await tools.preview(name, input, stopped);
        const words = confirm ? [confirm.title, confirm.message] : [message];
        const { targets } = await operationOf({ id: "", title, kind: "other", status: "pending", content: [], locations: [], rawInput: input }, this.boundary());
        return { title: `${title} (${from})`, targets, text: words.filter(Boolean).join("\n\n") };
      },
      use: async (stopped) => {
        this.acted = true;
        // It may change files.
        await this.recorder.ready();
        return tools.use(name, input, stopped, this.editFiles);
      },
    });
  }

  /** Has an extension change files for this agent, in a tool or as the participant that it is. */
  readonly editFiles: AgentEdits = async (paths, change) => {
    this.acted = true;
    const changed = await this.recorder.watch(paths);
    try {
      return await change();
    } finally {
      for (const target of await changed()) this.transcript.add({ type: "access", access: "write", target });
    }
  };

  /**
   * Has the agent use a tool that this app has for it. Most agents ask before
   * they do; for one that did not ask about this very use, this does, with
   * what `request` says (SEC-1).
   */
  async useTool<T>(name: string, input: object, signal: AbortSignal, { request, use }: OwnToolUse<T>): Promise<T> {
    const running = new AbortController();
    const stop = () => running.abort();
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    this.toolRuns.add(running);
    try {
      const asked = this.allowedTools.findIndex((one) => asksFor(one, name, input));
      if (asked >= 0) {
        this.allowedTools.splice(asked, 1);
      } else {
        const { title, targets, text } = await request(running.signal);
        await this.demand({ kind: "other", title, targets, input }, text ? [{ type: "content", part: { type: "text", text } }] : [], running.signal);
      }
      return await this.runTool(name, input, () => use(running.signal));
    } finally {
      this.toolRuns.delete(running);
      signal.removeEventListener("abort", stop);
    }
  }

  /** Runs a tool that this app has for agents, and records it (SEC-6). Whether the agent may use it is settled before. */
  runTool<T>(name: string, input: object, work: () => Promise<T> | T): Promise<T> {
    return this.access("tool", name, work, input);
  }

  /** Asks on the agent's behalf, when it did something without asking first. */
  private async demand(operation: Operation, content: ToolContent[], signal: AbortSignal): Promise<void> {
    const allow: PermissionOption = { id: "allow", name: t("Allow"), kind: "allow_once" };
    const reject: PermissionOption = { id: "reject", name: t("Reject"), kind: "reject_once" };
    const { decision } = await this.decide(operation, content, { allow, reject, more: [] }, undefined, signal);
    if (decision !== "allowed") throw new Error(decision === "rejected" ? "The user rejected this." : "The turn was cancelled.");
  }

  private async access<T>(access: AccessEntry["access"], target: string, work: () => Promise<T> | T, input?: object): Promise<T> {
    const entry = { type: "access", access, target, ...(input && Object.keys(input).length ? { input } : {}) } as const;
    try {
      const result = await work();
      this.transcript.add(entry);
      return result;
    } catch (error) {
      // Agents look whether a file is there by reading it. That it is not is an answer, not a problem.
      const absent = access === "read" && isPlatformError(error, "ENOENT");
      this.transcript.add({ ...entry, ...(absent ? { absent } : { error: errorMessage(error) }) });
      throw error;
    }
  }

  /** A path for showing: relative to its workspace folder if it is in one. */
  shortPath(path: string): string {
    const roots = this.roots();
    const root = roots.find((folder) => isEqualOrParent(path, folder));
    if (root && path.length > root.length) {
      const rest = path.slice(root.length).replace(/^[\\/]+/, "");
      return roots.length > 1 ? `${basename(root)}/${rest}` : rest;
    }
    const { home } = this.services;
    return home && isEqualOrParent(path, home) ? `~${path.slice(home.length)}` : path;
  }

  /** Writes what is not written yet, and waits for it: the window closes. */
  async flush(): Promise<void> {
    const write = () => {
      this.writer.flush();
      if (this.metaTimer !== undefined) this.saveMeta(true);
    };
    write();
    // What the last tool calls changed may still be found out.
    await this.recorder.settled();
    write();
    // Also what could not be written before.
    this.write(() => this.log.append());
    await this.writes;
  }

  /** Ends the agent and forgets what is not written yet: the thread is deleted. */
  async discard(): Promise<void> {
    this.stop();
    await this.recorder.settled();
    this.writer.clear();
    this.log.clear();
    clearTimeout(this.metaTimer);
    await this.writes;
  }
}
