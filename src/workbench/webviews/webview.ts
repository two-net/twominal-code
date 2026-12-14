// One page of an extension, in a frame of its own (SRS EXT-9). The frame has
// another origin than the app, so nothing in it can reach the app, its
// commands or another extension's pages. What there is to say goes through a
// channel that the page opens first of all (prelude.js).

import { effect, signal, untracked } from "@preact/signals";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { DisposableStore, Emitter, toDisposable, type Disposable } from "../../base/event";
import { motionLevel } from "../../base/motion";
import { pageOrigin } from "../../extension-host/protocol/webviews";
import { errorMessage, webviewPort, webviewRemove, webviewSet } from "../../platform/ipc";
import { mainLog } from "../output/output";
import { keybindingService } from "../services";
import { pageTheme } from "../themes/pageTheme";
import { frameLayer, holdWhileDragging, keepOver } from "./layer";
import { composePage } from "./page";

export interface WebviewOptions {
  scripts: boolean;
  forms: boolean;
  /** Whether links may run commands, or which. */
  commands: boolean | readonly string[];
  /** The folders whose files it can load. */
  roots: readonly string[];
}

/** What a page can say. */
type FromPage =
  | { type: "message"; message: unknown }
  | { type: "state"; state: string | undefined }
  /** `typed`: it goes into a text of the page. */
  | { type: "key"; key: KeyboardEventInit; typed: boolean }
  | { type: "focus" | "blur" | "press" | "ready" | "leaving" }
  | { type: "link"; href: string }
  | ({ type: "menu" } & PageMenu)
  | { type: "found"; found: boolean }
  | { type: "scroll"; at: number }
  | { type: "copy"; text: string }
  | { type: "paste"; id: number };

export interface PageMenu {
  /** What the elements under the mouse say in `data-vscode-context`. */
  context: Record<string, unknown>;
  editable: boolean;
  selected: boolean;
}

/** All there are, shown or not. */
export const allWebviews = new Set<Webview>();
/** The one that has the keyboard focus. */
export const focusedWebview = signal<Webview | undefined>(undefined);

const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
export const newToken = (): string => hex(crypto.getRandomValues(new Uint8Array(16)));

/** What the frame may do at all. Dialogs and new windows are not in it. */
const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-pointer-lock allow-downloads";
const ALLOW = "clipboard-read; clipboard-write; autoplay; fullscreen; local-network-access; loopback-network";

export class Webview implements Disposable {
  private readonly store = new DisposableStore();
  /** Nothing is loaded before there is something. */
  private html: string | undefined;
  private frame: HTMLIFrameElement | undefined;
  private port: MessagePort | undefined;
  /** The next channel that comes from the frame is the prelude's: it runs before anything else there. */
  private expecting = false;
  private ready = false;
  /** Waits until the page is ready. */
  private queue: { message: object; transfer: Transferable[]; sent: (arrived: boolean) => void }[] = [];
  private place: { over: Disposable; element: HTMLElement } | undefined;
  private wantsFocus = false;
  private wasShown = false;
  private loads = 0;
  private scroll = 0;
  private disposed = false;

  private readonly messageEmitter = new Emitter<unknown>();
  readonly onMessage = this.messageEmitter.event;
  private readonly linkEmitter = new Emitter<string>();
  readonly onLink = this.linkEmitter.event;
  private readonly menuEmitter = new Emitter<PageMenu>();
  readonly onMenu = this.menuEmitter.event;
  private readonly stateEmitter = new Emitter<unknown>();
  readonly onDidChangeState = this.stateEmitter.event;
  /** What "Undo" and "Redo" mean in it, if it is not what was typed in a field of the page. */
  history: { undo(): unknown; redo(): unknown } | undefined;
  /** The box to search in it is open. */
  readonly searching = signal(false);
  /** Whether the last search found something. */
  readonly found = signal(true);

