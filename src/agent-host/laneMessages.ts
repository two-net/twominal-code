// What lanes say to each other (SRS HAR-8). A lane sends a message and ends
// its turn. The other lane gets it as a prompt, and what it says at the end
// of its turn goes back by itself: it needs no tool for that, so no lane
// waits for one that forgot to answer.
//
// A lane that asks a third one before it is done answers only after that.

import { effect, signal, untracked, type ReadonlySignal } from "@preact/signals";
import type { Disposable } from "../base/event";
import { list, t } from "../base/l10n";
import { errorMessage } from "../platform/ipc";
import type { Harness, Lane } from "./harness";
import type { QueuedPrompt } from "./promptQueue";
import type { ContentPart } from "./protocol/types";
import type { AgentSession, TurnEndEvent, TurnEvent } from "./session";
import type { PermissionMode, Sender } from "./transcript";

/** How many messages lanes may send for one prompt of the user, all together. Two lanes that go on thanking each other end here. */
export const MESSAGE_LIMIT = 20;
/** Longer answers are cut. */
const ANSWER_LIMIT = 60_000;

/** The messages that may still be sent for a prompt of the user. The lanes that work on it share it. */
interface Budget {
  left: number;
}

/** A message and its answer. */
interface Exchange {
  readonly asker: AgentSession;
  readonly asked: AgentSession;
  /** What is told of the sender with the message. */
  readonly question: Sender;
  /** The name of the lane that was asked. */
  readonly lane: string;
  readonly since: number;
  /** What the asker may do at most when it goes on: no more than the turn in which it asked. */
  readonly limit: PermissionMode | undefined;
  readonly budget: Budget;
  /** "sent": it may be in the queue still. "begun": the other lane works on it. "answered": the answer may be in the queue still. */
  state: "sent" | "begun" | "answered";
}

/** A lane that another one waits for. */
export interface Wait {
  lane: string;
  since: number;
}

export class LaneMessages {
  private readonly open = signal<readonly Exchange[]>([]);
  /** By what is told of the sender. The same object goes through the queue and comes back with the turn. */
  private readonly questions = new WeakMap<Sender, Exchange>();
  private readonly answers = new WeakMap<Sender, Exchange>();
  /** By thread, of the turn it is in or had last. */
  private readonly budgets = new Map<string, Budget>();
  private readonly watched = new Map<AgentSession, Disposable[]>();

  constructor(
    private readonly harness: Harness,
    threads: ReadonlySignal<readonly AgentSession[]>,
  ) {
    effect(() => {
      const now = threads.value;
      untracked(() => this.watch(now));
    });
    effect(() => {
      const lanes = new Set(harness.lanes.value.map((lane) => lane.thread));
      // A lane that was closed goes on as a thread, and waits for nobody.
      untracked(() => this.open.peek().filter((exchange) => !lanes.has(exchange.asker)).forEach((exchange) => this.end(exchange)));
    });
  }

  /** Whom a thread waits for. Follows signals. */
  waitsOf(thread: AgentSession): Wait[] {
    return this.open.value.filter((exchange) => exchange.asker === thread).map(({ lane, since }) => ({ lane, since }));
  }

  // ---- Asking ----

  /** From which lane to which a message would go. Throws if it cannot be sent, with a reason for the agent. */
  check(asker: AgentSession, name: string, message: string): { from: Lane; to: Lane; budget: Budget } {
    const from = this.harness.laneOf(asker);
    if (!from) throw new Error("This thread is no lane of the Harness any more, so it cannot send messages to lanes.");
    const others = this.harness.lanes.peek().filter((lane) => lane !== from);
    const to = this.harness.find(name);
    if (!to) throw new Error(others.length ? `There is no lane “${name}”. The others are ${others.map((lane) => lane.name).join(", ")}.` : "There is no other lane.");
    if (to === from) throw new Error("That is your own lane.");
    if (!message.trim()) throw new Error("The message is empty.");
    // Two that wait for each other would wait forever.
    if (this.waitsThrough(to.thread, asker)) throw new Error(`${to.name} waits for your answer, so it cannot take a message. What you say at the end of this turn goes to it.`);
    const budget = this.budgets.get(asker.id) ?? { left: MESSAGE_LIMIT };
    if (budget.left <= 0) throw new Error(`Lanes may send each other ${MESSAGE_LIMIT} messages for one prompt of the user, and they have. End your turn and tell the user how things stand.`);
    return { from, to, budget };
  }

