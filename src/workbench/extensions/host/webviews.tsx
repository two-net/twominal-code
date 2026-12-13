// The pages of extensions in editors and views (webviews, SRS EXT-9). An
// editor of a type that an extension can fill again comes back with the next
// start, and after the extension host was started again.

import { computed, effect, signal, untracked, type ReadonlySignal } from "@preact/signals";
import { DisposableStore } from "../../../base/event";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { ViewState } from "../../../extension-host/protocol/views";
import { fileOfPage, packMessage, unpackMessage, type PanelData, type PanelState, type WebviewOptionsData, type WindowWebviews } from "../../../extension-host/protocol/webviews";
import { monaco } from "../../../editor-core/monaco";
import { errorMessage, webviewPort } from "../../../platform/ipc";
import { executeCommand } from "../../commands";
import { closeEntries } from "../../editor/editorActions";
import { editors, registerEditorType, type CustomInput, type EditorEntry, type EditorGroup } from "../../editor/editors";
import { mainLog } from "../../output/output";
import { scheduleSave, workspaceMemento } from "../../session/session";
import type { ItemIcon } from "../../ui/FileIcon";
import { followLink } from "../../ui/hover";
import { isHidden, paneOf, revealPane, setPaneContent, shownPanes } from "../../views/paneRegistry";
import { newToken, Webview, type WebviewOptions } from "../../webviews/webview";
import { showPageMenu } from "../../webviews/webviewCommands";
import { WebviewView } from "../../webviews/WebviewView";
import { workspaceFolders } from "../../workspace";
import { extensionCatalog } from "../extensionsService";
import { groupFor } from "./editors";
import { iconOf } from "./quickInputs";

const nameOf = (id: string) => extensionCatalog.entry(id)?.name ?? id;
/** It may have been removed or switched off since it opened something. */
const isEnabled = (id: string) => extensionCatalog.enabled.peek().some(({ key }) => key === id.toLowerCase());
const GONE: PanelState = { active: false, visible: false, column: undefined };

/** Without folders of its own, a page has the files of its extension and of the workspace. */
function optionsOf(extension: string, { scripts, forms, commands, roots }: WebviewOptionsData): WebviewOptions {
  const path = extensionCatalog.entry(extension)?.installed.path;
  return { scripts, forms, commands, roots: roots ?? [...(path ? [path] : []), ...workspaceFolders.peek().map((folder) => folder.path)] };
}

/** A page whose links and menu work. `id` is its kind, or its view. */
function makeWebview(token: string, extension: string, id: string, options: WebviewOptionsData, kind: Webview["kind"], state?: unknown): Webview {
  const webview = new Webview(token, extension, optionsOf(extension, options), kind, state);
  webview.onLink((href) => {
    const command = /^command:([^?]+)/.exec(href)?.[1];
    if (command) return webview.mayRun(decodeURIComponent(command)) ? followLink(href, true) : undefined;
    const file = fileOfPage(monaco.Uri.parse(href));
    void executeCommand("vscode.open", file === undefined ? href : monaco.Uri.file(file));
  });
  webview.onMenu((menu) => showPageMenu(webview, id, menu));
  return webview;
}

// ---- In an editor ----

/** What a saved layout has of one. */
interface SavedPanel {
  extension: string;
  data: PanelData;
  options: WebviewOptionsData;
  state: unknown;
}

const EDITOR_TYPE = "webview";
/** The run of the host that fills editors now. */
const current = signal<HostRun | undefined>(undefined);
/** The types that extensions can fill again. */
const serializers = new Map<string, string>();
const panels = new Map<string, PanelInput>();

const placeOf = (input: CustomInput): { group: EditorGroup; entry: EditorEntry; column: number } | undefined => {
  for (const [index, group] of editors.groups.value.entries()) {
    const entry = group.editors.value.find((one) => one.input === input);
    if (entry) return { group, entry, column: index + 1 };
  }
  return undefined;
};

export class PanelInput implements CustomInput {
  readonly kind = "custom";
  readonly single = true;
  readonly type = "WebviewEditor";
  readonly id: string;
  readonly context: Readonly<Record<string, unknown>>;
  readonly webview: Webview;
  private readonly store = new DisposableStore();
  private readonly data: ReturnType<typeof signal<PanelData>>;
  /** Why there is nothing in it. */
  private readonly problem = signal<string | undefined>(undefined);
  private last = "";

