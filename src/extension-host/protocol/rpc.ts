// Calls between the window and the extension host. Each side offers services,
// which are objects with methods, and calls those of the other as if they
// were here. Calls arrive in the order they were made.

import { decode, describeError, encode, restoreError, type SentError, type SharedTypes } from "./codec";

/** The part of a cancellation token that both sides' tokens have. */
export interface Token {
  readonly isCancellationRequested: boolean;
  onCancellationRequested(listener: () => unknown): { dispose(): unknown };
}

type Method = (...args: never[]) => unknown;
/**
 * A service as the other side sees it. Methods whose names start with "on"
 * only tell something: nothing comes back, not even that they failed.
 */
export type Remote<Services> = {
  readonly [S in keyof Services]: {
    readonly [M in keyof Services[S]]: Services[S][M] extends (...args: infer A) => infer R ? (...args: A) => M extends `on${string}` ? void : Promise<Awaited<R>> : never;
  };
};

const CALL = 0;
const RESULT = 1;
const FAILURE = 2;
const CANCEL = 3;
const TELL = 4;
type Message =
  | [typeof CALL, id: number, method: string, args: unknown[], cancellable: boolean]
  | [typeof RESULT, id: number, value: unknown]
  | [typeof FAILURE, id: number, error: SentError]
  | [typeof CANCEL, id: number]
  | [typeof TELL, method: string, args: unknown[]];

export const CANCELLED = "Canceled";
export function cancelled(): Error {
  const error = new Error(CANCELLED);
  error.name = CANCELLED;
  return error;
}
export const isCancelled = (error: unknown): boolean => error instanceof Error && error.name === CANCELLED;

const isToken = (value: unknown): value is Token => typeof value === "object" && value !== null && typeof (value as Token).isCancellationRequested === "boolean" && typeof (value as Token).onCancellationRequested === "function";

/** A token that this side makes for a call of the other. */
class CallToken implements Token {
  private readonly listeners = new Set<() => unknown>();
  isCancellationRequested = false;

  readonly onCancellationRequested = (listener: () => unknown, thisArg?: unknown, disposables?: { dispose(): unknown }[]): { dispose(): unknown } => {
    const run = () => listener.call(thisArg);
    if (this.isCancellationRequested) queueMicrotask(run);
    else this.listeners.add(run);
    const registration = { dispose: () => void this.listeners.delete(run) };
    disposables?.push(registration);
    return registration;
  };

  cancel(): void {
    if (this.isCancellationRequested) return;
    this.isCancellationRequested = true;
    for (const listener of [...this.listeners]) listener();
    this.listeners.clear();
  }
}

interface Waiting {
  resolve(value: unknown): void;
  reject(error: Error): void;
  release?: () => void;
}

export interface RpcOptions {
  types: SharedTypes;
  send(message: Uint8Array): void;
  /** Something the other side said could not be read or done, and nobody waits for an answer. */
  onError(text: string, error: unknown): void;
}

export class Rpc<Theirs> {
  private readonly services = new Map<string, Record<string, Method>>();
  private readonly waiting = new Map<number, Waiting>();
  private readonly running = new Map<number, CallToken>();
  private lastId = 0;
  private ended: Error | undefined;

  /** The services of the other side. */
  readonly remote: Remote<Theirs>;

  constructor(private readonly options: RpcOptions) {
    const services = new Map<string, unknown>();
    const methods = (service: string) => {
      const known = new Map<string, unknown>();
      return new Proxy(Object.create(null) as object, {
        get: (_target, method) => {
          // "then" would make a promise of it.
          if (typeof method !== "string" || method === "then") return undefined;
          if (!known.has(method)) known.set(method, /^on[A-Z]/.test(method) ? (...args: unknown[]) => this.tell(`${service}.${method}`, args) : (...args: unknown[]) => this.call(`${service}.${method}`, args));
          return known.get(method);
        },
      });
    };
    this.remote = new Proxy(Object.create(null) as object, {
      get: (_target, service) => {
        if (typeof service !== "string" || service === "then") return undefined;
        if (!services.has(service)) services.set(service, methods(service));
        return services.get(service);
      },
    }) as Remote<Theirs>;
  }

