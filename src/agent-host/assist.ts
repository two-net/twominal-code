// Inline assist (SRS AP-8): a short conversation with an agent about one part
// of a file. The agent may read in the workspace. Everything else is refused,
// and an edit it tries is taken as its proposal: only the user changes the
// file, by accepting. This is not a thread: it is in no list, and nothing that
// was said is kept. What the agent does is recorded (`sideRecord.ts`).

import { signal } from "@preact/signals";
import { t } from "../base/l10n";
import { basename } from "../base/paths";
import { errorMessage, realPaths } from "../platform/ipc";
import { closeRun, inText, newRun, openConnection, type Run } from "./agentProcess";
import { answerIn, promptFor, withDiff, withPart, type Part } from "./assistText";
import type { LaunchPlan } from "./catalog";
import { changesFiles, operationOf, resolveTargets, type Boundary, type Operation } from "./operations";
import { choicesOf } from "./permissions";
import { endedProblem, ProblemError, problemOf, type Problem } from "./problems";
import { askingMode } from "./profiles";
import type { AgentRequests, ConfigOption, SessionEvent, StopReason } from "./protocol/types";
import { onlyReads } from "./readOnly";
import type { AgentServices } from "./session";
import { SideActions } from "./sideRecord";
import { Transcript } from "./transcript";

/** What an agent answered. */
export interface Reply {
  /** The whole file as the agent wants it. Undefined if it proposed nothing. */
  text?: string;
  /** What it said beside that. */
  said: string;
}

/** How long an agent may take to stop before it is ended. */
const CANCEL_LIMIT = 5000;
const REFUSAL = "Nothing is changed or run from here. Answer with the new text in a code block, as asked.";

export class AssistSession {
  readonly status = signal<"starting" | "idle" | "busy" | "error" | "stopped">("stopped");
  readonly problem = signal<Problem | undefined>(undefined);
  /** What the agent is doing, in its words or in ours. */
  readonly activity = signal("");
  /** It cannot be made to ask, so it might change something all the same. */
  readonly decidesItself = signal(false);
  /** Files it changed itself, without asking. */
  readonly changed = signal<readonly string[]>([]);

  private run: Run | undefined;
  private starting: Promise<void> | undefined;
  private plan: LaunchPlan | undefined;
  private options: readonly ConfigOption[] = [];
  private modeResets = 0;
  private transcript = new Transcript();
  /** For the record: what this process of the agent does. */
  private actions: SideActions | undefined;

  private turn = 0;
  private finish: ((reason: StopReason | "failed") => void) | undefined;
  /** The turn before this one, until it has ended. */
  private last: Promise<unknown> = Promise.resolve();
  private cancelTimer: ReturnType<typeof setTimeout> | undefined;
  /** What was asked for so far, for an agent that has to start again. */
  private requests: string[] = [];
  /** The part that this agent process was sent. */
  private known: Part | undefined;
  private part: Part | undefined;
  /** The file with the edits that the agent tried to make. */
  private draft: string | undefined;
  private readonly tried = new Set<string>();
  /** Files it tried to write through this app. */
  private readonly unwritten = new Set<string>();

  constructor(
    readonly agentName: string,
    readonly agentId: string,
    private readonly folder: string,
    private readonly services: AgentServices,
    private readonly onClose: () => void,
  ) {}

  /** Starts the agent, so that it is ready when the user has written what they want. */
  start(): Promise<void> {
    this.starting ??= this.doStart().finally(() => (this.starting = undefined));
    return this.starting;
  }

  private async doStart(): Promise<void> {
    if (this.run) return;
    const run = newRun();
    this.run = run;
    this.status.value = "starting";
    this.problem.value = undefined;
    this.known = undefined;
    this.modeResets = 0;
    this.transcript = new Transcript();
    this.actions = new SideActions(this.services.sideRecord, this.agentName, "inline assist", () => this.boundary(), this.isPart);
    try {
      this.plan = await this.services.launchPlan(this.agentId, this.folder);
      if (this.run !== run) return;
      const connection = await openConnection(run, this.plan, this.folder, this.services, this.agentName, this.answers(run), (id, event) => this.onEvent(run, id, event), (code, signal) => this.onExit(run, code, signal));
      if (this.run !== run) return;
      run.connection = connection;
      // Without the user's tool servers: they would take time to start, and are refused anyway.
      const opened = await connection.newSession({ cwd: this.folder, additionalDirectories: this.services.roots().filter((root) => root !== this.folder), toolServers: [], ...(this.plan.meta ? { meta: this.plan.meta } : {}) });
      if (this.run !== run) return;
      run.sessionId = opened.sessionId;
      run.opened = true;
      this.options = opened.options;
      await this.holdAskMode(run);
      if (this.run === run) this.status.value = "idle";
    } catch (error) {
      if (this.run !== run) return;
      this.fail(run, error);
    }
  }