  constructor(
    readonly token: string,
    readonly extension: string,
    data: PanelData,
    private options: WebviewOptionsData,
    /** The run that has it. Without one, it is filled when it is seen. */
    private run: HostRun | undefined,
    state?: unknown,
  ) {
    this.id = `webview:${token}`;
    this.data = signal(data);
    this.context = { activeWebviewPanelId: data.viewType };
    this.webview = makeWebview(token, extension, data.viewType, options, data, state);
    this.webview.onMessage((message) => this.run?.host.webviews.onMessage(token, packMessage(message)));
    this.webview.onDidChangeState(scheduleSave);
    panels.set(token, this);
  }

  get viewType(): string {
    return this.data.peek()!.viewType;
  }
  get title(): string {
    return this.data.value!.title;
  }
  get icon(): ItemIcon {
    const { icon } = this.data.value!;
    return icon ? iconOf(icon) : "window";
  }

  /** From when it is in a group on. */
  follow(): void {
    this.store.add({
      dispose: effect(() => {
        const now = this.where();
        const run = current.value;
        untracked(() => {
          if (!this.run) {
            if (run && now.visible) void this.fill(run, now);
            return;
          }
          const text = JSON.stringify(now);
          if (text === this.last) return;
          this.last = text;
          this.run.host.webviews.onPanel(this.token, now);
        });
      }),
    });
  }
  private where(): PanelState {
    const place = placeOf(this);
    if (!place) return GONE;
    const visible = place.group.active.value === place.entry;
    return { visible, active: visible && editors.activeGroup.value === place.group, column: place.column };
  }

  private async fill(run: HostRun, where: PanelState): Promise<void> {
    this.run = run;
    this.problem.value = undefined;
    const data = this.data.peek()!;
    try {
      await run.host.extensions.activateByEvent(`onWebviewPanel:${data.viewType}`);
      await run.host.webviews.restorePanel(this.token, data, this.options, where, this.webview.state);
    } catch (error) {
      if (this.run !== run) return;
      this.problem.value = errorMessage(error);
      mainLog.warn(`Cannot fill the editor '${data.title}' of ${this.extension}: ${errorMessage(error)}`);
    }
  }
  /** The host ended. False if nobody can fill it again. */
  orphan(): boolean {
    this.run = undefined;
    this.last = "";
    return serializers.has(this.viewType);
  }

  change(change: Pick<PanelData, "title" | "icon">): void {
    this.data.value = { ...this.data.peek()!, ...change };
  }
  setOptions(options: WebviewOptionsData): void {
    this.options = options;
    this.webview.setOptions(optionsOf(this.extension, options));
  }
  reveal(column: number | undefined, preserveFocus: boolean): void {
    const place = placeOf(this);
    if (!place) return;
    const group = column === undefined ? place.group : groupFor(column);
    if (group !== place.group) editors.moveEditor(place.group, place.entry, group, { preserveFocus });
    else editors.openInput(this, { group, preserveFocus, preview: false });
  }
  close(): void {
    const place = untracked(() => placeOf(this));
    if (place) void closeEntries(place.group, [place.entry]);
    else this.dispose();
  }

  // ---- For the editor area ----

  render() {
    if (this.problem.value === undefined) return <WebviewView webview={this.webview} />;
    return (
      <div class="editor-placeholder">
        <p>{`This editor of the extension ${nameOf(this.extension)} could not be opened again.`}</p>
        <p>{this.problem.value}</p>
      </div>
    );
  }
  focus(): void {
    this.webview.focus();
  }
  dispose(): void {
    if (!panels.delete(this.token)) return;
    this.store.dispose();
    this.webview.dispose();
    this.run?.host.webviews.onGone(this.token);
  }
  save(): { type: string; data: unknown } | undefined {
    // One that waits can still be filled by who could do it before.
    if (this.run && !serializers.has(this.viewType)) return undefined;
    return { type: EDITOR_TYPE, data: { extension: this.extension, data: this.data.peek()!, options: this.options, state: this.webview.state } satisfies SavedPanel };
  }
}

registerEditorType(EDITOR_TYPE, (saved) => {
  const { extension, data, options, state } = saved as SavedPanel;
  if (!isEnabled(extension)) return undefined;
  const panel = new PanelInput(newToken(), extension, data, options, undefined, state);
  panel.follow();
  return panel;
});

// ---- In a view ----

const STATES_KEY = "webviewViews.state";
const keptStates = () => workspaceMemento.get<Record<string, unknown>>(STATES_KEY) ?? {};

class HostView {
  readonly store = new DisposableStore();
  private readonly state = signal<ViewState>({});
  private readonly webview = signal<Webview | undefined>(undefined);
  private readonly filling = signal(false);

