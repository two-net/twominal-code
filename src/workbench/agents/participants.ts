// Chat participants (SRS EXT-15): an extension answers in a thread, as an
// agent does. To the thread it is an agent: here is the connection that
// agents' processes have otherwise. So the transcript, the queue, slash
// commands and Stop are the same for both.

import { computed, signal, type Signal } from "@preact/signals";
import type { AgentConnection, AgentRequests, ConfigOption, ContentPart, OpenedSession, SessionEvent, ToolContent } from "../../agent-host/protocol/types";
import type { AgentSession, OwnAgent } from "../../agent-host/session";
import type { Item } from "../../agent-host/transcript";
import { t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import type { HostRun } from "../../extension-host/client/hostClient";
import { modelKey, type ChatPart, type ChatQuestion, type EarlierTurn, type FileTreeData, type FollowupData, type ModelData, type ReferenceData, type ToolPreview } from "../../extension-host/protocol/ai";
import type { RangeData, UriLike } from "../../extension-host/protocol/services";
import { errorMessage } from "../../platform/ipc";
import { holds, menusVersion } from "../menus";
import { mainLog } from "../output/output";
import { workForAgent } from "./agentEdits";
import { pagesText } from "./agentText";
import { contributedTools, readyHost } from "./extensionAi";
import { tokenOf } from "./modelParts";

export interface ContributedParticipant {
  id: string;
  /** What other editors have after an "@". */
  name: string;
  title: string;
  description: string;
  extension: string;
  /** The name of the extension. */
  from: string;
  commands: { name: string; description: string; sample?: string; when?: string }[];
  when?: string;
}
export const contributedParticipants = signal<readonly ContributedParticipant[]>([]);
/** Those that make sense now, by their `when` clauses. */
export const participants = computed(() => (menusVersion.value, contributedParticipants.value.filter(({ when }) => holds(when))));

/** The models that extensions can ask: the user's agents, and those that extensions bring. */
export const agentModels = signal<readonly ModelData[]>([]);
export const extensionModels = signal<readonly ModelData[]>([]);

const PREFIX = "participant:";
/** What a thread has in place of the id of an agent. */
export const agentOfParticipant = (id: string): string => PREFIX + id;
export const isParticipant = (agentId: string): boolean => agentId.startsWith(PREFIX);
const find = (agentId: string) => (isParticipant(agentId) ? contributedParticipants.peek().find(({ id }) => id === agentId.slice(PREFIX.length)) : undefined);
export const participantName = (agentId: string): string | undefined => find(agentId)?.title;

/** What can be done with the last answer of a participant. It goes with the next message, and with the window. */
export interface AnswerExtras {
  buttons: { title: string; tooltip?: string; run(): void }[];
  followups: FollowupData[];
  /** Tells the extension what the user thinks of the answer. Undefined while there is none. */
  rate?(helpful: boolean): void;
}
const NOTHING: AnswerExtras = { buttons: [], followups: [] };
const extras = new WeakMap<AgentSession, Signal<AnswerExtras>>();
export function extrasOf(thread: AgentSession): Signal<AnswerExtras> {
  let found = extras.get(thread);
  if (!found) extras.set(thread, (found = signal(NOTHING)));
  return found;
}

// ---- Messages ----

/** A slash command that the participant has, and the rest. */
export function splitCommand(text: string, commands: readonly { name: string }[]): { command?: string; prompt: string } {
  const [whole, name] = /^\s*\/(\S+)\s*/.exec(text) ?? [];
  return name !== undefined && commands.some((one) => one.name === name) ? { command: name, prompt: text.slice(whole!.length) } : { prompt: text };
}

function referenceOf(part: ContentPart): ReferenceData[] {
  if (part.type !== "link" && part.type !== "resource") return [];
  const uri = monaco.Uri.parse(part.uri);
  const lines = /^L(\d+)(?:-L(\d+))?$/.exec(uri.fragment);
  if (uri.scheme !== "file") return part.type === "resource" ? [{ id: "twominal.text", value: part.text, description: decodeURIComponent(uri.path.slice(1)) }] : [{ id: "twominal.link", value: uri }];
  // An extension cannot read the pages of a PDF itself.
  const pages = part.type === "resource" && /^page=(\d+)(?:-(\d+))?$/.exec(uri.fragment);
  if (pages) return [{ id: "twominal.text", value: part.text, description: `${basename(uri.path)}, ${pagesText({ start: Number(pages[1]), end: Number(pages[2] ?? pages[1]) })}` }];
  const place = uri.with({ fragment: "" });
  if (!lines) return [{ id: "vscode.file", value: place, description: basename(uri.path) }];
  const [from, to] = [Number(lines[1]), Number(lines[2] ?? lines[1])];
  return [{ id: "vscode.selection", value: { uri: place, range: [from - 1, 0, to, 0] }, description: t("Lines {0} to {1} of {2}", from, to, basename(uri.path)) }];
}

export function questionIn(parts: readonly ContentPart[], commands: readonly { name: string }[]): ChatQuestion {
  const text = parts.map((part) => (part.type === "text" ? part.text : "")).join("");
  return { ...splitCommand(text, commands), references: parts.flatMap(referenceOf) };
}

/** A participant is told at most this many turns of before. */
const EARLIER = 50;
/** The turns before the one that begins now, for an extension that has not heard of them. */
export function earlierTurns(items: readonly Item[], commands: readonly { name: string }[]): EarlierTurn[] {
  const turns: EarlierTurn[] = [];
  for (const { entry } of items) {
    const one = entry.peek();
    if (one.type === "user") turns.push({ ...questionIn(one.parts, commands), answer: "" });
    else if (one.type === "agent" && turns.length) turns.at(-1)!.answer += one.parts.map((part) => (part.type === "text" ? part.text : "")).join("");
  }
  return turns.slice(0, -1).slice(-EARLIER);
}

// ---- Answers, as Markdown ----

const escaped = (text: string) => text.replace(/[\\`*_[\]<>]/g, "\\$&");
const uriOf = (uri: UriLike) => monaco.Uri.from(uri);
export function linkTo(uri: UriLike, range?: RangeData, title?: string): string {
  const target = uriOf(uri);
  const line = range && range[0] + 1;
  const name = title || `${basename(target.path)}${line === undefined ? "" : `:${line}`}`;
  return `[${escaped(name)}](<${target.with({ fragment: line === undefined ? target.fragment : `L${line}` }).toString()}>)`;
}

export function treeText(base: UriLike, tree: readonly FileTreeData[], depth = 0): string {
  return tree
    .map(({ name, children }) => {
      const at = monaco.Uri.joinPath(uriOf(base), name);
      const line = `${"  ".repeat(depth)}- ${children ? `${escaped(name)}/` : linkTo(at)}\n`;
      return children ? line + treeText(at, children, depth + 1) : line;
    })
    .join("");
}

// ---- The connection ----

const open = new Map<number, ParticipantConnection>();
export const sessionOf = (session: number): ParticipantConnection | undefined => open.get(session);
let last = 0;

class ParticipantConnection implements AgentConnection {
  readonly protocolVersion = 1;
  readonly authMethods = [];
  readonly capabilities = { load: false, resume: true, list: false, close: false, additionalDirectories: true, images: false, embeddedContext: true, steer: false, httpServers: false, sseServers: false };
  /** What the host knows this conversation by, for one run of the host. */
  private known: { run: HostRun; number: number } | undefined;
  private sessionId = "";
  private model: string | undefined;
  private turn: AbortController | undefined;
  private steps = 0;
  /** The step that the extension says it is at. */
  private step: string | undefined;
  private sources: string[] = [];

  constructor(
    private readonly participant: ContributedParticipant,
    private readonly thread: AgentSession,
    private readonly requests: AgentRequests,
    private readonly tell: (sessionId: string, event: SessionEvent) => void,
  ) {}

  private emit = (event: SessionEvent) => this.tell(this.sessionId, event);
  private get commands() {
    return this.participant.commands.filter(({ when }) => holds(when));
  }

  private opened(id: string): OpenedSession {
    this.sessionId = id;
    this.emit({ type: "commands", commands: this.commands.map(({ name, description, sample }) => ({ name, description, ...(sample ? { hint: sample } : {}) })) });
    return { sessionId: id, options: this.options() };
  }
  newSession = async () => this.opened(crypto.randomUUID());
  openSession = async (id: string) => this.opened(id);

  private options(): ConfigOption[] {
    const models = [...agentModels.peek(), ...extensionModels.peek()];
    if (!models.length) return [];
    if (!models.some((one) => modelKey(one) === this.model)) this.model = modelKey(models[0]!);
    const values = models.map((one) => ({ value: modelKey(one), name: one.name, ...(one.detail ? { description: one.detail } : {}) }));
    return [{ id: "model", name: t("Model"), description: t("The language model that the extension may ask"), category: "model", type: "select", value: this.model!, values }];
  }
  async setOption(_session: string, _option: ConfigOption, value: string | boolean): Promise<void> {
    this.model = String(value);
    this.emit({ type: "options", options: this.options() });
  }

  prompt(_session: string, content: ContentPart[]): void {
    const turn = new AbortController();
    this.turn = turn;
    this.step = undefined;
    this.sources = [];
    extrasOf(this.thread).value = NOTHING;
    void this.answer(content, turn.signal).then(
      (number) => {
        this.finish({ type: "turn", state: "idle", stopReason: turn.signal.aborted ? "cancelled" : "end_turn" });
        if (!turn.signal.aborted) void this.offer(number, turn);
      },
      (error: unknown) => this.finish(turn.signal.aborted ? { type: "turn", state: "idle", stopReason: "cancelled" } : { type: "turn", state: "failed", error: new Error(errorMessage(error)) }),
    );
  }

  private async answer(content: ContentPart[], stop: AbortSignal): Promise<number> {
    const run = await readyHost();
    let { known } = this;
    let earlier: EarlierTurn[] = [];
    if (known?.run !== run) {
      this.forget();
      this.known = known = { run, number: ++last };
      open.set(known.number, this);
      earlier = earlierTurns(this.thread.transcript.items, this.commands);
    }
    if (stop.aborted) return known.number;
    this.emit({ type: "options", options: this.options() });
    const { number } = known;
    await workForAgent(this.thread.editFiles, (work) => run.host.ai.answer(number, this.participant.id, questionIn(content, this.commands), this.model, earlier, work, tokenOf(stop)));
    return number;
  }

  /** What the user can do once the answer is there. */
  private async offer(number: number, turn: AbortController): Promise<void> {
    const { run } = this.known!;
    const shown = extrasOf(this.thread);
    shown.value = { ...shown.peek(), rate: (helpful) => run.host.ai.onFeedback(number, helpful) };
    try {
      const followups = await run.host.ai.followups(number, tokenOf(turn.signal));
      if (this.turn === turn) shown.value = { ...shown.peek(), followups };
    } catch (error) {
      mainLog.warn(`${this.participant.title} has nothing to ask next: ${errorMessage(error)}`);
    }
  }

  private say(text: string): void {
    this.endStep();
    this.emit({ type: "message", role: "agent", part: { type: "text", text } });
  }
  private endStep(): void {
    if (this.step !== undefined) this.emit({ type: "tool", patch: { id: this.step, status: "completed" } });
    this.step = undefined;
  }
  private finish(event: SessionEvent): void {
    this.endStep();
    if (this.sources.length) this.say(`\n\n${t("Used: {0}", [...new Set(this.sources)].join(", "))}`);
    this.sources = [];
    this.emit(event);
  }

  /** `run` is what the button does, which is the window's matter. */
  onPart(part: ChatPart, run: () => void = () => undefined): void {
    if (!this.turn) return;
    switch (part.type) {
      case "markdown":
        return this.say(part.value);
      case "place":
        return this.say(linkTo(part.uri, part.range, part.title));
      case "files":
        return this.say(`\n\n${treeText(part.base, part.tree)}\n`);
      case "reference":
        return void this.sources.push(linkTo(part.uri, part.range));
      case "progress":
        this.endStep();
        this.step = `step-${++this.steps}`;
        return this.emit({ type: "tool", patch: { id: this.step, title: part.text, kind: "think", status: "in_progress" } });
      case "button": {
        const { title, tooltip } = part.command;
        const shown = extrasOf(this.thread);
        shown.value = { ...shown.peek(), buttons: [...shown.peek().buttons, { title, tooltip, run }] };
      }
    }
  }

  /** A host that was started again counts its calls from one again. */
  private idOf = (call: number) => `tool-${this.known?.number}-${call}`;

  /** The extension uses a tool for this answer. It says itself whether the user has to be asked. */
  async mayUseTool(call: number, name: string, input: unknown, { message, confirm }: ToolPreview, stop: AbortSignal): Promise<boolean> {
    this.endStep();
    const id = this.idOf(call);
    const tool = contributedTools.peek().find((one) => one.name === name);
    const content: ToolContent[] = confirm ? [{ type: "content", part: { type: "text", text: [confirm.title, confirm.message].filter(Boolean).join("\n\n") } }] : [];
    this.emit({ type: "tool", patch: { id, title: message || tool?.title || name, kind: "other", status: confirm ? "pending" : "in_progress", rawInput: input, content } });
    if (!confirm) return true;
    const answer = await this.requests.permission({ sessionId: this.sessionId, tool: { id }, options: [{ id: "yes", name: t("Allow"), kind: "allow_once" }, { id: "no", name: t("Reject"), kind: "reject_once" }] }, stop);
    this.emit({ type: "tool", patch: { id, status: answer === "yes" ? "in_progress" : "cancelled" } });
    return answer === "yes";
  }
  toolEnded(call: number, error: string | undefined): void {
    this.emit({ type: "tool", patch: { id: this.idOf(call), status: error === undefined ? "completed" : "failed", ...(error === undefined ? {} : { content: [{ type: "content", part: { type: "text", text: error } }] }) } });
  }

  cancel(): void {
    this.turn?.abort();
  }
  private forget(): void {
    if (!this.known) return;
    open.delete(this.known.number);
    this.known.run.host.ai.onSessionClosed(this.known.number);
    this.known = undefined;
  }
  close(): void {
    this.cancel();
    this.turn = undefined;
    this.forget();
    extrasOf(this.thread).value = NOTHING;
  }

  // What only programs do.
  authenticate = async () => undefined;
  listSessions = async () => [];
  closeSession = async () => undefined;
  steer = async () => false;
}

/** For a thread with a participant, in place of a program to start. */
export function ownAgentOf(thread: AgentSession): OwnAgent | undefined {
  if (!isParticipant(thread.agentId)) return undefined;
  return async (requests, onEvent) => {
    const participant = find(thread.agentId);
    if (!participant) throw new Error(t("The extension that answers as {0} is not installed, or is off.", thread.agentName));
    await readyHost();
    const connection = new ParticipantConnection(participant, thread, requests, onEvent);
    return { connection, close: () => connection.close() };
  };
}