  private fail(run: Run, error: unknown): void {
    const update = this.services.updateOf(this.agentId);
    this.problem.value = problemOf(error, { name: this.agentName, ...(update ? { update } : {}) }, run.connection?.authMethods);
    this.end(run);
    this.status.value = "error";
  }

  private end(run: Run): void {
    run.stopping = true;
    this.run = undefined;
    clearTimeout(this.cancelTimer);
    closeRun(run);
    this.recordOpen();
    this.finish?.("failed");
  }

  private onExit(run: Run, code: number | null, exitSignal: number | null): void {
    if (this.run !== run) return;
    this.problem.value = endedProblem(this.agentName, code, exitSignal, run.log);
    this.end(run);
    this.status.value = "error";
  }

  private async holdAskMode(run: Run): Promise<void> {
    const { change, decidesItself } = askingMode(this.plan, this.options);
    this.decidesItself.value = decidesItself;
    if (!change || !run.connection || !run.sessionId) return;
    try {
      if (++this.modeResets > 5) throw new Error("it keeps changing back");
      await run.connection.setOption(run.sessionId, change.option, change.target);
    } catch (error) {
      this.services.log(this.agentName, `Cannot set the mode "${change.target}": ${errorMessage(error)}`);
      this.decidesItself.value = true;
    }
  }

  // ---- A request and its answer ----

  /** Asks for a change. Undefined if it was stopped, or failed: `problem` then says why. */
  async ask(part: Part, request: string): Promise<Reply | undefined> {
    const turn = ++this.turn;
    await this.last;
    if (turn !== this.turn) return undefined;
    await this.start();
    const run = this.run;
    if (turn !== this.turn || !run?.connection || !run.sessionId || this.status.peek() !== "idle") return undefined;
    this.problem.value = undefined;
    this.requests.push(request);
    this.part = part;
    this.draft = undefined;
    this.tried.clear();
    this.unwritten.clear();
    const { known } = this;
    const content = promptFor(part, this.requests, known?.text === part.text && known.start === part.start && known.end === part.end);
    this.status.value = "busy";
    this.activity.value = t("Thinking");
    // So that the answer is not taken for more of the last one.
    this.transcript.add({ type: "user", parts: [{ type: "text", text: request }] });
    const from = this.transcript.items.length;
    const { embeddedContext } = run.connection.capabilities;
    const ended = new Promise<StopReason | "failed">((resolve) => (this.finish = resolve));
    this.last = ended;
    run.connection.prompt(run.sessionId, embeddedContext ? content : content.map((piece) => (piece.type === "resource" ? inText(piece) : piece)));
    const reason = await ended;
    this.finish = undefined;
    this.recordOpen();
    clearTimeout(this.cancelTimer);
    this.activity.value = "";
    if (this.run === run) this.status.value = "idle";
    if (reason !== "failed") this.known = part;
    if (turn !== this.turn || reason === "failed") {
      // It does not count as asked.
      this.requests = this.requests.filter((other) => other !== request);
      return undefined;
    }
    return this.reply(part, from, reason);
  }

  private reply(part: Part, from: number, reason: StopReason): Reply {
    const messages = this.transcript.items.slice(from).flatMap(({ entry }) => {
      const one = entry.peek();
      return one.type === "agent" ? [one.parts.map((piece) => (piece.type === "text" ? piece.text : "")).join("")] : [];
    });
    const last = messages.at(-1)?.trim() ?? "";
    const block = messages.map(answerIn).findLast((one) => one !== undefined);
    if (block?.closed) return { text: withPart(part, block.lines), said: block.beside };
    if (this.draft !== undefined) return { text: this.draft, said: block ? "" : last };
    if (block || reason === "max_tokens") return { said: t("The answer was cut off before its end.") };
    if (this.tried.size) return { said: `${t("{0} tried to change files itself, which is refused here, and proposed nothing that can be shown.", this.agentName)} ${last}`.trim() };
    return { said: last || (reason === "refusal" ? t("{0} refused to do this.", this.agentName) : t("{0} gave no answer.", this.agentName)) };
  }

  /** Stops what was asked last. */
  cancel(): void {
    this.turn++;
    const run = this.run;
    if (!run?.connection || !run.sessionId || !this.finish) return;
    run.connection.cancel(run.sessionId);
    clearTimeout(this.cancelTimer);
    this.cancelTimer = setTimeout(() => {
      if (this.run !== run || !this.finish) return;
      this.end(run);
      this.status.value = "stopped";
    }, CANCEL_LIMIT);
  }

