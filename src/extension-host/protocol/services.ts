// What the window and the extension host offer each other (SRS ARC-2). Only
// types: the window's side is in src/workbench/extensions/host, the host's in
// node/.
//
// What extensions pass to commands can be anything, so addresses, positions
// and ranges in it go through `SharedTypes`. Where this file says what is
// sent, ranges are plain numbers.

import type { HostLanguages, WindowLanguages } from "./languages";
import type { Token } from "./rpc";
import type { HostTrees, WindowTrees } from "./views";
import type { HostCustomEditors, WindowCustomEditors } from "./customEditors";
import type { HostDebug, WindowDebug } from "./debug";
import type { HostNotebooks, NotebookEditEntry, WindowNotebooks } from "./notebooks";
import type { HostAccounts, HostLinks, WindowAccounts } from "./accounts";
import type { HostAi, WindowAi } from "./ai";
import type { HostScm, WindowScm } from "./scm";
import type { HostTests, WindowTests } from "./tests";
import type { HostComments, WindowComments } from "./comments";
import type { HostTimelines, WindowTimelines } from "./timeline";
import type { HostTasks, WindowTasks } from "./tasks";
import type { EnvironmentData, HostTerminals, WindowTerminals } from "./terminals";
import type { HostWebviews, WindowWebviews } from "./webviews";

/** One extension, as the window found it. */
export interface ExtensionData {
  /** As its author wrote it: publisher.name. */
  id: string;
  path: string;
  builtin: boolean;
  /** The manifest with its texts put in, for `Extension.packageJSON`. */
  manifest: Readonly<Record<string, unknown>>;
}

export interface FolderData {
  uri: UriLike;
  name: string;
}

/** What an extension does for an agent, by the number that the window gave with it (`HostAi`). Edits say it. */
export type AgentWork = number;

/** An address. Each side has the class of its own package. */
export interface UriLike {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
  readonly query: string;
  readonly fragment: string;
  readonly fsPath: string;
  toString(skipEncoding?: boolean): string;
}

/** Counted from zero, as in the API: start line, start character, end line, end character. */
export type RangeData = readonly [number, number, number, number];
/** Likewise: where a selection starts, and where its cursor is. */
export type SelectionData = RangeData;

export interface InitData {
  app: {
    name: string;
    version: string;
    uriScheme: string;
    language: string;
    sessionId: string;
    /** Made up at random when the app first started; says nothing about the computer. */
    machineId: string;
    /** The window's name, for links that lead back to it. */
    windowId: string;
  };
  extensions: readonly ExtensionData[];
  workspace: {
    /** None without a folder. Names what is kept for the workspace. */
    id?: string;
    name?: string;
    /** The `.code-workspace` file. */
    file?: UriLike;
    folders: readonly FolderData[];
    trusted: boolean;
  };
  /** The shell that terminals start with. */
  shell: string;
  /** What extensions changed in the environment of terminals before, by their ids in lower case. */
  environment: Record<string, EnvironmentData>;
  paths: {
    /** Holds `extension-state/` and `extension-storage/`. */
    data: string;
    /** Likewise, for the workspace. */
    workspaceData?: string;
    logs: string;
  };
}

/** What an extension has done so far, for Running Extensions. */
export interface ExtensionStats {
  id: string;
  /** What started it: an activation event, or another extension's id. */
  reason: string;
  state: "activating" | "active" | "failed";
  /** Milliseconds: reading its program, and its `activate()` until that was done. */
  loadTime: number;
  activateTime: number;
  /** Milliseconds it kept the host busy, all in all and at most at once. */
  busyTime: number;
  longest: number;
  error?: string;
}

export type LogLevelName = "trace" | "debug" | "info" | "warn" | "error";

// ---- Documents and editors ----

export interface DocumentData {
  uri: UriLike;
  language: string;
  version: number;
  eol: string;
  lines: string[];
  dirty: boolean;
  encoding: string;
}

export interface ContentChange {
  range: RangeData;
  offset: number;
  length: number;
  text: string;
}

export interface TextEditData {
  range: RangeData;
  text: string;
  /** What lines are to end with, if that is to be changed. */
  eol?: string;
}

