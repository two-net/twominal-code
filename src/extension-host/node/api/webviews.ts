// Pages that extensions draw (webviews, SRS EXT-9). The window shows them in
// an editor or in a view. The page itself runs there, in a frame that can
// reach nothing but its extension, by messages.

import { randomBytes } from "node:crypto";
import type * as vscode from "vscode";
import { packMessage, pageOrigin, pagePath, unpackMessage, type HostWebviews, type PanelData, type PanelState, type WebviewOptionsData } from "../../protocol/webviews";
import { fromIcon, tokenFor } from "../convert";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { isUri, Uri } from "./basics";
import { ViewColumn } from "./enums";
import { Disposable, EventEmitter } from "./events";
import { extend, observed, soon } from "./observed";
import { viewState } from "./trees";

const newToken = () => randomBytes(16).toString("hex");

function optionsData({ enableScripts = false, enableForms = enableScripts, enableCommandUris = false, localResourceRoots }: vscode.WebviewOptions): WebviewOptionsData {
  return {
    scripts: !!enableScripts,
    forms: !!enableForms,
    commands: Array.isArray(enableCommandUris) ? enableCommandUris.map(String) : !!enableCommandUris,
    roots: Array.isArray(localResourceRoots) ? localResourceRoots.filter((uri) => isUri(uri) && uri.scheme === "file").map(({ fsPath }) => fsPath) : undefined,
  };
}
export const optionsOf = ({ scripts, forms, commands, roots }: WebviewOptionsData): vscode.WebviewOptions => ({ enableScripts: scripts, enableForms: forms, enableCommandUris: commands, ...(roots && { localResourceRoots: roots.map((path) => Uri.file(path)) }) });

/** One page, wherever it is shown. */
class Page {
  readonly messages = new EventEmitter<unknown>();
  readonly webview: vscode.Webview;
  private html = "";
  private disposed = false;

  constructor(
    readonly token: string,
    readonly extension: Extension,
    host: Host,
    private options: vscode.WebviewOptions,
  ) {
    const page = this;
    const port = extension.pagePort;
    if (port === undefined) throw new Error(`Webviews cannot be used before the extension '${extension.id}' is activated.`);
    const { webviews } = host.window;
    this.webview = {
      get options() {
        page.check();
        return page.options;
      },
      set options(options) {
        page.check();
        page.options = options ?? {};
        webviews.onOptions(token, optionsData(page.options));
      },
      get html() {
        page.check();
        return page.html;
      },
      set html(html) {
        page.check();
        if (page.html === String(html)) return;
        page.html = String(html);
        webviews.onHtml(token, page.html);
      },
      onDidReceiveMessage: extension.event(this.messages.event),
      postMessage: async (message) => !page.disposed && webviews.post(token, packMessage(message)),
      asWebviewUri: (resource) => {
        if (resource.scheme !== "file") return resource;
        return Uri.parse(pageOrigin(port)).with({ path: pagePath(token, (resource.authority ? `//${resource.authority}` : "") + resource.path), query: resource.query, fragment: resource.fragment });
      },
      cspSource: pageOrigin(port),
    };
  }

  check(): void {
    if (this.disposed) throw new Error("Webview is disposed");
  }
  dispose(): void {
    this.disposed = true;
    this.messages.dispose();
  }
}

/** A page in an editor of its own. */
export class Panel {
  readonly page: Page;
  readonly panel: vscode.WebviewPanel;
  private readonly changed = new EventEmitter<vscode.WebviewPanelOnDidChangeViewStateEvent>();
  private readonly gone = new EventEmitter<void>();
  private disposed = false;

  constructor(
    token: string,
    extension: Extension,
    host: Host,
    private readonly owner: Webviews,
    data: PanelData,
    options: vscode.WebviewOptions,
    private state: PanelState,
  ) {
    this.page = new Page(token, extension, host, options);
    const one = this;
    const { webviews } = host.window;
    const fields = { title: data.title, iconPath: undefined as vscode.WebviewPanel["iconPath"] };
    const update = soon(() => !one.disposed && webviews.onPanelChanged(token, { title: String(fields.title ?? ""), icon: fromIcon(extension, fields.iconPath) }));
    const { webview } = this.page;
    this.panel = extend(observed(fields, update), {
      viewType: data.viewType,
      options: { enableFindWidget: data.find, retainContextWhenHidden: data.retain },
      get webview() {
        one.page.check();
        return webview;
      },
      get active() {
        return one.state.active;
      },
      get visible() {
        return one.state.visible;
      },
      get viewColumn() {
        return one.state.column;
      },
      onDidChangeViewState: extension.event(this.changed.event),
      onDidDispose: extension.event(this.gone.event),
      reveal: (column?: vscode.ViewColumn, preserveFocus?: boolean) => {
        one.page.check();
        webviews.onReveal(token, column, !!preserveFocus);
      },
      dispose: () => {
        if (one.end()) webviews.onClose(token);
      },
    }) as vscode.WebviewPanel;
  }

  update(state: PanelState): void {
    const { active, visible, column } = this.state;
    this.state = state;
    if (active !== state.active || visible !== state.visible || column !== state.column) this.changed.fire({ webviewPanel: this.panel });
  }

  get isGone(): boolean {
    return this.disposed;
  }

  /** It is closed. False if it was before. */
  end(): boolean {
    if (this.disposed) return false;
    this.disposed = true;
    this.state = { active: false, visible: false, column: undefined };
    this.owner.forget(this.page.token);
    this.gone.fire();
    this.page.dispose();
    return true;
  }
}

