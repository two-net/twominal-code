// Language models (SRS EXT-15): those that the window has, which are the
// user's agents, and those that extensions bring. An extension can ask
// both, once the user has allowed that.

import type * as vscode from "vscode";
import { modelKey, type ModelData, type ModelPart, type ModelRequest } from "../../protocol/ai";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { fromMessage, guessTokens, toPart } from "../convertAi";
import { LanguageModelChatToolMode } from "./enums";
import { CancellationTokenSource, Disposable, EventEmitter, NO_CANCELLATION } from "./events";
import { LanguageModelChatMessage, LanguageModelError, LanguageModelTextPart } from "./objects";

interface Vendor {
  extension: Extension;
  provider: vscode.LanguageModelChatProvider;
  models: { data: ModelData; info: vscode.LanguageModelChatInformation }[];
  /** Its models are known, as they were asked for last. */
  ready: Promise<void>;
}

type Answered = vscode.LanguageModelTextPart | vscode.LanguageModelToolCallPart | vscode.LanguageModelDataPart | unknown;

/** An answer as it comes. It can be read at any time, and more than once. */
class Answer {
  private readonly parts: Answered[] = [];
  private state: "open" | "done" | { error: unknown } = "open";
  private waiting: (() => void)[] = [];

  private wake(): void {
    for (const go of this.waiting.splice(0)) go();
  }
  private next = (): Promise<void> => new Promise((done) => this.waiting.push(done));
  add(part: Answered): void {
    if (this.state !== "open") return;
    this.parts.push(part);
    this.wake();
  }
  end(): void {
    if (this.state === "open") this.state = "done";
    this.wake();
  }
  fail(error: unknown): void {
    if (this.state === "open") this.state = { error };
    this.wake();
  }
  /** Fails if nothing came before it went wrong. */
  async begun(): Promise<void> {
    if (this.state === "open" && !this.parts.length) await this.next();
    if (typeof this.state === "object" && !this.parts.length) throw this.state.error;
  }
  private async *read(): AsyncGenerator<Answered> {
    for (let i = 0; ; i++) {
      while (i >= this.parts.length) {
        if (this.state === "done") return;
        if (this.state !== "open") throw this.state.error;
        await this.next();
      }
      yield this.parts[i];
    }
  }
  private async *readText(): AsyncGenerator<string> {
    for await (const part of this.read()) if (part instanceof LanguageModelTextPart) yield part.value;
  }
  get response(): vscode.LanguageModelChatResponse {
    return { stream: { [Symbol.asyncIterator]: () => this.read() }, text: { [Symbol.asyncIterator]: () => this.readText() } };
  }
}

const CODES = ["NoPermissions", "Blocked", "NotFound"];
/** What went wrong in the window is an error of this API here. */
const asModelError = (error: unknown): unknown => {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: string };
  return !(error instanceof LanguageModelError) && typeof code === "string" && CODES.includes(code) ? new LanguageModelError(message, code) : error;
};

export class LanguageModels {
  private readonly vendors = new Map<string, Vendor>();
  private ofWindow: readonly ModelData[] = [];
  private readonly requests = new Map<number, (part: ModelPart) => void>();
  private lastRequest = 0;
  private readonly access = new Map<string, boolean | undefined>();
  private readonly accessChanged = new EventEmitter<string>();
  private readonly changed = new EventEmitter<void>();

  constructor(private readonly host: Host) {}

  readonly service = {
    onModels: (models: ModelData[]): void => {
      this.ofWindow = models;
      this.changed.fire();
    },
    onPart: (request: number, part: ModelPart): void => this.requests.get(request)?.(part),
    onAccess: (extension: string, allowed: boolean | undefined): void => {
      const key = extension.toLowerCase();
      if (this.access.get(key) === allowed) return;
      this.access.set(key, allowed);
      this.accessChanged.fire(key);
    },
  };

  // ---- What there is ----