  /** Sends a message for a lane's agent, and says what happens now. Throws as `check` does. */
  send(asker: AgentSession, name: string, message: string): string {
    const { from, to, budget } = this.check(asker, name, message);
    budget.left--;
    // A lane that has to ask the user cannot get around it through one that need not.
    this.ask(asker, to.thread, to.name, { thread: asker.id, lane: from.name, mode: asker.rights.peek() }, asker.limit.peek(), budget, [{ type: "text", text: message }]);
    return `${to.name} has your message. End your turn now: its answer comes to you as a message of its own, however long it takes. Do not wait for it in this turn, and do not ask again.`;
  }

  /**
   * The user wants one lane to look at what another one has changed (SRS
   * HAR-9). What it finds goes to the one that made the changes, which is not
   * to act on it before the user says so: both turns ask for everything.
   * Throws with words for the user.
   */
  review(asker: AgentSession, reviewer: AgentSession, request: ContentPart[]): void {
    const [from, to] = [this.harness.laneOf(asker), this.harness.laneOf(reviewer)];
    if (!from || !to || from === to) throw new Error(t("A review needs two lanes."));
    if (this.waitsThrough(reviewer, asker)) throw new Error(t("{0} waits for {1}, so it cannot review anything now.", to.name, from.name));
    this.ask(asker, reviewer, to.name, { thread: asker.id, lane: from.name, review: true, mode: "ask" }, "ask", { left: MESSAGE_LIMIT }, request);
  }

  private ask(asker: AgentSession, asked: AgentSession, lane: string, question: Sender, limit: PermissionMode | undefined, budget: Budget, parts: ContentPart[]): void {
    const exchange: Exchange = { asker, asked, question, lane, since: Date.now(), limit, budget, state: "sent" };
    this.questions.set(question, exchange);
    this.setOpen([...this.open.peek(), exchange]);
    asked.submit(parts, { from: question }).then(
      (sent) => sent || this.fail(exchange, asked.problem.peek()?.message ?? "Its agent does not start."),
      (error: unknown) => this.fail(exchange, errorMessage(error)),
    );
  }

  /** Whether `waiting` waits for `thread`, or for one that does. */
  private waitsThrough(waiting: AgentSession, thread: AgentSession, seen = new Set<AgentSession>()): boolean {
    if (seen.has(waiting)) return false;
    seen.add(waiting);
    return this.open.peek().some(({ asker, asked }) => asker === waiting && (asked === thread || this.waitsThrough(asked, thread, seen)));
  }

  // ---- Answering ----

  /** The exchanges in which somebody waits for what this thread says at the end. */
  private owes = (thread: AgentSession) => this.open.peek().filter((exchange) => exchange.asked === thread && exchange.state === "begun");
  private asks = (thread: AgentSession) => this.open.peek().filter((exchange) => exchange.asker === thread);

  private began(thread: AgentSession, { from }: TurnEvent): void {
    const question = from && this.questions.get(from);
    const answer = from && this.answers.get(from);
    if (question) question.state = "begun";
    if (answer) this.end(answer);
    this.budgets.set(thread.id, (question ?? answer)?.budget ?? { left: MESSAGE_LIMIT });
  }

  private ended(thread: AgentSession, { message, stopReason }: TurnEndEvent): void {
    if (stopReason === "cancelled") return this.stopped(thread);
    // It is not done: it asked somebody itself.
    if (this.asks(thread).length) return;
    const owed = this.owes(thread);
    if (!owed.length) return;
    if (stopReason === "error") {
      for (const exchange of owed) this.fail(exchange, thread.problem.peek()?.message ?? "Its turn ended with an error.");
      return;
    }
    const said = thread.transcript.answerOf(message) || "(It is done, and said nothing.)";
    const text = said.length > ANSWER_LIMIT ? `${said.slice(0, ANSWER_LIMIT)}\n\n(The rest is cut: the answer has ${said.length} characters.)` : said;
    for (const exchange of owed) this.answer(exchange, "answer", text);
  }