/** What an extension wants done to files, in its order. */
export type EditData =
  | { kind: "text"; uri: UriLike; range: RangeData; text: string; eol?: string; metadata?: EditMetadata }
  | { kind: "snippet"; uri: UriLike; range: RangeData; snippet: string; keepWhitespace?: boolean; metadata?: EditMetadata }
  | { kind: "file"; from?: UriLike; to?: UriLike; options: { overwrite?: boolean; ignoreIfExists?: boolean; ignoreIfNotExists?: boolean; recursive?: boolean; contents?: Uint8Array }; metadata?: EditMetadata }
  | NotebookEditEntry;
export interface EditMetadata {
  needsConfirmation: boolean;
  label: string;
  description?: string;
}

export interface EditorOptionsData {
  tabSize: number;
  /** Undefined: as `tabSize`. */
  indentSize?: number;
  insertSpaces: boolean;
  cursorStyle: number;
  lineNumbers: number;
}

export interface EditorData {
  id: string;
  uri: UriLike;
  selections: SelectionData[];
  visibleRanges: RangeData[];
  options: EditorOptionsData;
  column?: number;
}

export type TabInputData =
  | { kind: "text"; uri: UriLike }
  | { kind: "diff"; original: UriLike; modified: UriLike }
  | { kind: "custom"; uri: UriLike; viewType: string }
  | { kind: "webview"; viewType: string }
  | { kind: "notebook"; uri: UriLike; type: string }
  | { kind: "notebookDiff"; original: UriLike; modified: UriLike; type: string }
  | { kind: "terminal" }
  | { kind: "other" };
export interface TabData {
  id: string;
  label: string;
  input: TabInputData;
  dirty: boolean;
  pinned: boolean;
  preview: boolean;
}
export interface TabGroupData {
  id: number;
  column: number;
  active: boolean;
  activeTab?: string;
  tabs: TabData[];
}

/** A decoration type, in the words of the API; colours of the theme are marked values. */
export type DecorationTypeData = Record<string, unknown>;
export interface DecorationData {
  range: RangeData;
  hover?: MarkdownData[];
  options?: Record<string, unknown>;
}

export interface MarkdownData {
  value: string;
  isTrusted?: boolean | { enabledCommands: readonly string[] };
  supportThemeIcons?: boolean;
  supportHtml?: boolean;
  baseUri?: UriLike;
}

/** A codicon's name, or pictures for a light and a dark theme. */
export type IconData = { id: string; color?: string } | { light: UriLike; dark: UriLike };

// ---- Settings ----

export interface SettingsData {
  values: Record<string, unknown>;
  overrides: Record<string, Record<string, unknown>>;
}
export interface SettingsLayersData {
  defaults: SettingsData;
  user: SettingsData;
  workspace: SettingsData;
  folders: { folder: string; contents: SettingsData }[];
  /** The names of those settings whose value can be an object. */
  objects: string[];
}
export type SettingsTarget = "user" | "workspace" | "folder";

// ---- Files ----

/** The API's numbers: 1 changed, 2 created, 3 deleted. */
export interface FileChangeData {
  type: number;
  uri: UriLike;
}
export interface FileStatData {
  type: number;
  ctime: number;
  mtime: number;
  size: number;
  readonly: boolean;
}
export type FileOperation = "create" | "delete" | "rename";
export interface OperatedFile {
  from?: UriLike;
  to?: UriLike;
}
export interface FileDecorationData {
  badge?: string;
  tooltip?: string;
  color?: string;
  propagate?: boolean;
}
/** A pattern, in one folder or in all of the workspace's. */
export interface PatternData {
  pattern: string;
  base?: UriLike;
}

// ---- What the user sees ----

