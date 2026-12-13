// Events, disposables and cancellation, as extensions know them.

import type * as vscode from "vscode";

/** Told of what extensions throw where nobody else would see it. */
let report: (error: unknown) => void = (error) => console.error(error);
export function setErrorReporter(reporter: (error: unknown) => void): void {
  report = reporter;
}
export const reportError = (error: unknown): void => report(error);

export class Disposable {
  static from(...disposables: { dispose: () => unknown }[]): Disposable {
    let all: { dispose: () => unknown }[] | undefined = disposables;
    return new Disposable(() => {
      for (const one of all ?? []) if (typeof one?.dispose === "function") one.dispose();
      all = undefined;
    });
  }

  #callOnDispose: (() => unknown) | undefined;
  constructor(callOnDispose: () => unknown) {
    this.#callOnDispose = callOnDispose;
  }

  dispose(): unknown {
    const call = this.#callOnDispose;
    this.#callOnDispose = undefined;
    return typeof call === "function" ? call() : undefined;
  }
}

interface Listener<T> {
  call(event: T): unknown;
}

const LISTENERS = Symbol("listeners");
const EVENT = Symbol("event");
const DISPOSED = Symbol("disposed");

/**
 * Its fields are no private ones (`#`), which only its very object has.
 * Extensions put it behind a Proxy, or make its `fire` a method of something
 * else: that tells nobody, but must not fail.
 */
export class EventEmitter<T> implements vscode.EventEmitter<T> {
  private [LISTENERS]: Set<Listener<T>> | undefined;
  private [EVENT]: vscode.Event<T> | undefined;
  private [DISPOSED] = false;

  get event(): vscode.Event<T> {
    this[EVENT] ??= (listener, thisArgs, disposables) => {
      if (this[DISPOSED]) return new Disposable(() => undefined);
      const entry: Listener<T> = { call: (event) => listener.call(thisArgs, event) };
      (this[LISTENERS] ??= new Set()).add(entry);
      const registration = new Disposable(() => this[LISTENERS]?.delete(entry));
      if (Array.isArray(disposables)) disposables.push(registration);
      return registration;
    };
    return this[EVENT];
  }

  /** One listener that fails does not keep the event from the others. */
  fire(data: T): void {
    for (const listener of [...(this[LISTENERS] ?? [])]) {
      try {
        const result = listener.call(data);
        if (result instanceof Promise) result.catch(report);
      } catch (error) {
        report(error);
      }
    }
  }

  get hasListeners(): boolean {
    return !!this[LISTENERS]?.size;
  }

  dispose(): void {
    this[DISPOSED] = true;
    this[LISTENERS] = undefined;
  }
}

export class CancellationError extends Error {
  constructor() {
    super("Canceled");
    this.name = "Canceled";
  }
}

class SourceToken implements vscode.CancellationToken {
  readonly emitter = new EventEmitter<unknown>();
  isCancellationRequested = false;
  /** One that listens too late is told all the same. */
  readonly onCancellationRequested: vscode.Event<unknown> = (listener, thisArgs, disposables) => {
    if (!this.isCancellationRequested) return this.emitter.event(listener, thisArgs, disposables);
    const timer = setTimeout(() => listener.call(thisArgs, undefined), 0);
    return new Disposable(() => clearTimeout(timer));
  };
}

export const NO_CANCELLATION: vscode.CancellationToken = new SourceToken();

export class CancellationTokenSource implements vscode.CancellationTokenSource {
  #token = new SourceToken();
  #parent: vscode.Disposable | undefined;

  constructor(parent?: vscode.CancellationToken) {
    this.#parent = parent?.onCancellationRequested(() => this.cancel());
  }

  get token(): vscode.CancellationToken {
    return this.#token;
  }

  cancel(): void {
    if (this.#token.isCancellationRequested) return;
    this.#token.isCancellationRequested = true;
    this.#token.emitter.fire(undefined);
    this.#token.emitter.dispose();
  }

  dispose(cancel = false): void {
    if (cancel) this.cancel();
    this.#parent?.dispose();
    this.#token.emitter.dispose();
  }
}
