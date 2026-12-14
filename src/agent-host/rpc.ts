// A JSON-RPC 2.0 peer, over any transport that carries one message at a
// time. Both sides may ask. It is lenient on purpose: what the other side
// sends that this side does not know is answered or ignored, and never ends
// the conversation (SRS ACP-18).

import { t } from "../base/l10n";

export interface RpcTransport {
  send(message: string): void;
  onMessage(listener: (message: string) => void): void;
  /** The other side went away. */
  onClose(listener: () => void): void;
  close(): void;
}

export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;
/** ACP: the request was cancelled. */
export const REQUEST_CANCELLED = -32800;

/** An error the other side answered with, or one to answer with. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

/** The conversation ended before an answer came. */
export class RpcClosedError extends Error {
  constructor() {
    super(t("The agent has ended."));
  }
}

type Id = string | number | null;

interface Message {
  id?: Id;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: unknown; message?: unknown; data?: unknown };
}

/** Answers a request. `signal` aborts if the other side takes it back. */
export type RequestHandler = (params: unknown, signal: AbortSignal) => Promise<unknown>;

export class RpcPeer {
  private nextId = 0;
  private readonly waiting = new Map<Id, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  private readonly answering = new Map<Id, AbortController>();
  private readonly requests = new Map<string, RequestHandler>();
  private readonly notifications = new Map<string, (params: unknown) => void>();
  private closed = false;

  constructor(private readonly transport: RpcTransport) {
    transport.onMessage((text) => this.receive(text));
    transport.onClose(() => this.close());
    this.onNotification("$/cancel_request", (params) => this.takeBack((params as { requestId?: Id } | null)?.requestId));
  }

  /** The other side does not want an answer any more. */
  takeBack(id: Id | undefined): void {
    if (id !== undefined) this.answering.get(id)?.abort();
  }

  onRequest(method: string, handler: RequestHandler): void {
    this.requests.set(method, handler);
  }

  onNotification(method: string, handler: (params: unknown) => void): void {
    this.notifications.set(method, handler);
  }

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new RpcClosedError());
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (result: unknown) => void, reject });
      this.send({ id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.send({ method, params });
  }

  /** Ends the conversation: whoever waits for an answer gets an error. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const controller of this.answering.values()) controller.abort();
    this.answering.clear();
    for (const { reject } of this.waiting.values()) reject(new RpcClosedError());
    this.waiting.clear();
  }

  private send(message: Message): void {
    if (!this.closed) this.transport.send(JSON.stringify({ jsonrpc: "2.0", ...message }));
  }

  private receive(text: string): void {
    if (this.closed) return;
    let message: Message;
    try {
      message = JSON.parse(text) as Message;
    } catch {
      // Something else the program printed.
      return;
    }
    if (typeof message !== "object" || message === null) return;
    if (typeof message.method === "string") {
      if (message.id === undefined) this.notified(message.method, message.params);
      else void this.answer(message.id, message.method, message.params);
      return;
    }
    const waiting = message.id === undefined ? undefined : this.waiting.get(message.id);
    if (!waiting) return;
    this.waiting.delete(message.id!);
    if (message.error) {
      const { code, message: why, data } = message.error;
      waiting.reject(new RpcError(typeof code === "number" ? code : INTERNAL_ERROR, typeof why === "string" && why ? why : t("The agent reported an error."), data));
    } else {
      waiting.resolve(message.result);
    }
  }

  private notified(method: string, params: unknown): void {
    try {
      this.notifications.get(method)?.(params);
    } catch (error) {
      console.error(`Cannot handle ${method}`, error);
    }
  }

  private async answer(id: Id, method: string, params: unknown): Promise<void> {
    const handler = this.requests.get(method);
    if (!handler) {
      this.send({ id, error: { code: METHOD_NOT_FOUND, message: `Unknown method ${method}` } });
      return;
    }
    const controller = new AbortController();
    this.answering.set(id, controller);
    try {
      const result = await handler(params, controller.signal);
      this.send({ id, result: result ?? null });
    } catch (error) {
      const known = error instanceof RpcError ? error : undefined;
      const message = error instanceof Error ? error.message : typeof (error as { message?: unknown })?.message === "string" ? (error as { message: string }).message : String(error);
      this.send({ id, error: { code: known?.code ?? INTERNAL_ERROR, message, data: known?.data } });
    } finally {
      this.answering.delete(id);
    }
  }
}
