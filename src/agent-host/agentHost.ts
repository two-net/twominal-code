// The agent host (SRS ARC-1): the agents there are, and the threads of this
// workspace. It knows nothing of the workbench, which gives it what it needs
// (`AgentServices`) and shows what it has.

import { computed, signal } from "@preact/signals";
import { t } from "../base/l10n";
import { agentKillWindow, errorMessage, transcriptDelete, transcriptList } from "../platform/ipc";
import { withAgent } from "./agentProcess";
import { AssistSession } from "./assist";
import { Catalog, type LaunchPlan } from "./catalog";
import { Handoffs } from "./handoffs";
import { Harness } from "./harness";
import { LaneMessages } from "./laneMessages";
import { openChanges, reviewRequest, type OpenChanges } from "./laneReview";
import { LaneTools } from "./laneTools";
import { ModelRequests } from "./modelRequests";
import { ProblemError, problemOf } from "./problems";
import { KnownTexts } from "./recorder";
import type { AgentConnection, AgentStoredSession, AuthMethod } from "./protocol/types";
import { AgentSession, type AgentServices, type ThreadMeta } from "./session";
import { SideRecord } from "./sideRecord";

function isMeta(meta: Partial<ThreadMeta> | null): meta is ThreadMeta {
  return meta?.version === 1 && typeof meta.agent === "string" && typeof meta.folder === "string" && typeof meta.created === "number";
}

export class AgentHost {
  readonly catalog = new Catalog();
  private readonly all = signal<readonly AgentSession[]>([]);
  /** The threads, the one used last first. */
  readonly threads = computed(() => [...this.all.value].sort((a, b) => b.updated.value - a.updated.value));
  /** The threads that are side by side. */
  readonly harness = new Harness(this.threads, (id) => this.catalog.entry(id)?.profile?.name ?? this.name(id));
  /** What lanes say to each other. */
  readonly messages = new LaneMessages(this.harness, this.threads);
  /** What one agent wrote for another to go on from. */
  readonly handoffs = new Handoffs(this.harness, () => this.services.git());
  readonly services: AgentServices;
  /** What extensions ask agents as language models. */
  readonly models: ModelRequests;
  private readonly known = new KnownTexts();
  private readonly assists = new Set<AssistSession>();

  constructor({ warn, ...services }: Omit<AgentServices, "launchPlan" | "updateOf" | "laneServer" | "sideRecord"> & { /** Tells the user about a problem that no thread can show. */ warn(text: string): void }) {
    const tools = new LaneTools(this.harness, this.messages, services.version);
    this.services = {
      ...services,
      sideRecord: new SideRecord((error) => warn(t("What agents do for inline assist and for extensions could not be recorded: {0}. Twominal Code keeps it and tries again as long as this window is open.", errorMessage(error)))),
      laneServer: (thread) => tools.serve(thread),
      launchPlan: (id, cwd) => this.launchPlan(id, cwd),
      updateOf: (id) => this.catalog.entry(id)?.update,
    };
    this.models = new ModelRequests(this.services);
  }

  /** Reads which agents are installed and which threads there are. */
  async start(): Promise<void> {
    // Left from before this page was reloaded.
    await agentKillWindow().catch(() => undefined);
    const [, stored] = await Promise.all([this.catalog.loadInstalled(), transcriptList<Partial<ThreadMeta>>()]);
    const known = new Set(this.all.peek().map((thread) => thread.id));
    const read = stored.flatMap(({ id, meta }) => (isMeta(meta) && !known.has(id) ? [new AgentSession(id, { ...meta, agentName: meta.agentName ?? meta.agent, title: meta.title ?? "", updated: meta.updated ?? meta.created }, this.services, false, this.known)] : []));
    this.all.value = [...this.all.peek(), ...read];
    // Their changes are shown in the editor, also if the threads are not.
    await Promise.all(read.filter((thread) => thread.hasOpenChanges).map((thread) => thread.load().catch(() => undefined)));
  }

  thread(id: string): AgentSession | undefined {
    return this.all.peek().find((thread) => thread.id === id);
  }