export interface QuickItemData {
  label: string;
  separator?: boolean;
  description?: string;
  detail?: string;
  icon?: IconData;
  /** The file it is about: its name, place and icon stand in for what is missing. */
  resource?: UriLike;
  alwaysShow?: boolean;
  buttons?: QuickButtonData[];
}
export interface QuickButtonData {
  icon: IconData;
  tooltip?: string;
  /** 1 beside the title, 2 beneath it, 3 in the box. */
  location?: number;
  checked?: boolean;
  back?: boolean;
}
export interface QuickInputData {
  kind: "pick" | "input";
  title?: string;
  step?: number;
  totalSteps?: number;
  enabled: boolean;
  busy: boolean;
  ignoreFocusOut: boolean;
  /** Only if the extension has set it: what is being typed meanwhile is newer than what it knows. */
  value?: string;
  placeholder?: string;
  prompt?: string;
  buttons: QuickButtonData[];
  // Of a list
  items?: QuickItemData[];
  many?: boolean;
  matchOnDescription?: boolean;
  matchOnDetail?: boolean;
  /** Indices into `items`. */
  active?: number[];
  selected?: number[];
  // Of a box
  valueSelection?: readonly [number, number];
  password?: boolean;
  validation?: { message: string; severity: number };
}

export interface StatusBarData {
  name?: string;
  text: string;
  tooltip?: string | MarkdownData;
  /** As in CSS, or a colour of the theme. */
  color?: string | { id: string };
  /** The kind of notice it stands for. */
  background?: "warning" | "error";
  command?: { id: string; args?: unknown[] };
  alignment: "left" | "right";
  priority?: number;
  label?: string;
}

export type ProgressPlace = "notification" | "window" | "scm" | { view: string };

export interface HostServices {
  lifecycle: {
    /** Comes first, and once. Done when the host takes everything else. */
    start(init: InitData): Promise<void>;
    /** The host knows what the window has open. What starts with the window starts now, and the window does not wait. */
    run(): Promise<void>;
    /** Lets every extension clean up. */
    stop(): Promise<void>;
  };
  extensions: {
    /** Starts the extensions that wait for this. Done when all have started, or could not. */
    activateByEvent(event: string): Promise<void>;
    /** Extensions were enabled or disabled. Gives the ids of those that only a restart ends. */
    change(added: readonly ExtensionData[], removed: readonly string[]): Promise<string[]>;
    stats(): Promise<ExtensionStats[]>;
  };
  commands: {
    run(id: string, args: unknown[]): Promise<unknown>;
  };
  documents: {
    onOpened(document: DocumentData): void;
    onClosed(uri: UriLike): void;
    onChanged(uri: UriLike, change: { version: number; eol: string; changes: ContentChange[]; dirty: boolean; reason?: "undo" | "redo" }): void;
    onLanguage(uri: UriLike, language: string): void;
    onState(uri: UriLike, state: { dirty: boolean; encoding: string }): void;
    onSaved(uri: UriLike): void;
    /** What is a word in a language. */
    onWords(language: string, pattern: string, flags: string): void;
    /** Before a document is saved: what extensions want changed. `reason` is the API's number. */
    willSave(uri: UriLike, reason: number, token?: Token): Promise<TextEditData[]>;
    /** The text of a document that an extension makes up. */
    content(provider: number, uri: UriLike, token?: Token): Promise<string | undefined>;
  };
  languages: HostLanguages;
  trees: HostTrees;
  webviews: HostWebviews;
  terminals: HostTerminals;
  tasks: HostTasks;
  debug: HostDebug;
  scm: HostScm;
  accounts: HostAccounts;
  links: HostLinks;
  tests: HostTests;
  comments: HostComments;
  timelines: HostTimelines;
  customEditors: HostCustomEditors;
  notebooks: HostNotebooks;
  ai: HostAi;
  editors: {
    /** Which are on the screen, all of them. */
    onEditors(visible: EditorData[], active: string | undefined): void;
    onSelections(id: string, selections: SelectionData[], kind: number | undefined): void;
    onVisibleRanges(id: string, ranges: RangeData[]): void;
    onOptions(id: string, options: EditorOptionsData): void;
    onTabs(groups: TabGroupData[]): void;
  };
  configuration: {
    /** The layers that are different now. */
    onChanged(layers: Partial<SettingsLayersData>): void;
  };
  workspace: {
    onFolders(folders: FolderData[]): void;
    onTrusted(): void;
  };
  files: {
    onChanged(changes: FileChangeData[]): void;
    /** Before files are created, renamed or deleted: what extensions want changed with that. */
    willRun(operation: FileOperation, files: OperatedFile[], token?: Token): Promise<EditData[]>;
    onDidRun(operation: FileOperation, files: OperatedFile[]): void;
    decorate(provider: number, uri: UriLike, token?: Token): Promise<FileDecorationData | undefined>;
    // The file systems of extensions, by the address.
    stat(uri: UriLike): Promise<FileStatData>;
    read(uri: UriLike): Promise<Uint8Array>;
    write(uri: UriLike, content: Uint8Array, options: { create: boolean; overwrite: boolean }): Promise<void>;
    list(uri: UriLike): Promise<[string, number][]>;
    createDirectory(uri: UriLike): Promise<void>;
    remove(uri: UriLike, options: { recursive: boolean }): Promise<void>;
    move(from: UriLike, to: UriLike, options: { overwrite: boolean }): Promise<void>;
  };
  quickInput: {
    onValue(id: number, value: string): void;
    onActive(id: number, items: number[]): void;
    onSelected(id: number, items: number[]): void;
    onAccept(id: number): void;
    onHidden(id: number): void;
    onButton(id: number, button: number, checked?: boolean): void;
    onItemButton(id: number, item: number, button: number): void;
  };
  progress: {
    onCancel(id: number): void;
  };
  window: {
    onState(state: { focused: boolean; active: boolean }): void;
    /** The API's number for the kind of theme. */
    onTheme(kind: number): void;
  };
  secrets: {
    onChanged(extension: string, key: string): void;
  };
}