  /** The workspace is not trusted any more: the agent goes, and starts anew with the next request (SEC-2). */
  trustEnded(): void {
    if (this.run) this.fail(this.run, new ProblemError({ kind: "failed", message: t("This workspace is not trusted any more, so {0} was stopped.", this.agentName), advice: t("Ask again to start it in Restricted Mode.") }));
  }

  /** Ends the agent: the user is done. */
  close(): void {
    this.turn++;
    if (this.run) this.end(this.run);
    this.status.value = "stopped";
    this.onClose();
  }

  // ---- What the agent tells and asks ----

  private onEvent(run: Run, sessionId: string, event: SessionEvent): void {
    if (this.run !== run || (run.sessionId !== undefined && run.sessionId !== sessionId)) return;
    switch (event.type) {
      case "message":
        if (event.role === "user") return;
        this.transcript.message(event);
        this.activity.value = event.role === "agent" ? t("Writing") : t("Thinking");
        return;
      case "tool": {
        this.transcript.tool(event.patch);
        const call = this.transcript.toolCall(event.patch.id)!;
        if (call.title) this.activity.value = call.title;
        if (event.patch.status === "completed" || event.patch.status === "failed") this.actions?.ended(call);
        if (event.patch.status === "completed" && changesFiles(call)) void this.noteChange(operationOf(call, this.boundary()));
        return;
      }
      case "options":
        this.options = event.options;
        if (this.status.peek() !== "starting") void this.holdAskMode(run);
        return;
      case "turn":
        if (event.state === "idle") this.finish?.(event.stopReason);
        else if (event.state === "failed") {
          this.problem.value = problemOf(event.error, { name: this.agentName }, run.connection?.authMethods);
          this.finish?.("failed");
        }
    }
  }

  /** What an agent began and did not end is on the record too. */
  private recordOpen(): void {
    for (const call of this.transcript.openCalls()) this.actions?.ended(call);
  }

  /** It was asked not to, and could not be kept from it. */
  private async noteChange(working: Promise<Operation>): Promise<void> {
    const { targets, title } = await working;
    const files = targets.length ? targets.filter((target) => !this.unwritten.has(target.real)).map((target) => target.file) : [title];
    this.changed.value = [...new Set([...this.changed.peek(), ...files])];
  }

  private boundary(): Boundary {
    const { home } = this.services;
    return { roots: this.services.roots(), cwd: this.folder, ...(home ? { home } : {}), realPaths };
  }

  private isPart = async (path: string): Promise<boolean> => {
    if (this.part?.path === undefined) return false;
    const [[one], [other]] = await Promise.all([resolveTargets([path], this.boundary()), resolveTargets([this.part.path], this.boundary())]);
    return one !== undefined && one.real === other?.real;
  };

  /** An edit the agent wants to make, as a proposal. */
  private async propose(diff: { path: string; oldText: string | null; newText: string }): Promise<void> {
    const key = JSON.stringify(diff);
    if (this.tried.has(key)) return;
    this.tried.add(key);
    if (!this.part || !(await this.isPart(diff.path))) return;
    this.draft = withDiff(this.draft ?? this.part.text, diff) ?? this.draft;
  }

  private answers(run: Run): AgentRequests {
    const guard = () => {
      if (this.run !== run) throw new Error("The session has ended.");
    };
    const refuse = () => {
      throw new Error(REFUSAL);
    };
    return {
      permission: async ({ tool, options }) => {
        guard();
        this.transcript.tool(tool);
        const call = this.transcript.toolCall(tool.id)!;
        const { allow } = choicesOf(options, call.kind);
        const operation = await operationOf(call, this.boundary());
        const allowed = allow !== undefined && (await onlyReads(operation, this.isPart));
        this.actions?.answered(tool.id, operation, allowed);
        if (allowed) return allow.id;
        for (const item of call.content) if (item.type === "diff") await this.propose(item);
        return (options.find((option) => option.kind === "reject_once") ?? options.find((option) => option.kind === "reject_always"))?.id;
      },
      readTextFile: async (request) => {
        guard();
        const { file, text } = await this.actions!.read(request);
        this.activity.value = t("Reading {0}", basename(file));
        return text;
      },
      writeTextFile: async ({ path, text }) => {
        guard();
        const [target] = await resolveTargets([path], this.boundary());
        if (target) this.unwritten.add(target.real);
        await this.actions?.refuse({ path });
        await this.propose({ path, oldText: null, newText: text });
        return refuse();
      },
      createTerminal: async ({ command, args }) => {
        guard();
        await this.actions?.refuse({ command: [command, ...args].join(" ") });
        return refuse();
      },
      terminalOutput: refuse,
      waitForTerminal: async () => refuse(),
      killTerminal: refuse,
      releaseTerminal: refuse,
    };
  }
}
