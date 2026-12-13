// vscode.window: messages, dialogs, progress, the status bar and output
// (SRS EXT-6). Editors and quick inputs have files of their own.

import { format } from "node:util";
import type * as vscode from "vscode";
import type { HostServices, ProgressPlace, StatusBarData } from "../../protocol/services";
import { fromMarkdown } from "../convert";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { ThemeColor } from "./basics";
import type { Editors } from "./editors";
import { ColorThemeKind, LogLevel, ProgressLocation, StatusBarAlignment } from "./enums";
import { CancellationTokenSource, Disposable, EventEmitter } from "./events";
import { extend, observed, soon } from "./observed";
import type { Links } from "./links";
import type { QuickInputs } from "./quickInput";
import type { Trees } from "./trees";
import { unfinished } from "./unfinished";
import type { CustomEditors } from "./customEditors";
import type { Terminals } from "./terminals";
import type { Webviews } from "./webviews";
import type { Workspace } from "./workspace";

type Window = typeof vscode.window;
type Severity = "info" | "warning" | "error";

const isItem = (value: unknown): value is vscode.MessageItem => typeof value === "object" && value !== null && typeof (value as vscode.MessageItem).title === "string";

const BACKGROUNDS: Record<string, "warning" | "error"> = { "statusBarItem.warningBackground": "warning", "statusBarItem.errorBackground": "error" };
const LEVELS = { trace: LogLevel.Trace, debug: LogLevel.Debug, info: LogLevel.Info, warn: LogLevel.Warning, error: LogLevel.Error } as const;

/** As in VS Code's logs: the local time, and the level. */
function logLine(level: keyof typeof LEVELS, message: unknown, args: unknown[]): string {
  const now = new Date();
  const time = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().replace("T", " ").slice(0, -1);
  const text = message instanceof Error ? (message.stack ?? String(message)) : String(message);
  return `${time} [${level === "warn" ? "warning" : level}] ${args.length ? format(text, ...args) : text}\n`;
}

export class WindowPart {
  private nextId = 0;
  private state: vscode.WindowState = { focused: true, active: true };
  private theme: vscode.ColorTheme = { kind: ColorThemeKind.Dark };
  private readonly stateChanged = new EventEmitter<vscode.WindowState>();
  private readonly themeChanged = new EventEmitter<vscode.ColorTheme>();
  private readonly running = new Map<number, CancellationTokenSource>();

  constructor(
    private readonly host: Host,
    private readonly editors: Editors,
    private readonly inputs: QuickInputs,
    private readonly workspace: Workspace,
    private readonly trees: Trees,
    private readonly webviews: Webviews,
    private readonly customEditors: CustomEditors,
    private readonly terminals: Terminals,
    private readonly links: Links,
  ) {}

  readonly service: HostServices["window"] = {
    onState: (state) => this.stateChanged.fire((this.state = Object.freeze(state))),
    onTheme: (kind) => {
      if (kind !== this.theme.kind) this.themeChanged.fire((this.theme = Object.freeze({ kind })));
    },
  };
  readonly progressService: HostServices["progress"] = { onCancel: (id) => this.running.get(id)?.cancel() };

  private async message(extension: Extension, severity: Severity, text: string, rest: unknown[]): Promise<unknown> {
    const [first] = rest;
    const withOptions = typeof first === "object" && first !== null && !isItem(first);
    const options = (withOptions ? first : {}) as vscode.MessageOptions;
    const items = (withOptions ? rest.slice(1) : rest).filter((item) => typeof item === "string" || isItem(item));
    const close = items.findIndex((item) => isItem(item) && item.isCloseAffordance);
    const chosen = await this.host.window.messages.show(
      severity,
      String(text),
      { modal: !!options.modal, detail: options.detail, extension: extension.id, close: close < 0 ? undefined : close },
      items.map((item) => (isItem(item) ? item.title : (item as string))),
    );
    return chosen === undefined ? undefined : items[chosen];
  }

  async withProgress<R>(extension: Extension, options: vscode.ProgressOptions, task: (progress: vscode.Progress<{ message?: string; increment?: number }>, token: vscode.CancellationToken) => Thenable<R>): Promise<R> {
    const id = ++this.nextId;
    const { progress } = this.host.window;
    const { location } = options;
    const place: ProgressPlace = typeof location === "object" ? { view: location.viewId } : location === ProgressLocation.Notification ? "notification" : location === ProgressLocation.SourceControl ? "scm" : "window";
    const source = new CancellationTokenSource();
    this.running.set(id, source);
    progress.onStart(id, { place, title: options.title, cancellable: place === "notification" && !!options.cancellable, extension: extension.id });
    try {
      return await extension.run(() => task({ report: ({ message, increment }) => this.running.has(id) && progress.onReport(id, { message, increment }) }, source.token));
    } finally {
      this.running.delete(id);
      progress.onEnd(id);
      source.dispose();
    }
  }

