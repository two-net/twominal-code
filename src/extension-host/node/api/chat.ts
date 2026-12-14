// Chat participants (SRS EXT-15): an extension answers what the user says.
// A conversation is the window's, which gives it a number. Here is what the
// extension gets to see of it: the turns so far.

import type * as vscode from "vscode";
import type { ChatQuestion, EarlierTurn, FollowupData, HostAi, ReferenceData } from "../../protocol/ai";
import type { UriLike } from "../../protocol/services";
import { fromFileTree, fromPlace } from "../convertAi";
import { toRange, tokenFor } from "../convert";
import { runWork, type Extension } from "../extension";
import type { Host } from "../host";
import type { KeptList, KeptLists } from "../kept";
import { Location } from "./basics";
import { ChatResultFeedbackKind } from "./enums";
import { Disposable, EventEmitter } from "./events";
import type { LanguageModels } from "./languageModels";
import { ChatRequestTurn, ChatResponseAnchorPart, ChatResponseCommandButtonPart, ChatResponseFileTreePart, ChatResponseMarkdownPart, ChatResponseProgressPart, ChatResponseReferencePart, ChatResponseTurn } from "./objects";

interface Participant {
  extension: Extension;
  api: vscode.ChatParticipant;
  feedback: EventEmitter<vscode.ChatResultFeedback>;
}
interface Session {
  participant: string;
  history: (vscode.ChatRequestTurn | vscode.ChatResponseTurn)[];
  result?: vscode.ChatResult;
  /** Stands for this conversation where an extension uses a tool. */
  token: object;
  /** The commands of its buttons. */
  kept: KeptList;
}

const toReference = ({ id, value, description }: ReferenceData): vscode.ChatPromptReference => ({
  id,
  modelDescription: description,
  value: typeof value === "object" && "range" in value ? new Location(value.uri as vscode.Uri, toRange(value.range)) : (value as string | vscode.Uri),
});

export class Chat {
  private readonly participants = new Map<string, Participant>();
  private readonly sessions = new Map<number, Session>();
  private readonly tokens = new WeakMap<object, number>();

  constructor(
    private readonly host: Host,
    private readonly models: LanguageModels,
    private readonly kept: KeptLists,
  ) {}

  /** The conversation that a tool is used in. */
  sessionOf = (token: unknown): number | undefined => (typeof token === "object" && token !== null ? this.tokens.get(token) : undefined);

  readonly service: Pick<HostAi, "answer" | "followups" | "onFeedback" | "onSessionClosed"> = {
    answer: async (id, name, question, model, earlier, work, cancel) => {
      await this.host.activator.activateByEvent(`onChatParticipant:${name}`);
      const participant = this.participants.get(name);
      if (!participant) throw new Error("The extension does not answer. It may have failed to start: its log says more.");
      const session = this.sessions.get(id) ?? this.open(id, name, participant, earlier);
      await runWork(work, () => this.answer(id, session, participant, question, model, tokenFor(cancel)));
    },
    followups: async (id, cancel) => {
      const session = this.sessions.get(id);
      const participant = session && this.participants.get(session.participant);
      const provider = participant?.api.followupProvider;
      const result = session?.result;
      if (!provider || !result) return [];
      const found = (await participant.extension.run(() => provider.provideFollowups(result, { history: [...session.history] }, tokenFor(cancel)))) ?? [];
      return found.flatMap(({ prompt, label, participant: other, command }): FollowupData[] => (typeof prompt === "string" ? [{ prompt, label, participant: other, command }] : []));
    },
    onFeedback: (id, helpful) => {
      const session = this.sessions.get(id);
      if (session?.result) this.participants.get(session.participant)?.feedback.fire(Object.freeze({ result: session.result, kind: helpful ? ChatResultFeedbackKind.Helpful : ChatResultFeedbackKind.Unhelpful }));
    },
    onSessionClosed: (id) => {
      const session = this.sessions.get(id);
      if (session) this.kept.drop(session.kept);
      this.sessions.delete(id);
    },
  };

  private open(id: number, name: string, { extension }: Participant, earlier: readonly EarlierTurn[]): Session {
    const history = earlier.flatMap(({ answer, ...question }) => [this.turnOf(name, question), new ChatResponseTurn([new ChatResponseMarkdownPart(answer)], {}, name, question.command) as unknown as vscode.ChatResponseTurn]);
    const session: Session = { participant: name, history, token: Object.freeze({}), kept: this.kept.make(extension) };
    this.tokens.set(session.token, id);
    this.sessions.set(id, session);
    return session;
  }
  private turnOf(name: string, { prompt, command, references }: ChatQuestion): vscode.ChatRequestTurn {
    return new ChatRequestTurn(prompt, command, references.map(toReference), name, []) as unknown as vscode.ChatRequestTurn;
  }