  /** A new thread; `earlier` is a session that the agent has kept itself. */
  create(agentId: string, folder: string, earlier?: AgentStoredSession): AgentSession {
    const now = Date.now();
    const id = `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const mode = this.services.lastMode?.get();
    const meta: ThreadMeta = {
      version: 1,
      agent: agentId,
      agentName: this.name(agentId),
      title: earlier?.title ?? "",
      folder: earlier?.cwd ?? folder,
      created: now,
      updated: now,
      ...(earlier ? { sessionId: earlier.sessionId, imported: true } : {}),
      ...(mode ? { mode } : {}),
    };
    const thread = new AgentSession(id, meta, this.services, true, this.known);
    this.all.value = [...this.all.peek(), thread];
    return thread;
  }

  /** A short conversation about a part of a file (SRS AP-8). It is not a thread: it is in no list, and only what the agent does is recorded. */
  assist(agentId: string, folder: string): AssistSession {
    const session = new AssistSession(this.name(agentId), agentId, folder, this.services, () => this.assists.delete(session));
    this.assists.add(session);
    return session;
  }

  /** Stops the turn of a thread, or its wait for other lanes. */
  halt(thread: AgentSession): void {
    if (thread.status.peek() === "waiting") this.messages.stopWaiting(thread);
    else thread.cancel();
  }

  /** What a thread changed and did not commit. Throws with words for the user if there is nothing to review. */
  async openChanges(thread: AgentSession): Promise<OpenChanges> {
    const changes = await openChanges(await this.services.git(), thread);
    if (!changes.files && !changes.left.length) {
      const lane = this.harness.laneOf(thread)?.name;
      throw new Error(lane ? t("{0} has no uncommitted changes to review.", lane) : t("This thread has no uncommitted changes to review."));
    }
    return changes;
  }

  /** Has one lane review what another one changed. Throws with words for the user. */
  review(asker: AgentSession, reviewer: AgentSession, changes: OpenChanges): void {
    const name = this.harness.laneOf(asker)?.name ?? asker.agentName;
    this.messages.review(asker, reviewer, reviewRequest(name, changes, asker.folder !== reviewer.folder));
  }

  /** Ends a thread's agent and deletes its transcript. */
  async delete(thread: AgentSession): Promise<void> {
    this.all.value = this.all.peek().filter((other) => other !== thread);
    await thread.discard();
    await transcriptDelete(thread.id);
  }

  /** The sessions an agent itself has for a folder; undefined if it keeps no list. */
  listSessions(agentId: string, folder: string): Promise<AgentStoredSession[] | undefined> {
    return this.talk(agentId, folder, async (connection) => (connection.capabilities.list && (connection.capabilities.load || connection.capabilities.resume) ? connection.listSessions(folder) : undefined));
  }

  /** Runs one of the agent's ways to sign in; `choose` picks it. False if it was not done. */
  signIn(agentId: string, folder: string, choose: (methods: readonly AuthMethod[]) => Promise<AuthMethod | undefined>): Promise<boolean> {
    return this.talk(agentId, folder, async (connection, plan) => {
      const method = await choose(connection.authMethods);
      if (!method) return false;
      if (method.type === "agent") {
        await connection.authenticate(method.id);
        return true;
      }
      const code = await this.services.signInTerminal(`${this.name(agentId)}: ${method.name}`, {
        command: plan.command,
        args: [...plan.args, ...method.args],
        env: { ...plan.env, ...method.env },
        cwd: folder,
      });
      return code === 0;
    });
  }

  /** Every agent that starts comes by here: threads, inline assist, what extensions ask, signing in and lists of sessions (SEC-2). */
  private async launchPlan(id: string, cwd: string): Promise<LaunchPlan> {
    const { trusted, roots, allowUntrusted } = this.services;
    if (trusted()) return this.catalog.launchPlan(id);
    const folders = [...new Set([cwd, ...roots()])];
    const plan = await this.catalog.launchPlan(id, folders);
    if (!plan.heedsFolder) return plan;
    if (!(await allowUntrusted(id, this.name(id)))) {
      throw new ProblemError({
        kind: "failed",
        message: t("{0} was not started, because this workspace is not trusted.", this.name(id)),
        advice: t("Trust the workspace, or try again and choose to start it anyway."),
      });
    }
    // An update may have taken the files of that version away while the question was open.
    return this.catalog.launchPlan(id, folders);
  }

  /** The workspace is not trusted any more. What runs was started while it was (SEC-2). */
  trustEnded(): void {
    for (const session of this.assists) session.trustEnded();
    this.models.stop();
    for (const thread of this.all.peek()) thread.trustEnded();
    // New threads too begin in Ask again.
    this.services.lastMode?.set("ask");
  }

  private name(agentId: string): string {
    return this.catalog.entry(agentId)?.name ?? this.services.ownAgentName?.(agentId) ?? agentId;
  }

  private async talk<T>(agentId: string, folder: string, work: Parameters<typeof withAgent<T>>[3]): Promise<T> {
    const name = this.name(agentId);
    let methods: AgentConnection["authMethods"] = [];
    try {
      return await withAgent({ id: agentId, name }, folder, this.services, (connection, plan) => {
        methods = connection.authMethods;
        return work(connection, plan);
      });
    } catch (error) {
      const { message, advice } = problemOf(error, { name }, methods);
      throw new Error(advice ? `${message} ${advice}` : message);
    }
  }

  /** The threads that are in the middle of something. */
  readonly busy = computed(() => this.all.value.filter((thread) => ["starting", "busy", "permission"].includes(thread.status.value)));

  /** The user saved a file, so this text is not an agent's doing. */
  saved(path: string, text: string, crlf: boolean): void {
    this.known.note(path, { text, crlf });
    this.filesChanged([path]);
  }

  /** Files have changed, by whomever. If an agent's changes in them are gone, there is nothing to review. */
  filesChanged(paths: readonly string[]): void {
    for (const thread of this.all.peek()) thread.filesChanged(paths);
  }

  /** Writes what is not written yet of every thread. */
  async flush(): Promise<void> {
    await Promise.all([...this.all.peek().map((thread) => thread.flush()), this.services.sideRecord.flush()]);
  }

  /** Ends every agent: the window closes. The threads stay. */
  async stop(): Promise<void> {
    for (const session of this.assists) session.close();
    this.models.stop();
    for (const thread of this.all.peek()) thread.stop();
    await this.flush();
  }
}