  /** Offers services. One that is there already is replaced. */
  serve(services: object): void {
    for (const [name, service] of Object.entries(services)) this.services.set(name, service as Record<string, Method>);
  }

  private send(message: Message): void {
    if (this.ended) throw this.ended;
    this.options.send(encode(message, this.options.types));
  }

  private tell(method: string, args: unknown[]): void {
    // There is nobody to tell any more.
    if (this.ended) return;
    try {
      this.send([TELL, method, args]);
    } catch (error) {
      this.options.onError(`Cannot send ${method}`, error);
    }
  }

  private call(method: string, args: unknown[]): Promise<unknown> {
    const last = args.at(-1);
    const token = isToken(last) ? last : undefined;
    if (token) args = args.slice(0, -1);
    if (token?.isCancellationRequested) return Promise.reject(cancelled());
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      const waiting: Waiting = { resolve, reject };
      this.waiting.set(id, waiting);
      try {
        this.send([CALL, id, method, args, token !== undefined]);
      } catch (error) {
        this.waiting.delete(id);
        return reject(error as Error);
      }
      const listening = token?.onCancellationRequested(() => {
        if (!this.waiting.delete(id)) return;
        if (!this.ended) this.send([CANCEL, id]);
        // Whoever cancels does not wait for the other side to agree.
        reject(cancelled());
      });
      if (listening) waiting.release = () => void listening.dispose();
    });
  }

  /** Takes in a message of the other side, without its length. */
  receive(bytes: Uint8Array): void {
    let message: Message;
    try {
      message = decode(bytes, this.options.types) as Message;
    } catch (error) {
      return this.options.onError("Cannot read a message", error);
    }
    switch (message[0]) {
      case CALL:
        void this.answer(message[1], message[2], message[3], message[4]);
        break;
      case RESULT:
      case FAILURE: {
        const waiting = this.waiting.get(message[1]);
        if (!waiting) return;
        this.waiting.delete(message[1]);
        waiting.release?.();
        if (message[0] === RESULT) waiting.resolve(message[2]);
        else waiting.reject(restoreError(message[2]));
        break;
      }
      case CANCEL:
        this.running.get(message[1])?.cancel();
        break;
      case TELL: {
        const [, method, args] = message;
        try {
          void Promise.resolve(this.run(method, args)).catch((error: unknown) => this.options.onError(`${method} failed`, error));
        } catch (error) {
          this.options.onError(`${method} failed`, error);
        }
        break;
      }
    }
  }

  private run(method: string, args: unknown[]): unknown {
    const dot = method.indexOf(".");
    const service = this.services.get(method.slice(0, dot));
    const found = service?.[method.slice(dot + 1)];
    if (typeof found !== "function") throw new Error(`There is no ${method}.`);
    return found.apply(service, args as never[]);
  }

  private async answer(id: number, method: string, args: unknown[], cancellable: boolean): Promise<void> {
    let reply: Message;
    const token = cancellable ? new CallToken() : undefined;
    if (token) this.running.set(id, token);
    try {
      reply = [RESULT, id, await this.run(method, token ? [...args, token] : args)];
    } catch (error) {
      reply = [FAILURE, id, describeError(error)];
    }
    this.running.delete(id);
    if (this.ended || token?.isCancellationRequested) return;
    try {
      this.send(reply);
    } catch (error) {
      // The result cannot be sent as it is.
      if (!this.ended) this.send([FAILURE, id, describeError(error)]);
    }
  }

  /** The other side is gone: nothing that still waits will get an answer. */
  close(reason: string): void {
    if (this.ended) return;
    this.ended = new Error(reason);
    for (const { reject, release } of this.waiting.values()) {
      release?.();
      reject(this.ended);
    }
    this.waiting.clear();
    for (const token of this.running.values()) token.cancel();
    this.running.clear();
  }
}