  private async answer(id: number, session: Session, { extension, api }: Participant, question: ChatQuestion, model: string | undefined, token: vscode.CancellationToken): Promise<void> {
    const { prompt, command, references } = question;
    const said: vscode.ChatResponsePart[] = [];
    let open = true;
    const stream = this.streamTo(id, session, (part) => {
      if (!open) throw new Error("The response stream is closed: the answer is done.");
      said.push(part);
    });
    const request: vscode.ChatRequest = Object.freeze({ prompt, command, references: references.map(toReference), toolReferences: [], toolInvocationToken: session.token as vscode.ChatParticipantToolToken, model: this.models.byKey(extension, model) });
    let result: vscode.ChatResult = {};
    try {
      result = (await extension.run(() => api.requestHandler(request, { history: [...session.history] }, stream, token))) ?? {};
    } catch (error) {
      if (!token.isCancellationRequested) throw error;
    } finally {
      open = false;
      session.result = result;
      const kept = said.filter((part) => !(part instanceof ChatResponseProgressPart || part instanceof ChatResponseReferencePart)) as vscode.ChatResponseTurn["response"];
      session.history.push(this.turnOf(session.participant, question), new ChatResponseTurn(joined(kept), result, session.participant, command) as unknown as vscode.ChatResponseTurn);
    }
    if (result.errorDetails) throw new Error(result.errorDetails.message);
  }

  private streamTo(id: number, session: Session, add: (part: vscode.ChatResponsePart) => void): vscode.ChatResponseStream {
    const { ai } = this.host.window;
    const push = (part: vscode.ChatResponsePart): void => {
      add(part);
      if (part instanceof ChatResponseMarkdownPart) return ai.onAnswer(id, { type: "markdown", value: part.value.value });
      if (part instanceof ChatResponseProgressPart) return ai.onAnswer(id, { type: "progress", text: String(part.value) });
      if (part instanceof ChatResponseFileTreePart) return ai.onAnswer(id, { type: "files", base: part.baseUri as UriLike, tree: fromFileTree(part.value) });
      if (part instanceof ChatResponseCommandButtonPart) {
        const button = session.kept.command(part.value);
        return button && ai.onAnswer(id, { type: "button", command: button });
      }
      const place = fromPlace((part as { value?: vscode.Uri | vscode.Location }).value);
      if (!place) throw new Error("This part of an answer is none that is known here.");
      if (part instanceof ChatResponseAnchorPart) ai.onAnswer(id, { type: "place", ...place, title: part.title });
      else ai.onAnswer(id, { type: "reference", ...place });
    };
    return Object.freeze({
      push,
      markdown: (value: string | vscode.MarkdownString) => push(new ChatResponseMarkdownPart(value)),
      anchor: (value: vscode.Uri | vscode.Location, title?: string) => push(new ChatResponseAnchorPart(value as never, title)),
      button: (command: vscode.Command) => push(new ChatResponseCommandButtonPart(command)),
      filetree: (value: vscode.ChatResponseFileTree[], base: vscode.Uri) => push(new ChatResponseFileTreePart(value, base as never)),
      progress: (value: string) => push(new ChatResponseProgressPart(value)),
      reference: (value: vscode.Uri | vscode.Location, icon?: vscode.IconPath) => push(new ChatResponseReferencePart(value as never, icon)),
    });
  }

  api(extension: Extension): typeof vscode.chat {
    return {
      createChatParticipant: (id, handler) => {
        if (this.participants.has(id)) throw new Error(`The chat participant '${id}' is registered already.`);
        if (typeof handler !== "function") throw new Error("Illegal argument: the handler has to be a function");
        const feedback = new EventEmitter<vscode.ChatResultFeedback>();
        const gone = new Disposable(() => {
          if (this.participants.get(id) === own) this.participants.delete(id);
          feedback.dispose();
        });
        const api: vscode.ChatParticipant = { id, requestHandler: handler, iconPath: undefined, followupProvider: undefined, onDidReceiveFeedback: extension.event(feedback.event), dispose: () => gone.dispose() };
        const own: Participant = { extension, api, feedback };
        this.participants.set(id, own);
        return api;
      },
    };
  }
}

/** Markdown comes in small pieces. In the history it is one. */
function joined(parts: vscode.ChatResponseTurn["response"]): vscode.ChatResponseTurn["response"] {
  const all: vscode.ChatResponseTurn["response"][number][] = [];
  for (const part of parts) {
    const last = all.at(-1);
    if (part instanceof ChatResponseMarkdownPart && last instanceof ChatResponseMarkdownPart) all[all.length - 1] = new ChatResponseMarkdownPart(last.value.value + part.value.value) as vscode.ChatResponseMarkdownPart;
    else all.push(part);
  }
  return all;
}