  private answer(exchange: Exchange, kind: "answer" | "failure", text: string): void {
    // The user ended the wait.
    if (!this.open.peek().includes(exchange)) return;
    const from: Sender = { thread: exchange.asked.id, lane: exchange.lane, kind, ...(exchange.question.review ? { review: true } : {}), ...(exchange.limit ? { mode: exchange.limit } : {}) };
    exchange.state = "answered";
    this.answers.set(from, exchange);
    exchange.asker.submit([{ type: "text", text }], { from }).then(
      (sent) => void (sent || this.end(exchange)),
      () => this.end(exchange),
    );
  }

  /** The other lane cannot answer. The asker hears of it and goes on. */
  private fail(exchange: Exchange, why: string): void {
    this.answer(exchange, "failure", why);
  }

  // ---- What the user does ----

  /** The user does not want a lane to wait any longer. What it asked for is done all the same, and stays where it is. */
  stopWaiting(thread: AgentSession): void {
    const asked = this.asks(thread);
    if (!asked.length) return;
    for (const exchange of asked) this.end(exchange);
    thread.transcript.notice("info", t("You ended the wait for {0}.", list([...new Set(asked.map((exchange) => exchange.lane))])));
  }

  /** The user stopped a thread: it waits for nobody, and whoever waits for it is not made to go on. */
  private stopped(thread: AgentSession): void {
    for (const exchange of this.asks(thread)) this.end(exchange);
    // What is in its queue may still go out. Not what its agent was started for.
    const queued = new Set(thread.queue.items.peek().map((item) => item.from));
    for (const exchange of this.open.peek()) {
      if (exchange.asked === thread && exchange.state !== "answered" && !queued.has(exchange.question)) this.end(exchange, t("{0} was stopped, so there is no answer from it.", exchange.lane));
    }
  }

  private removed(item: QueuedPrompt): void {
    const question = item.from && this.questions.get(item.from);
    const answer = item.from && this.answers.get(item.from);
    if (question) this.end(question, t("The message to {0} was removed, so there is no answer to it.", question.lane));
    if (answer) this.end(answer);
  }

  private watch(threads: readonly AgentSession[]): void {
    const now = new Set(threads);
    for (const [thread, listeners] of this.watched) {
      if (now.has(thread)) continue;
      for (const listener of listeners) listener.dispose();
      this.watched.delete(thread);
      this.budgets.delete(thread.id);
      for (const exchange of this.open.peek()) {
        if (exchange.asker === thread) this.end(exchange);
        else if (exchange.asked === thread) this.end(exchange, t("{0} was deleted, so there is no answer from it.", exchange.lane));
      }
    }
    for (const thread of threads) {
      if (this.watched.has(thread)) continue;
      this.watched.set(thread, [
        thread.onDidBeginTurn((turn) => this.began(thread, turn)),
        thread.onDidEndTurn((turn) => this.ended(thread, turn)),
        thread.queue.onDidRemove((item) => this.removed(item)),
        thread.onDidLeave(({ problem, inTurn }) => {
          for (const exchange of this.asks(thread)) this.end(exchange);
          // The end of its turn says the rest.
          if (inTurn) return;
          if (problem === undefined) this.stopped(thread);
          else for (const exchange of this.owes(thread)) this.fail(exchange, problem);
        }),
      ]);
    }
  }

  /** Nobody waits any more. `why` is for the one who did, if it did not choose that. */
  private end(exchange: Exchange, why?: string): void {
    if (!this.open.peek().includes(exchange)) return;
    this.setOpen(this.open.peek().filter((other) => other !== exchange));
    if (why) exchange.asker.transcript.notice("warning", why);
  }

  private setOpen(exchanges: readonly Exchange[]): void {
    const before = this.open.peek();
    this.open.value = exchanges;
    for (const thread of new Set([...before, ...exchanges].map((exchange) => exchange.asker))) {
      thread.setWaitsFor([...new Set(exchanges.filter((exchange) => exchange.asker === thread).map((exchange) => exchange.lane))]);
    }
  }
}