  private get all(): ModelData[] {
    return [...this.ofWindow, ...[...this.vendors.values()].flatMap(({ models }) => models.map(({ data }) => data))];
  }
  private tell(): void {
    this.host.window.ai.onModels([...this.vendors.values()].flatMap(({ models }) => models.map(({ data }) => data)));
    this.changed.fire();
  }

  register(extension: Extension, vendor: string, provider: vscode.LanguageModelChatProvider): Disposable {
    if (this.vendors.has(vendor)) throw new Error(`There is a provider for the vendor '${vendor}' already.`);
    const own: Vendor = { extension, provider, models: [], ready: Promise.resolve() };
    this.vendors.set(vendor, own);
    let turn = 0;
    const read = async () => {
      const now = ++turn;
      try {
        const found = (await extension.run(() => provider.provideLanguageModelChatInformation({ silent: true }, NO_CANCELLATION))) ?? [];
        if (now !== turn || this.vendors.get(vendor) !== own) return;
        own.models = found.map((info) => ({ info, data: { id: String(info.id), vendor, family: String(info.family), version: String(info.version), name: String(info.name), detail: info.detail ?? info.tooltip, maxInputTokens: Number(info.maxInputTokens) || 0 } }));
        this.tell();
      } catch (error) {
        this.host.log("error", `The language models of '${vendor}' could not be read: ${error instanceof Error ? error.message : String(error)}`, extension.id);
      }
    };
    // Not within this call: the extension may have more to prepare.
    const again = () => (own.ready = Promise.resolve().then(read));
    void again();
    const listener = extension.run(() => provider.onDidChangeLanguageModelChatInformation?.(() => void again()));
    return new Disposable(() => {
      listener?.dispose();
      if (this.vendors.get(vendor) !== own) return;
      this.vendors.delete(vendor);
      this.tell();
    });
  }

  private async select(extension: Extension, selector: vscode.LanguageModelChatSelector = {}): Promise<vscode.LanguageModelChat[]> {
    const { vendor, family, version, id } = selector;
    const declared = this.host.extensions.all.flatMap(({ manifest }) => {
      const list = manifest.contributes.languageModelChatProviders;
      return (Array.isArray(list) ? list : [list]).flatMap((one) => (typeof one?.vendor === "string" ? [one.vendor as string] : []));
    });
    await Promise.all(declared.filter((one) => vendor === undefined || one === vendor).map((one) => this.host.activator.activateByEvent(`onLanguageModelChatProvider:${one}`)));
    await Promise.all([...this.vendors.values()].map(({ ready }) => ready));
    const fits = (wanted: string | undefined, has: string) => wanted === undefined || wanted === has;
    return this.all.filter((model) => fits(vendor, model.vendor) && fits(family, model.family) && fits(version, model.version) && fits(id, model.id)).map((model) => this.chat(extension, model));
  }

  // ---- Asking one ----

  /** A model as an extension has it. Without a key that is known, it can only say that there is none. */
  byKey(extension: Extension, key: string | undefined): vscode.LanguageModelChat {
    const model = this.all.find((one) => modelKey(one) === key) ?? this.all[0];
    return this.chat(extension, model ?? { id: "none", vendor: "none", family: "none", version: "", name: "No language model", maxInputTokens: 0 });
  }

  private chat(extension: Extension, data: ModelData): vscode.LanguageModelChat {
    const { id, vendor, family, version, name, maxInputTokens } = data;
    return Object.freeze({
      id,
      vendor,
      family,
      version,
      name,
      maxInputTokens,
      countTokens: async (text: string | vscode.LanguageModelChatMessage, token?: vscode.CancellationToken) => {
        const own = this.vendors.get(vendor);
        const info = own?.models.find((one) => one.data.id === id)?.info;
        if (own && info) return own.extension.run(() => own.provider.provideTokenCount(info, text as vscode.LanguageModelChatRequestMessage, token ?? NO_CANCELLATION));
        return guessTokens(typeof text === "string" ? [{ type: "text", value: text }] : fromMessage(text).content);
      },
      sendRequest: (messages: vscode.LanguageModelChatMessage[], options?: vscode.LanguageModelChatRequestOptions, token?: vscode.CancellationToken) => this.send(extension, data, messages, options, token),
    });
  }