  private statusMessage(text: string, until?: number | PromiseLike<unknown>): Disposable {
    const id = ++this.nextId;
    const { messages } = this.host.window;
    messages.onStatus(id, text);
    const gone = new Disposable(() => messages.onStatus(id, undefined));
    if (typeof until === "number") setTimeout(() => gone.dispose(), until).unref();
    else if (until) void Promise.resolve(until).then(() => gone.dispose(), () => gone.dispose());
    return gone;
  }

  private statusItem(extension: Extension, ...args: unknown[]): vscode.StatusBarItem {
    const [given, alignment, priority] = (typeof args[0] === "string" ? args : [undefined, ...args]) as [string | undefined, vscode.StatusBarAlignment | undefined, number | undefined];
    // Two items of one extension may have the same id in what they ask for, not in the window.
    const key = given === undefined ? `${extension.key}.${++this.nextId}` : `${extension.key}.${given}`;
    const { statusBar } = this.host.window;
    let visible = false;
    const fields = {
      name: undefined as string | undefined,
      text: "",
      tooltip: undefined as string | vscode.MarkdownString | undefined,
      color: undefined as string | vscode.ThemeColor | undefined,
      backgroundColor: undefined as vscode.ThemeColor | undefined,
      command: undefined as string | vscode.Command | undefined,
      accessibilityInformation: undefined as vscode.AccessibilityInformation | undefined,
    };
    const data = (): StatusBarData => {
      const { name, text, tooltip, color, backgroundColor, command, accessibilityInformation } = fields;
      return {
        name: name ?? extension.manifest.displayName ?? extension.id,
        text: String(text ?? ""),
        tooltip: typeof tooltip === "object" && tooltip !== null ? fromMarkdown(tooltip) : (tooltip ?? undefined),
        color: color instanceof ThemeColor ? { id: color.id } : (color as string | undefined),
        background: backgroundColor && BACKGROUNDS[backgroundColor.id],
        command: typeof command === "string" ? { id: command } : command && { id: command.command, args: command.arguments },
        alignment: alignment === StatusBarAlignment.Right ? "right" : "left",
        priority,
        label: accessibilityInformation?.label,
      };
    };
    const update = soon(() => visible && statusBar.onItem(key, data()));
    const hide = () => {
      if (!visible) return;
      visible = false;
      statusBar.onRemove(key);
    };
    return extend(observed(fields, update), {
      id: given ?? extension.id,
      alignment: alignment ?? StatusBarAlignment.Left,
      priority,
      show: () => {
        visible = true;
        update();
      },
      hide,
      dispose: hide,
    });
  }

  private outputChannel(extension: Extension, name: string, kind?: string | { log: true }): vscode.OutputChannel | vscode.LogOutputChannel {
    if (typeof name !== "string" || !name.trim()) throw new Error("illegal argument `name`. must not be falsy");
    const id = `${extension.key}.${++this.nextId}`;
    const { output } = this.host.window;
    output.onCreate(id, name);
    let disposed = false;
    const open = () => {
      if (disposed) throw new Error("Channel has been closed");
    };
    const append = (text: string) => {
      open();
      output.onAppend(id, text);
    };
    const channel: vscode.OutputChannel = {
      name,
      append: (value) => append(String(value)),
      appendLine: (value) => append(`${value}\n`),
      replace: (value) => (open(), output.onReplace(id, String(value))),
      clear: () => (open(), output.onClear(id)),
      show: (column?: unknown, preserveFocus?: boolean) => (open(), output.onShow(id, !!(typeof column === "boolean" ? column : preserveFocus))),
      hide: () => (open(), output.onHide(id)),
      dispose: () => {
        if (!disposed) output.onDispose(id);
        disposed = true;
      },
    };
    if (typeof kind !== "object" || !kind?.log) return Object.freeze(channel);
    const logLevel: LogLevel = LogLevel.Info;
    const write =
      (level: keyof typeof LEVELS) =>
      (message: unknown, ...args: unknown[]) => {
        // What an extension logs while it ends is of no use to anybody, and no reason to fail.
        if (!disposed && LEVELS[level] >= logLevel) output.onAppend(id, logLine(level, message, args));
      };
    const changed = new EventEmitter<LogLevel>();
    return Object.freeze<vscode.LogOutputChannel>({
      ...channel,
      append: (value) => write("info")(value),
      appendLine: (value) => write("info")(value),
      logLevel,
      onDidChangeLogLevel: extension.event(changed.event),
      trace: write("trace"),
      debug: write("debug"),
      info: write("info"),
      warn: write("warn"),
      error: write("error"),
    });
  }