export interface WindowServices {
  commands: {
    /** `modest`: the app's own command, if it has one, stays what keys and menus run. */
    onRegistered(id: string, modest: boolean): void;
    onUnregistered(id: string): void;
    run(id: string, args: unknown[]): Promise<unknown>;
    all(): Promise<string[]>;
  };
  extensions: {
    /** Its state has changed. */
    onStats(stats: ExtensionStats): void;
  };
  log: {
    /** A line for the Extension Host's log. */
    onLine(level: LogLevelName, text: string, extension?: string): void;
  };
  documents: {
    /** Done when the host has the document. */
    open(uri: UriLike, encoding?: string): Promise<UriLike>;
    create(options: { language?: string; content?: string; encoding?: string }): Promise<UriLike>;
    save(uri: UriLike): Promise<boolean>;
    /** Asks for a name, and gives the new address. */
    saveAs(uri: UriLike): Promise<UriLike | undefined>;
    saveAll(untitledToo: boolean): Promise<boolean>;
    setLanguage(uri: UriLike, language: string): Promise<void>;
    languages(): Promise<string[]>;
    onContentProvider(id: number, scheme: string): void;
    onContentProviderGone(id: number): void;
    onContentChanged(id: number, uri: UriLike): void;
    applyEdit(edits: EditData[], options: { isRefactoring?: boolean; label?: string; work?: AgentWork }): Promise<boolean>;
    encode(text: string, options: { encoding?: string; uri?: UriLike }): Promise<Uint8Array>;
    decode(content: Uint8Array, options: { encoding?: string; uri?: UriLike }): Promise<string>;
  };
  languages: WindowLanguages;
  trees: WindowTrees;
  webviews: WindowWebviews;
  terminals: WindowTerminals;
  tasks: WindowTasks;
  debug: WindowDebug;
  scm: WindowScm;
  accounts: WindowAccounts;
  tests: WindowTests;
  comments: WindowComments;
  timelines: WindowTimelines;
  customEditors: WindowCustomEditors;
  notebooks: WindowNotebooks;
  ai: WindowAi;
  editors: {
    /** Gives the editor's id, which the host knows by then. */
    show(uri: UriLike, options: { column?: number; preserveFocus?: boolean; preview?: boolean; selection?: RangeData }): Promise<string | undefined>;
    /** False if the document is another than `version` by now. */
    edit(id: string, version: number, edits: (TextEditData & { forceMoveMarkers?: boolean })[], options: { eol?: string; undoStopBefore: boolean; undoStopAfter: boolean; work?: AgentWork }): Promise<boolean>;
    insertSnippet(id: string, version: number, snippet: string, ranges: RangeData[], options: { undoStopBefore: boolean; undoStopAfter: boolean; keepWhitespace: boolean; work?: AgentWork }): Promise<boolean>;
    onSetSelections(id: string, selections: SelectionData[]): void;
    setOptions(id: string, options: Record<string, unknown>): Promise<void>;
    onReveal(id: string, range: RangeData, type: number): void;
    onHide(id: string): void;
    onDecorationType(key: string, options: DecorationTypeData): void;
    onDecorationTypeGone(key: string): void;
    onDecorations(id: string, key: string, decorations: DecorationData[]): void;
    closeTabs(ids: string[], preserveFocus: boolean): Promise<boolean>;
    closeGroups(ids: number[], preserveFocus: boolean): Promise<boolean>;
  };
  configuration: {
    /** Without a target, it goes where the API says. */
    update(key: string, value: unknown, target: SettingsTarget | undefined, scope: { resource?: string; language?: string }): Promise<void>;
  };
  workspace: {
    updateFolders(start: number, remove: number, add: { uri: UriLike; name?: string }[]): Promise<void>;
    /** Asks the user to trust the workspace, if they do not yet. */
    requestTrust(extension: string, reason: string | undefined): Promise<boolean>;
    /** Whether the user trusts a folder, which may be outside the workspace. */
    isTrusted(folder: UriLike): Promise<boolean>;
  };
  files: {
    find(include: PatternData, exclude: PatternData | null | undefined, limit: number | undefined, token?: Token): Promise<UriLike[]>;
    /** Changes in a place that is not in the workspace. */
    onWatch(id: number, path: string, recursive: boolean): void;
    onUnwatch(id: number): void;
    trash(uri: UriLike): Promise<void>;
    /** A file of the app itself, such as a JSON schema, under "vscode:". */
    readOwn(uri: UriLike): Promise<Uint8Array>;
    onProvider(scheme: string, options: { readonly: boolean }): void;
    onProviderGone(scheme: string): void;
    onProviderChanges(changes: FileChangeData[]): void;
    onDecorationProvider(id: number): void;
    onDecorationProviderGone(id: number): void;
    /** Undefined: any file can have another decoration now. */
    onDecorationsChanged(id: number, uris: UriLike[] | undefined): void;
  };
  messages: {
    /** Gives the number of the chosen item. */
    show(severity: "info" | "warning" | "error", text: string, options: { modal: boolean; detail?: string; extension: string; close?: number }, items: string[]): Promise<number | undefined>;
    open(options: { uri?: UriLike; label?: string; files: boolean; folders: boolean; many: boolean; filters?: Record<string, string[]>; title?: string }): Promise<UriLike[] | undefined>;
    save(options: { uri?: UriLike; label?: string; filters?: Record<string, string[]>; title?: string }): Promise<UriLike | undefined>;
    onStatus(id: number, text: string | undefined): void;
  };
  progress: {
    onStart(id: number, options: { place: ProgressPlace; title?: string; cancellable: boolean; extension: string }): void;
    onReport(id: number, report: { message?: string; increment?: number }): void;
    onEnd(id: number): void;
  };
  quickInput: {
    onShow(id: number, data: QuickInputData): void;
    /** The items come only if they are others, and so do the active and the selected ones. */
    onUpdate(id: number, data: QuickInputData): void;
    onHide(id: number): void;
  };
  statusBar: {
    onItem(id: string, data: StatusBarData): void;
    onRemove(id: string): void;
  };
  output: {
    onCreate(id: string, name: string): void;
    onAppend(id: string, text: string): void;
    onReplace(id: string, text: string): void;
    onClear(id: string): void;
    onShow(id: string, preserveFocus: boolean): void;
    onHide(id: string): void;
    onDispose(id: string): void;
  };
  env: {
    readClipboard(): Promise<string>;
    writeClipboard(text: string): Promise<void>;
    openExternal(uri: UriLike): Promise<boolean>;
  };
  secrets: {
    get(extension: string, key: string): Promise<string | undefined>;
    store(extension: string, key: string, value: string): Promise<void>;
    remove(extension: string, key: string): Promise<void>;
    keys(extension: string): Promise<string[]>;
  };
}

/** What the thread beside the host says, also while an extension keeps the host from saying anything. */
export type WatchdogMessage =
  /** The host does not answer, because of this extension if that could be found out. */
  | { kind: "blocked"; seconds: number; extension?: string }
  | { kind: "running" };