  constructor(
    readonly token: string,
    /** Whose it is. */
    readonly extension: string,
    private options: WebviewOptions,
    readonly kind: {
      /** The page keeps running while it is not shown. */
      retain: boolean;
      /** The user can search in it. */
      find?: boolean;
      /** Its frame is in the element that it is shown in, and moves with it. If that goes off the page, so does what runs in the frame. */
      inPlace?: boolean;
    },
    /** What the page kept with `setState`. */
    public state?: unknown,
  ) {
    allWebviews.add(this);
    this.store.add({
      dispose: effect(() => {
        const theme = pageTheme.value;
        const still = motionLevel.value !== "full";
        untracked(() => this.port?.postMessage({ type: "theme", theme, still }));
      }),
    });
    const onWindowMessage = (e: MessageEvent) => {
      if (!this.expecting || !this.frame || e.source !== this.frame.contentWindow || (e.data as { webview?: string } | null)?.webview !== this.token) return;
      this.expecting = false;
      this.connect(e.ports[0]!);
    };
    window.addEventListener("message", onWindowMessage);
    this.store.add(toDisposable(() => window.removeEventListener("message", onWindowMessage)));
  }

  get canFind(): boolean {
    return !!this.kind.find;
  }

  // ---- What is in it ----

  setHtml(html: string): void {
    this.html = html;
    this.scroll = 0;
    this.searching.value = false;
    if (this.frame) this.load();
  }
  setOptions(options: WebviewOptions): void {
    const same = JSON.stringify(options) === JSON.stringify(this.options);
    this.options = options;
    if (this.frame && !same) this.load();
  }
  /** Loads the page again, with what it kept. */
  reload(): void {
    if (this.frame) this.load();
  }

  private load(): void {
    const { frame, token, extension, html } = this;
    if (!frame || html === undefined) return;
    const turn = ++this.loads;
    this.disconnect();
    const nonce = newToken();
    const { scripts, forms, roots } = this.options;
    const start = { token, state: this.state, theme: pageTheme.peek(), still: motionLevel.peek() !== "full", scroll: this.scroll };
    const page = { extension, roots, ...composePage(html, start, { scripts, forms, nonce }) };
    void (async () => {
      try {
        const [port] = await Promise.all([webviewPort(extension), webviewSet(token, page)]);
        // Something newer is on its way, or nobody wants it any more.
        if (turn !== this.loads || this.frame !== frame) return;
        this.expecting = true;
        frame.src = `${pageOrigin(port)}/${token}/page?${turn}`;
      } catch (error) {
        mainLog.error(`Cannot show a page of ${extension}: ${errorMessage(error)}`);
      }
    })();
  }

  // ---- Talking to it ----

  private connect(port: MessagePort): void {
    this.port?.close();
    this.port = port;
    port.onmessage = ({ data }: MessageEvent<FromPage>) => this.hear(data);
  }
  private disconnect(): void {
    this.port?.close();
    this.port = undefined;
    this.expecting = false;
    this.ready = false;
    this.lostFocus();
  }
  private lostFocus(): void {
    if (focusedWebview.peek() === this) focusedWebview.value = undefined;
  }
  /** The frame is over the window. For all that asks where something happened, that is at its place. */
  private happens(event: Event): void {
    (this.place?.element ?? this.frame)?.dispatchEvent(event);
  }