  private async send(extension: Extension, { id, vendor, name }: ModelData, messages: vscode.LanguageModelChatMessage[], options: vscode.LanguageModelChatRequestOptions = {}, token?: vscode.CancellationToken): Promise<vscode.LanguageModelChatResponse> {
    if (!Array.isArray(messages) || !messages.length) throw new Error("A request needs at least one message.");
    const own = this.vendors.get(vendor);
    const found = own?.models.find((one) => one.data.id === id);
    if (!found && !this.ofWindow.some((one) => one.vendor === vendor && one.id === id)) throw LanguageModelError.NotFound(vendor === "none" ? "There is no language model. Install an agent in Twominal Code, or an extension that has models." : `The language model '${name}' is not there any more.`);
    if (own?.extension !== extension && !(await this.host.window.ai.mayAsk(extension.id, options.justification, token))) throw LanguageModelError.NoPermissions("The user does not let this extension use language models.");

    const answer = new Answer();
    const source = new CancellationTokenSource();
    const listener = token?.onCancellationRequested(() => source.cancel());
    if (token?.isCancellationRequested) source.cancel();
    const follow = (work: Promise<unknown>) =>
      void work
        .then(
          () => answer.end(),
          (error: unknown) => answer.fail(asModelError(error)),
        )
        .finally(() => listener?.dispose());
    if (own && found) {
      const asked = messages.map(({ role, content, name: author }) => new LanguageModelChatMessage(role, content, author));
      // The request is made once the other extension has taken it. What goes wrong from then on is in the answer.
      const taken = own.extension.run(() =>
        own.provider.provideLanguageModelChatResponse(found.info, asked, { modelOptions: options.modelOptions, tools: options.tools ?? [], toolMode: options.toolMode ?? LanguageModelChatToolMode.Auto }, { report: (part) => answer.add(part) }, source.token),
      );
      follow(Promise.resolve(taken));
      return answer.response;
    }
    const mustUseTool = options.toolMode === LanguageModelChatToolMode.Required;
    const work = async () => {
      const request: ModelRequest = { extension: extension.id, messages: messages.map(fromMessage), mustUseTool, tools: options.tools?.map(({ name: tool, description, inputSchema }) => ({ name: tool, description, schema: inputSchema })) };
      const number = ++this.lastRequest;
      this.requests.set(number, (part) => answer.add(toPart(part)));
      try {
        await this.host.window.ai.request(number, id, request, source.token);
      } finally {
        this.requests.delete(number);
      }
    };
    follow(work());
    await answer.begun();
    return answer.response;
  }

  // ---- The API ----

  /** For `context.languageModelAccessInformation`. */
  accessOf(extension: Extension): vscode.LanguageModelAccessInformation {
    const onDidChange: vscode.Event<void> = (listener, thisArgs, disposables) => extension.event(this.accessChanged.event)((key) => key === extension.key && listener.call(thisArgs), undefined, disposables);
    return Object.freeze({ onDidChange, canSendRequest: (chat: vscode.LanguageModelChat) => this.vendors.get(chat?.vendor)?.extension === extension || this.access.get(extension.key) });
  }

  api(extension: Extension): Pick<typeof vscode.lm, "selectChatModels" | "onDidChangeChatModels" | "registerLanguageModelChatProvider"> {
    return {
      selectChatModels: (selector) => this.select(extension, selector),
      onDidChangeChatModels: extension.event(this.changed.event),
      registerLanguageModelChatProvider: (vendor, provider) => this.register(extension, vendor, provider),
    };
  }
}