  api(extension: Extension): Window {
    const part = this;
    const { editors, inputs } = this;
    const { messages } = this.host.window;
    const message = (severity: Severity) => (text: string, ...rest: unknown[]) => this.message(extension, severity, text, rest);
    const done = extend(this.terminals.api(extension), {
      tabGroups: editors.tabs.api(extension),
      get activeTextEditor() {
        return editors.active;
      },
      get visibleTextEditors() {
        return editors.visible;
      },
      onDidChangeActiveTextEditor: extension.event(editors.activeChanged.event),
      onDidChangeVisibleTextEditors: extension.event(editors.visibleChanged.event),
      onDidChangeTextEditorSelection: extension.event(editors.selectionChanged.event),
      onDidChangeTextEditorVisibleRanges: extension.event(editors.rangesChanged.event),
      onDidChangeTextEditorOptions: extension.event(editors.optionsChanged.event),
      onDidChangeTextEditorViewColumn: extension.event(editors.columnChanged.event),
      // These are still to come, but many extensions look at them when they start.
      visibleNotebookEditors: [],
      activeNotebookEditor: undefined,
      get state() {
        return part.state;
      },
      onDidChangeWindowState: extension.event(this.stateChanged.event),
      get activeColorTheme() {
        return part.theme;
      },
      onDidChangeActiveColorTheme: extension.event(this.themeChanged.event),
      showTextDocument: (what: vscode.TextDocument | vscode.Uri, column?: number | vscode.TextDocumentShowOptions, preserveFocus?: boolean) => editors.show(what, column, preserveFocus),
      createTextEditorDecorationType: (options: vscode.DecorationRenderOptions) => editors.createDecorationType(extension, options),
      showInformationMessage: message("info") as Window["showInformationMessage"],
      showWarningMessage: message("warning") as Window["showWarningMessage"],
      showErrorMessage: message("error") as Window["showErrorMessage"],
      showQuickPick: ((items: unknown, options?: vscode.QuickPickOptions, token?: vscode.CancellationToken) => inputs.showQuickPick(extension, items, options, token)) as Window["showQuickPick"],
      showInputBox: (options?: vscode.InputBoxOptions, token?: vscode.CancellationToken) => inputs.showInputBox(extension, options, token),
      createQuickPick: () => inputs.createQuickPick(extension),
      createInputBox: () => inputs.createInputBox(extension),
      showWorkspaceFolderPick: async (options: vscode.WorkspaceFolderPickOptions = {}) => {
        const folders = this.workspace.folders;
        if (!folders.length) throw new Error("No workspace folders are open.");
        const items = folders.map((folder) => ({ label: folder.name, description: folder.uri.fsPath, folder }));
        const chosen = (await inputs.showQuickPick(extension, items, { placeHolder: options.placeHolder ?? "Select workspace folder", ignoreFocusOut: options.ignoreFocusOut })) as (typeof items)[number] | undefined;
        return chosen?.folder;
      },
      showOpenDialog: async (options: vscode.OpenDialogOptions = {}) =>
        (await messages.open({ uri: options.defaultUri, label: options.openLabel, files: options.canSelectFiles ?? !options.canSelectFolders, folders: !!options.canSelectFolders, many: !!options.canSelectMany, filters: options.filters, title: options.title })) as vscode.Uri[] | undefined,
      showSaveDialog: async (options: vscode.SaveDialogOptions = {}) => (await messages.save({ uri: options.defaultUri, label: options.saveLabel, filters: options.filters, title: options.title })) as vscode.Uri | undefined,
      createOutputChannel: ((name: string, kind?: string | { log: true }) => this.outputChannel(extension, name, kind)) as Window["createOutputChannel"],
      setStatusBarMessage: (text: string, until?: number | Thenable<unknown>) => this.statusMessage(text, until),
      createStatusBarItem: ((...args: unknown[]) => this.statusItem(extension, ...args)) as Window["createStatusBarItem"],
      withProgress: <R>(options: vscode.ProgressOptions, task: Parameters<typeof vscode.window.withProgress<R>>[1]) => this.withProgress(extension, options, task),
      withScmProgress: <R>(task: (progress: vscode.Progress<number>) => Thenable<R>) => this.withProgress(extension, { location: ProgressLocation.SourceControl }, () => task({ report: () => undefined })),
      createTreeView: <T>(view: string, options: vscode.TreeViewOptions<T>) => this.trees.create(extension, view, options),
      registerTreeDataProvider: <T>(view: string, provider: vscode.TreeDataProvider<T>) => this.trees.register(extension, view, provider),
      createWebviewPanel: (viewType, title, show, options) => this.webviews.create(extension, viewType, title, show, options),
      registerWebviewPanelSerializer: (viewType, serializer) => this.webviews.registerSerializer(extension, viewType, serializer),
      registerCustomEditorProvider: (viewType, provider, options) => this.customEditors.register(extension, viewType, provider, options),
      registerWebviewViewProvider: (view, provider, options) => this.webviews.registerProvider(extension, view, provider, options),
      registerUriHandler: (handler: vscode.UriHandler) => this.links.register(extension, handler),
      registerFileDecorationProvider: (provider: vscode.FileDecorationProvider) => this.workspace.files.registerDecorations(extension, provider),
    } satisfies Partial<Window>);
    return unfinished<Window>("window", done);
  }
}