  constructor(
    private readonly run: HostRun,
    private readonly view: string,
    private readonly extension: string,
    private readonly retain: boolean,
    private readonly byToken: Map<string, HostView>,
  ) {
    const field = <K extends keyof ViewState>(name: K): ReadonlySignal<ViewState[K]> => computed(() => this.state.value[name]);
    this.store.add(
      setPaneContent(view, {
        render: () => this.webview.value && <WebviewView key={this.webview.value.token} webview={this.webview.value} />,
        title: field("title"),
        description: field("description"),
        badge: field("badge"),
        busy: this.filling,
        focus: () => this.webview.peek()?.focus(),
      }),
    );
    let visible = false;
    this.store.add({
      dispose: effect(() => {
        const now = shownPanes.value.has(view);
        const pane = paneOf(view);
        const hidden = !!pane && isHidden(pane);
        untracked(() => {
          const webview = this.webview.peek();
          // The user took the view away, not only its container.
          if (hidden && webview) this.end();
          else if (now && !webview) void this.fill();
          else if (now !== visible && webview) run.host.webviews.onVisible(webview.token, now);
          visible = now;
        });
      }),
    });
    this.store.add({ dispose: () => this.end() });
  }

  private async fill(): Promise<void> {
    const { run, view } = this;
    const webview = makeWebview(newToken(), this.extension, view, { scripts: false, forms: false, commands: false }, { retain: this.retain }, keptStates()[view]);
    const { token } = webview;
    webview.onMessage((message) => run.host.webviews.onMessage(token, packMessage(message)));
    webview.onDidChangeState((state) => workspaceMemento.set(STATES_KEY, { ...keptStates(), [view]: state }));
    this.byToken.set(token, this);
    this.webview.value = webview;
    this.filling.value = true;
    try {
      await run.host.webviews.resolveView(view, token, webview.state);
    } catch (error) {
      mainLog.warn(`Cannot fill the view ${view} of ${this.extension}: ${errorMessage(error)}`);
    }
    if (this.webview.peek() === webview) this.filling.value = false;
  }

  private end(): void {
    const webview = this.webview.peek();
    if (!webview) return;
    this.webview.value = undefined;
    this.filling.value = false;
    this.state.value = {};
    this.byToken.delete(webview.token);
    webview.dispose();
    this.run.host.webviews.onGone(webview.token);
  }

  setState(state: ViewState): void {
    this.state.value = state;
  }
  setOptions(options: WebviewOptionsData): void {
    this.webview.peek()?.setOptions(optionsOf(this.extension, options));
  }
  get page(): Webview | undefined {
    return this.webview.peek();
  }
  reveal(preserveFocus: boolean): void {
    revealPane(this.view, !preserveFocus);
  }
}

// ---- For the host ----

export function webviewServices(run: HostRun): WindowWebviews {
  const views = new Map<string, HostView>();
  const byToken = new Map<string, HostView>();
  const pageOf = (token: string) => panels.get(token)?.webview ?? byToken.get(token)?.page;
  const removeView = (view: string) => {
    views.get(view)?.store.dispose();
    views.delete(view);
  };
  run.store.add({
    dispose: () => {
      if (current.peek() === run) current.value = undefined;
      [...views.keys()].forEach(removeView);
      for (const panel of [...panels.values()]) if (!panel.orphan()) panel.close();
      serializers.clear();
    },
  });
  return {
    port: webviewPort,
    onPanel: (token, extension, data, options, { column, preserveFocus }) => {
      const panel = new PanelInput(token, extension, data, options, run);
      editors.openInput(panel, { group: groupFor(column), preserveFocus, preview: false });
      panel.follow();
    },
    onPanelChanged: (token, change) => panels.get(token)?.change(change),
    onReveal: (token, column, preserveFocus) => panels.get(token)?.reveal(column, preserveFocus),
    onClose: (token) => panels.get(token)?.close(),
    onHtml: (token, html) => pageOf(token)?.setHtml(html),
    onOptions: (token, options) => (panels.get(token) ?? byToken.get(token))?.setOptions(options),
    post: async (token, message) => (await pageOf(token)?.post(unpackMessage(message))) ?? false,
    onSerializer: (viewType, extension) => void serializers.set(viewType, extension),
    onSerializerGone: (viewType) => void serializers.delete(viewType),
    onViewProvider: (view, extension, retain) => {
      removeView(view);
      views.set(view, new HostView(run, view, extension, retain, byToken));
      if (!paneOf(view)) mainLog.warn(`An extension fills the view ${view}, which no manifest has.`);
    },
    onViewProviderGone: removeView,
    onViewState: (token, state) => byToken.get(token)?.setState(state),
    onShowView: (token, preserveFocus) => byToken.get(token)?.reveal(preserveFocus),
  };
}

/** The host runs and knows what is open: editors that wait are filled. */
export function followWebviews(run: HostRun): void {
  for (const panel of [...panels.values()]) if (!isEnabled(panel.extension)) panel.close();
  current.value = run;
}