  private hear(data: FromPage): void {
    switch (data.type) {
      case "message":
        return this.messageEmitter.fire(data.message);
      case "state":
        this.state = data.state === undefined ? undefined : JSON.parse(data.state);
        return this.stateEmitter.fire(this.state);
      case "ready": {
        this.ready = true;
        const { port, queue } = this;
        this.queue = [];
        // The colours may have changed while it was loading.
        port?.postMessage({ type: "theme", theme: pageTheme.peek(), still: motionLevel.peek() !== "full" });
        for (const { message, transfer, sent } of queue) {
          port?.postMessage(message, transfer);
          sent(!!port);
        }
        if (this.wantsFocus) this.focus();
        return;
      }
      case "leaving":
        // It loads itself again, and may open another channel.
        this.ready = false;
        this.expecting = true;
        return;
      case "focus":
        focusedWebview.value = this;
        return this.happens(new FocusEvent("focusin", { bubbles: true }));
      case "blur":
        return this.lostFocus();
      case "press":
        // Menus and boxes of ours close when the mouse is pressed elsewhere.
        for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) this.happens(new MouseEvent(type, { bubbles: true }));
        return;
      case "key":
        // A chord's second key is the chord's, wherever it is typed.
        if (data.typed && !keybindingService().inChordMode) return;
        return this.happens(new KeyboardEvent("keydown", { ...data.key, bubbles: true, cancelable: true }));
      case "link":
        return this.linkEmitter.fire(data.href);
      case "menu":
        return this.menuEmitter.fire(data);
      case "found":
        this.found.value = data.found;
        return;
      case "scroll":
        this.scroll = data.at;
        return;
      case "copy":
        return void writeText(data.text);
      case "paste":
        // Only for the page that the user is in.
        return void (focusedWebview.peek() === this ? readText() : Promise.resolve("")).catch(() => "").then((text) => this.port?.postMessage({ type: "pasted", id: data.id, text }));
    }
  }

  /** Whether the page got it. One that is not running does not. */
  post(message: unknown, transfer: Transferable[] = []): Promise<boolean> {
    if (this.disposed || (!this.frame && this.wasShown)) return Promise.resolve(false);
    const data = { type: "message", message, transfer };
    if (this.ready && this.port) {
      this.port.postMessage(data, transfer);
      return Promise.resolve(true);
    }
    return new Promise((sent) => this.queue.push({ message: data, transfer, sent }));
  }

  /** One of the browser's commands for what has the focus in it: "copy", "undo". */
  do(command: string, value?: string): void {
    this.port?.postMessage({ type: "do", command, value });
  }
  find(text: string, { again = false, backwards = false } = {}): void {
    this.port?.postMessage({ type: "find", text, again, backwards });
  }

  mayRun(command: string): boolean {
    const { commands } = this.options;
    return typeof commands === "boolean" ? commands : commands.includes(command);
  }

  // ---- Where it is ----

  get visible(): boolean {
    return !!this.place;
  }

  /** Shows it over an element, until that is let go. `name`: what the page is, for those who hear it. */
  show(element: HTMLElement, name: string): Disposable {
    this.place?.over.dispose();
    const { inPlace } = this.kind;
    if (this.frame && inPlace && this.frame.parentElement !== element) this.unload();
    if (!this.frame) {
      this.frame = document.createElement("iframe");
      this.frame.className = "webview";
      this.frame.setAttribute("sandbox", SANDBOX);
      this.frame.allow = ALLOW;
      this.frame.tabIndex = -1;
      if (inPlace) holdWhileDragging();
      (inPlace ? element : frameLayer()).append(this.frame);
      this.load();
    }
    this.frame.title = name;
    const { frame } = this;
    this.wasShown = true;
    const place = { element, over: inPlace ? { dispose: () => undefined } : keepOver(frame, element) };
    this.place = place;
    frame.classList.remove("hidden");
    return toDisposable(() => {
      if (this.place !== place) return;
      place.over.dispose();
      this.place = undefined;
      frame.classList.add("hidden");
      if (this.kind.retain) return;
      // It may only have moved to another group, which shows it in a moment.
      setTimeout(() => {
        if (!this.place) this.unload();
      });
    });
  }

  private unload(): void {
    this.loads++;
    this.disconnect();
    this.frame?.remove();
    this.frame = undefined;
    for (const { sent } of this.queue) sent(false);
    this.queue = [];
  }

  focus(): void {
    this.wantsFocus = !this.ready;
    if (!this.ready || !this.frame) return;
    this.frame.focus();
    this.frame.contentWindow?.focus();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    allWebviews.delete(this);
    this.place?.over.dispose();
    this.place = undefined;
    this.unload();
    this.store.dispose();
    void webviewRemove(this.token).catch(() => undefined);
  }
}