interface ShownView {
  page: Page;
  visible(now: boolean): void;
  end(): void;
}

export class Webviews {
  private readonly panels = new Map<string, Panel>();
  private readonly views = new Map<string, ShownView>();
  private readonly serializers = new Map<string, { extension: Extension; serializer: vscode.WebviewPanelSerializer }>();
  private readonly providers = new Map<string, { extension: Extension; provider: vscode.WebviewViewProvider }>();

  constructor(private readonly host: Host) {}

  readonly service: HostWebviews = {
    onMessage: (token, message) => (this.panels.get(token) ?? this.views.get(token))?.page.messages.fire(unpackMessage(message)),
    onPanel: (token, state) => this.panels.get(token)?.update(state),
    onVisible: (token, visible) => this.views.get(token)?.visible(visible),
    onGone: (token) => {
      this.panels.get(token)?.end();
      this.views.get(token)?.end();
    },
    restorePanel: async (token, data, options, state, kept) => {
      const found = this.serializers.get(data.viewType);
      if (!found) throw new Error(`No extension can bring back the editor '${data.viewType}'.`);
      const { extension, serializer } = found;
      const { panel } = this.add(token, extension, data, optionsOf(options), state);
      await extension.run(() => serializer.deserializeWebviewPanel(panel, kept));
    },
    resolveView: async (view, token, kept, cancel) => {
      const found = this.providers.get(view);
      if (!found) throw new Error(`No extension fills the view '${view}'.`);
      await this.resolve(view, token, found.extension, found.provider, kept, tokenFor(cancel));
    },
  };

  /** An editor with a page, by whoever makes it. */
  add(token: string, extension: Extension, data: PanelData, options: vscode.WebviewOptions, state: PanelState): Panel {
    const panel = new Panel(token, extension, this.host, this, data, options, state);
    this.panels.set(token, panel);
    return panel;
  }
  forget(token: string): void {
    this.panels.delete(token);
    this.views.delete(token);
  }

  create(extension: Extension, viewType: string, title: string, show: vscode.ViewColumn | { viewColumn: vscode.ViewColumn; preserveFocus?: boolean }, options: vscode.WebviewPanelOptions & vscode.WebviewOptions = {}): vscode.WebviewPanel {
    const { viewColumn: column = ViewColumn.Active, preserveFocus = false } = typeof show === "object" && show !== null ? show : { viewColumn: show };
    const token = newToken();
    const data: PanelData = { viewType: String(viewType), title: String(title), retain: !!options.retainContextWhenHidden, find: !!options.enableFindWidget };
    const { panel } = this.add(token, extension, data, options, { active: true, visible: true, column: column > 0 ? column : undefined });
    this.host.window.webviews.onPanel(token, extension.id, data, optionsData(options), { column, preserveFocus });
    return panel;
  }

  registerSerializer(extension: Extension, viewType: string, serializer: vscode.WebviewPanelSerializer): Disposable {
    if (this.serializers.has(viewType)) throw new Error(`Serializer for '${viewType}' already registered`);
    const entry = { extension, serializer };
    this.serializers.set(viewType, entry);
    const { webviews } = this.host.window;
    webviews.onSerializer(viewType, extension.id);
    return new Disposable(() => {
      if (this.serializers.get(viewType) !== entry) return;
      this.serializers.delete(viewType);
      webviews.onSerializerGone(viewType);
    });
  }

  registerProvider(extension: Extension, view: string, provider: vscode.WebviewViewProvider, options?: { webviewOptions?: { retainContextWhenHidden?: boolean } }): Disposable {
    if (this.providers.has(view)) throw new Error(`View provider for '${view}' already registered`);
    const entry = { extension, provider };
    this.providers.set(view, entry);
    const { webviews } = this.host.window;
    webviews.onViewProvider(view, extension.id, !!options?.webviewOptions?.retainContextWhenHidden);
    return new Disposable(() => {
      if (this.providers.get(view) !== entry) return;
      this.providers.delete(view);
      webviews.onViewProviderGone(view);
    });
  }

  private async resolve(view: string, token: string, extension: Extension, provider: vscode.WebviewViewProvider, kept: unknown, cancel: vscode.CancellationToken): Promise<void> {
    const page = new Page(token, extension, this.host, {});
    const { webviews } = this.host.window;
    const gone = new EventEmitter<void>();
    const visibility = new EventEmitter<void>();
    let visible = true;
    let ended = false;
    const fields = { title: undefined as string | undefined, description: undefined as string | undefined, badge: undefined as vscode.ViewBadge | undefined };
    const update = soon(() => !ended && webviews.onViewState(token, viewState(fields)));
    const object = extend(observed(fields, update), {
      viewType: view,
      get webview() {
        page.check();
        return page.webview;
      },
      get visible() {
        return visible;
      },
      onDidDispose: extension.event(gone.event),
      onDidChangeVisibility: extension.event(visibility.event),
      show: (preserveFocus?: boolean) => {
        page.check();
        webviews.onShowView(token, !!preserveFocus);
      },
    }) as vscode.WebviewView;
    this.views.set(token, {
      page,
      visible: (now) => {
        if (now === visible) return;
        visible = now;
        visibility.fire();
      },
      end: () => {
        if (ended) return;
        ended = true;
        visible = false;
        this.forget(token);
        gone.fire();
        page.dispose();
      },
    });
    await extension.run(() => provider.resolveWebviewView(object, { state: kept }, cancel));
  }
}
