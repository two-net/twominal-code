// A Debug Adapter Protocol client: requests with their responses, events,
// and the adapter's own requests (runInTerminal, startDebugging), over any
// transport that carries one JSON message at a time.

import { t } from "../../base/l10n";

export interface DapTransport {
  send(message: string): void;
  onMessage(listener: (message: string) => void): void;
  /** The adapter went away; its exit code when known. */
  onClose(listener: (code: number | null) => void): void;
  close(): void;
}

interface ProtocolMessage {
  seq: number;
  type: "request" | "response" | "event";
  command?: string;
  event?: string;
  arguments?: unknown;
  body?: unknown;
  request_seq?: number;
  success?: boolean;
  message?: string;
}

interface ErrorBody {
  error?: { id?: number; format?: string; variables?: Record<string, string>; showUser?: boolean };
}

/** A failed request; the message is the adapter's. */
export class DapError extends Error {
  constructor(
    message: string,
    readonly command: string,
    readonly showUser = false,
  ) {
    super(message);
  }
}

/** The adapter's message for a failed request: its error format with variables filled in. */
export function errorText(response: { message?: string; body?: unknown }, command: string): { text: string; showUser: boolean } {
  const error = (response.body as ErrorBody | undefined)?.error;
  if (error?.format) {
    const text = error.format.replace(/\{([^}]+)\}/g, (match, name: string) => error.variables?.[name] ?? match);
    return { text, showUser: !!error.showUser };
  }
  return { text: response.message || t("The debug adapter could not do '{0}'.", command), showUser: false };
}

export type ReverseRequestHandler = (command: string, args: unknown) => Promise<unknown>;

export class DapClient {
  private seq = 1;
  private readonly pending = new Map<number, { resolve: (body: unknown) => void; reject: (error: Error) => void; command: string }>();
  private readonly eventListeners = new Set<(event: string, body: unknown) => void>();
  private readonly closeListeners = new Set<(code: number | null) => void>();
  private closedCode: number | null | undefined;
  reverseRequests: ReverseRequestHandler = async (command) => {
    throw new Error(t("Unsupported request '{0}'.", command));
  };

  constructor(private readonly transport: DapTransport) {
    transport.onMessage((text) => this.receive(text));
    transport.onClose((code) => this.closed(code));
  }

  get isClosed(): boolean {
    return this.closedCode !== undefined;
  }

  request<T = unknown>(command: string, args?: unknown): Promise<T> {
    if (this.isClosed) return Promise.reject(new DapError(t("The debug adapter has ended."), command));
    const seq = this.seq++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(seq, { resolve: resolve as (body: unknown) => void, reject, command });
      try {
        this.transport.send(JSON.stringify({ seq, type: "request", command, arguments: args }));
      } catch (error) {
        this.pending.delete(seq);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  onEvent(listener: (event: string, body: unknown) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onClose(listener: (code: number | null) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  close(): void {
    this.transport.close();
  }

  private receive(text: string): void {
    let message: ProtocolMessage;
    try {
      message = JSON.parse(text) as ProtocolMessage;
    } catch {
      return;
    }
    if (message.type === "response") {
      const waiting = this.pending.get(message.request_seq ?? -1);
      if (!waiting) return;
      this.pending.delete(message.request_seq!);
      if (message.success) waiting.resolve(message.body);
      else {
        const { text: errorMessage, showUser } = errorText(message, waiting.command);
        waiting.reject(new DapError(errorMessage, waiting.command, showUser));
      }
    } else if (message.type === "event") {
      for (const listener of [...this.eventListeners]) listener(message.event ?? "", message.body);
    } else if (message.type === "request") {
      void this.answer(message);
    }
  }

  private async answer(request: ProtocolMessage): Promise<void> {
    const reply = (success: boolean, body?: unknown, message?: string) => {
      if (this.isClosed) return;
      this.transport.send(JSON.stringify({ seq: this.seq++, type: "response", request_seq: request.seq, command: request.command, success, body, message }));
    };
    try {
      reply(true, await this.reverseRequests(request.command ?? "", request.arguments));
    } catch (error) {
      reply(false, undefined, error instanceof Error ? error.message : String(error));
    }
  }

  private closed(code: number | null): void {
    if (this.isClosed) return;
    this.closedCode = code;
    for (const { reject, command } of this.pending.values()) reject(new DapError(t("The debug adapter has ended."), command));
    this.pending.clear();
    for (const listener of [...this.closeListeners]) listener(code);
  }
}
