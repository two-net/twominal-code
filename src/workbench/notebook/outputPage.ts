// The page behind the cells of a notebook's editor (SRS EXT-15), in a frame
// of its own like any page of an extension: outputs can run programs. It
// lies in what is scrolled, so outputs and cells move together. Here it is
// said what is in it and where, and it says how high each thing is.

import { computed, effect, signal, untracked } from "@preact/signals";
import { DisposableStore, Emitter, type Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import { dirname } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import type { Output } from "../../extension-host/protocol/notebooks";
import { fileOfPage, pageOrigin, pagePath } from "../../extension-host/protocol/webviews";
import { errorMessage, webviewPort } from "../../platform/ipc";
import { executeCommand } from "../commands";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { mainLog } from "../output/output";
import { workspaceTrusted } from "../trust/trust";
import { followLink } from "../ui/hover";
import { newToken, Webview } from "../webviews/webview";
import { showPageMenu } from "../webviews/webviewCommands";
import { workspaceFolders } from "../workspace";
import type { Cell } from "./notebookModel";
import type { NotebookView } from "./notebookView";
import pageCss from "../webviews/page.css?raw";
import css from "./outputPage.css?raw";
import program from "./outputProgram.js?raw";
import { formOf, MARKDOWN, renderers, rendererUsed, renderersFor, type Renderer } from "./renderers";

/** The pages of all notebooks have one origin, which is nobody else's. */
const OWNER = "twominal.notebooks";
/** The webview's kind, for the menus of extensions. */
export const PAGE_KIND = "notebook.output";
/** How much goes to the page at once. The rest follows when that is drawn. */
const BATCH = 2_000_000;
/** Places that go at once, if they are not on the screen. */
const BATCH_ZONES = 20;

/** Commands that links in outputs and texts can run, if the workspace is trusted. */
const LINKS = ["cellOutput.enableScrolling", "workbench.action.openLargeOutput", "workbench.action.openSettings", "workbench.extensions.search", "notebook.selectKernel", "jupyter.viewOutput"];

type Item = { id: string; mime: string; renderer?: string; data: Uint8Array; metadata?: unknown; more?: Uint8Array };
/** What the page says. */
type FromPage =
  | { type: "there" }
  | { type: "sizes"; sizes: [string, number][] }
  | { type: "press"; zone: string; extend: boolean; toggle: boolean }
  | { type: "open"; zone: string }
  | { type: "hover"; zone?: string }
  | { type: "typing"; typing: boolean }
  | { type: "reveal"; zone: string; top: number }
  | { type: "message"; renderer: string; message: unknown };

/** What renderers say to their extensions. */
export const rendererMessages = new Emitter<{ view: NotebookView; renderer: string; message: unknown }>();

/** Outputs that are long and scroll on their own, by their ids. */
export const scrollableOutputs = signal<ReadonlySet<string>>(new Set());
/** With that in what the renderer gets. The same object each time, or it would be drawn again. */
const scrolling = new WeakMap<object, { scrollable: true }>();
function metadataOf(output: Output): unknown {
  if (!scrollableOutputs.value.has(output.id)) return output.metadata;
  const key = output.metadata ?? output;
  if (!scrolling.has(key)) scrolling.set(key, { ...output.metadata, scrollable: true });
  return scrolling.get(key);
}

/** The name of the place for a cell's outputs, or for its rendered text. */
export const zoneOf = (cell: Cell): string => `${cell.isCode ? "o" : "t"}${cell.handle}`;

const json = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");
const bytesOf = (text: string) => new TextEncoder().encode(text);

/** If `next` is `before` with more at its end, that. */
export function tailOf(before: Uint8Array, next: Uint8Array): Uint8Array | undefined {
  if (next.length <= before.length || !before.length) return undefined;
  for (let i = 0; i < before.length; i++) if (before[i] !== next[i]) return undefined;
  return next.slice(before.length);
}

/** What the settings say about how outputs look, for renderers and for the page. */
function looks(): { settings: Record<string, unknown>; variables: Record<string, string> } {
  const size = settingValue("notebook.output.fontSize", 0) || settingValue("editor.fontSize", 14);
  const height = settingValue("notebook.output.lineHeight", 0);
  const lines = settingValue("notebook.output.textLineLimit", 30);
  const lineHeight = height === 0 ? Math.round(size * 1.5) : height < 8 ? Math.round(height * size) : height;
  return {
    settings: {
      lineLimit: lines,
      outputScrolling: settingValue("notebook.output.scrolling", false),
      outputWordWrap: settingValue("notebook.output.wordWrap", false),
      linkifyFilePaths: settingValue("notebook.output.linkifyFilePaths", true),
      minimalError: settingValue("notebook.output.minimalErrorRendering", false),
    },
    variables: {
      "--notebook-left": "56px",
      "--notebook-right": "24px",
      "--notebook-output-node-left-padding": "8px",
      "--notebook-output-node-padding": "8px",
      "--notebook-cell-output-font-size": `${size}px`,
      "--notebook-cell-output-line-height": `${lineHeight}px`,
      "--notebook-cell-output-font-family": settingValue<string>("notebook.output.fontFamily", "") || settingValue<string>("editor.fontFamily", "") || "monospace",
      "--notebook-cell-output-max-height": `${lineHeight * lines}px`,
      "--notebook-markup-font-size": `${settingValue("notebook.markup.fontSize", 0) || settingValue("editor.fontSize", 14)}px`,
      "--notebook-markdown-min-height": "20px",
      "--notebook-cell-markup-empty-content": t("Empty Markdown cell. Double-click or press Enter to edit it."),
      "--theme-font-family": "var(--vscode-font-family)",
      "--theme-input-focus-border-color": "var(--vscode-focusBorder)",
    },
  };
}

/** What the page has of a place. */
interface Sent {
  items: readonly Item[];
  hidden: boolean;
}

export class OutputPage {
  private readonly token = newToken();
  readonly webview: Webview;
  private readonly store = new DisposableStore();
  /** How high the places are, as far as the page has said it. */
  readonly heights = new Map<string, number>();
  private readonly sizesEmitter = new Emitter<readonly [string, number][]>();
  readonly onSizes = this.sizesEmitter.event;
  private readonly revealEmitter = new Emitter<{ zone: string; top: number }>();
  /** Something in a place is to be seen. */
  readonly onReveal = this.revealEmitter.event;
  /** The cell whose place the mouse is over. */
  readonly hovered = signal<Cell | undefined>(undefined);
  /** The cursor is in a field of an output. */
  readonly typing = signal(false);
  private readonly sent = new Map<string, Sent>();
  private tops = new Map<string, number>();
  private there = false;
  private frame = 0;
  private origin = "";
  /** The folders that the page can load from. */
  private served: string[] = [];
  /** The cells on the screen go first. */
  nearest: (cell: Cell) => number = () => 0;

  constructor(private readonly view: NotebookView) {
    const { notebook } = view;
    this.webview = new Webview(this.token, OWNER, { scripts: true, forms: true, commands: workspaceTrusted.peek() ? LINKS : LINKS.slice(0, 4), roots: this.roots() }, { retain: true, inPlace: true });
    this.store.add(this.webview);
    this.store.add(this.webview.onMessage((message) => this.hear(message as FromPage)));
    this.store.add(
      this.webview.onLink((href) => {
        const [, command, id] = /^command:(cellOutput\.enableScrolling|workbench\.action\.openLargeOutput)\?(.+)$/.exec(href) ?? [];
        // Those two have an id behind them, and not a list of arguments.
        if (command) return void executeCommand(command, decodeURIComponent(id!));
        if (href.startsWith("command:")) return followLink(href, { enabledCommands: LINKS.filter((one) => this.webview.mayRun(one)) });
        const file = fileOfPage(monaco.Uri.parse(href));
        void executeCommand("vscode.open", file === undefined ? href : monaco.Uri.file(file));
      }),
    );
    this.store.add(this.webview.onMenu((menu) => showPageMenu(this.webview, PAGE_KIND, menu)));
    this.store.add(notebook.onDidChange(() => this.schedule()));
    // Whatever decides what is shown, and how.
    for (const follow of [
      () => void [notebook.cells.value, view.opened.value, view.hiddenOutputs.value, renderers.value, configuration.version.value, scrollableOutputs.value],
      () => void notebook.cells.value.map((cell) => [cell.metadata.value, cell.outputs.value.map((output) => this.formOf(output))]),
    ]) {
      this.store.add({ dispose: effect(() => (follow(), untracked(() => this.schedule()))) });
    }
    const look = computed(() => (void configuration.version.value, JSON.stringify(looks())));
    this.store.add({ dispose: effect(() => void this.webview.post({ type: "settings", ...(JSON.parse(look.value) as object) })) });
    // What may run in the page changes with the trust, and it cannot take back what ran.
    let before = workspaceTrusted.peek();
    this.store.add({
      dispose: effect(() => {
        const trusted = workspaceTrusted.value;
        if (trusted !== before) void this.load();
        before = trusted;
      }),
    });
    // A new renderer is told to the page, or the page starts again if it cannot load from there yet.
    this.store.add({
      dispose: effect(() => {
        const now = renderers.value;
        untracked(() => {
          if (!this.there) return;
          if (now.some(({ file }) => !this.served.includes(dirname(file)))) void this.load();
          else void this.webview.post({ type: "renderers", renderers: now.map(this.addressOf) });
        });
      }),
    });
    void this.load();
  }

  /** Puts the page on the screen, where it starts anew. */
  show(element: HTMLElement): Disposable {
    this.reset();
    return this.webview.show(element, t("Cell outputs"));
  }
  private reset(): void {
    this.there = false;
    this.sent.clear();
  }

  private roots(): string[] {
    const { resource } = this.view.notebook;
    return [...new Set([...renderers.peek().map(({ file }) => dirname(file)), ...workspaceFolders.peek().map(({ path }) => path), ...(resource.scheme === "file" ? [dirname(resource.fsPath)] : [])])];
  }
  private readonly addressOf = ({ id, file, extends: base, messages }: Renderer) => ({ id, address: this.origin + pagePath(this.token, file.replaceAll("\\", "/")).split("/").map(encodeURIComponent).join("/"), extends: base, messages });

  private async load(): Promise<void> {
    this.reset();
    this.served = this.roots();
    try {
      this.origin = pageOrigin(await webviewPort(OWNER));
    } catch (error) {
      mainLog.error(`Cannot show outputs of notebooks: ${errorMessage(error)}`);
      return;
    }
    const { resource } = this.view.notebook;
    const trusted = workspaceTrusted.peek();
    const nonce = newToken();
    const folder = resource.scheme === "file" ? dirname(resource.fsPath) : workspaceFolders.peek()[0]?.path;
    const base = folder === undefined ? "" : `<base href="${this.origin}${pagePath(this.token, folder.replaceAll("\\", "/")).split("/").map(encodeURIComponent).join("/")}/">`;
    const policy = trusted ? "" : `<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${nonce}' ${this.origin}; object-src 'none'">`;
    const start = { renderers: renderers.peek().map(this.addressOf), trusted, ...looks() };
    this.webview.setOptions({ scripts: true, forms: true, commands: trusted ? LINKS : LINKS.slice(0, 4), roots: this.served });
    this.webview.setHtml(`${policy}${base}<style id="_defaultStyles">${pageCss}${css}</style><body><div id="container"></div><script nonce="${nonce}">${program.trim().replace(/;$/, "")}(${json(start)});document.currentScript.remove();</script></body>`);
  }

  // ---- What is in it ----

  private formOf(output: Output) {
    return formOf(output, { order: settingValue<string[]>("notebook.displayOrder", []), trusted: workspaceTrusted.value });
  }
  private itemsOf(cell: Cell): Item[] {
    if (!cell.isCode) {
      const renderer = renderersFor(MARKDOWN)[0];
      return [{ id: zoneOf(cell), mime: MARKDOWN, renderer: renderer?.id, data: bytesOf(cell.model.getValue()), metadata: cell.metadata.peek() }];
    }
    return cell.outputs.peek().map((output): Item => {
      const form = this.formOf(output);
      if (form) return { id: output.id, mime: form.item.mime, renderer: form.renderer?.id, data: form.item.data, metadata: metadataOf(output) };
      const kinds = output.items.map(({ mime }) => mime).join(", ");
      return { id: output.id, mime: "text/plain", data: bytesOf(kinds ? t("There is nothing that can show this output ({0}).", kinds) : t("This output is empty.")), metadata: undefined };
    });
  }
  /** The outputs or the text of the cell are in the page, and not hidden. */
  shows(cell: Cell): boolean {
    return cell.isCode ? cell.outputs.value.length > 0 && !this.view.hiddenOutputs.value.has(cell) : !this.view.opened.value.has(cell);
  }

  private schedule(): void {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.update();
    });
  }
  private update(): void {
    if (!this.there) return;
    const cells = this.view.notebook.cells.peek();
    const zones = new Set(cells.map(zoneOf));
    const gone = [...this.sent.keys()].filter((zone) => !zones.has(zone));
    const hide: string[] = [];
    const changed: { cell: Cell; zone: string; items: Item[]; before: Sent | undefined }[] = [];
    for (const cell of cells) {
      const zone = zoneOf(cell);
      const before = this.sent.get(zone);
      if (!untracked(() => this.shows(cell))) {
        if (!before) continue;
        // One without outputs has no place. A hidden one keeps what it has, and what it has got up to then.
        if (cell.isCode && !cell.outputs.peek().length) gone.push(zone);
        else if (!before.hidden) {
          before.hidden = true;
          hide.push(zone);
        }
        continue;
      }
      const items = untracked(() => this.itemsOf(cell));
      if (before && !before.hidden && sameItems(before.items, items)) continue;
      changed.push({ cell, zone, items, before });
    }
    for (const zone of gone) {
      this.sent.delete(zone);
      this.heights.delete(zone);
    }
    if (gone.length) void this.webview.post({ type: "remove", zones: gone });
    if (hide.length) void this.webview.post({ type: "hide", zones: hide });
    if (!changed.length) return;

    changed.sort((a, b) => this.nearest(a.cell) - this.nearest(b.cell));
    let size = 0;
    let count = 0;
    const show = [];
    for (const { cell, zone, items, before } of changed) {
      if ((size > BATCH || count >= BATCH_ZONES) && this.nearest(cell) > 0) break;
      const next = items.map((item): Item => {
        const old = before?.items.find((one) => one.id === item.id && one.mime === item.mime && one.renderer === item.renderer);
        const more = old && tailOf(old.data, item.data);
        const data = more ? new Uint8Array() : item.data;
        size += (more ?? data).length;
        if (item.renderer !== undefined) rendererUsed(item.renderer);
        return { ...item, data, more };
      });
      count++;
      show.push({ zone, top: this.tops.get(zone) ?? 0, text: !cell.isCode, items: next });
      this.sent.set(zone, { items, hidden: false });
    }
    void this.webview.post({ type: "show", zones: show });
    if (show.length < changed.length) this.schedule();
  }

  /** Where the places are, in the scrolled content. */
  place(tops: Map<string, number>): void {
    const moved = [...tops].filter(([zone, top]) => this.tops.get(zone) !== top && this.sent.has(zone));
    this.tops = tops;
    if (moved.length) void this.webview.post({ type: "place", tops: moved });
  }

  focusOutput(cell: Cell): void {
    this.webview.focus();
    void this.webview.post({ type: "focus", zone: zoneOf(cell) });
  }
  /** What an extension says to its renderer. */
  send(renderer: string, message: unknown): Promise<boolean> {
    return this.webview.post({ type: "message", renderer, message });
  }

  // ---- What it says ----

  private cellOf(zone: string | undefined): Cell | undefined {
    return zone === undefined ? undefined : this.view.notebook.byHandle(Number(zone.slice(1)));
  }
  private hear(data: FromPage): void {
    const { view } = this;
    switch (data.type) {
      case "there":
        this.reset();
        this.there = true;
        this.typing.value = false;
        void this.webview.post({ type: "renderers", renderers: renderers.peek().map(this.addressOf) });
        return this.update();
      case "sizes":
        for (const [zone, height] of data.sizes) if (this.sent.has(zone)) this.heights.set(zone, height);
        return this.sizesEmitter.fire(data.sizes);
      case "press": {
        const cell = this.cellOf(data.zone);
        if (!cell) return;
        if (data.extend) view.extendTo(cell);
        else if (data.toggle) view.toggle(cell);
        else view.focus(cell);
        return;
      }
      case "open": {
        const cell = this.cellOf(data.zone);
        if (!cell) return;
        view.focus(cell, { mode: "edit" });
        return view.takeFocus();
      }
      case "hover":
        this.hovered.value = this.cellOf(data.zone);
        return;
      case "typing":
        this.typing.value = data.typing;
        return;
      case "reveal":
        return this.revealEmitter.fire(data);
      case "message":
        return rendererMessages.fire({ view, renderer: data.renderer, message: data.message });
    }
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.store.dispose();
  }
}

function sameItems(a: readonly Item[], b: readonly Item[]): boolean {
  return a.length === b.length && a.every((item, i) => {
    const other = b[i]!;
    return item.id === other.id && item.mime === other.mime && item.renderer === other.renderer && item.metadata === other.metadata && (item.data === other.data || (item.data.length === other.data.length && item.data.every((byte, k) => byte === other.data[k])));
  });
}
