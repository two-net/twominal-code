// The API's other classes: tasks, trees, terminals, debugging, tests,
// notebooks, tabs, chat and language models.

import type * as vscode from "vscode";
import { isUri, MarkdownString, ThemeColor, ThemeIcon, type Uri } from "./basics";
import { LanguageModelChatMessageRole, NotebookCellKind, TreeItemCollapsibleState, type NotebookCellStatusBarAlignment, type TaskScope } from "./enums";

const toBytes = new TextEncoder();

// ---- Files ----

export class FileSystemError extends Error {
  static FileExists = (messageOrUri?: string | Uri) => new FileSystemError(messageOrUri, "FileExists");
  static FileNotFound = (messageOrUri?: string | Uri) => new FileSystemError(messageOrUri, "FileNotFound");
  static FileNotADirectory = (messageOrUri?: string | Uri) => new FileSystemError(messageOrUri, "FileNotADirectory");
  static FileIsADirectory = (messageOrUri?: string | Uri) => new FileSystemError(messageOrUri, "FileIsADirectory");
  static NoPermissions = (messageOrUri?: string | Uri) => new FileSystemError(messageOrUri, "NoPermissions");
  static Unavailable = (messageOrUri?: string | Uri) => new FileSystemError(messageOrUri, "Unavailable");

  readonly code: string;
  constructor(messageOrUri?: string | Uri, code = "Unknown") {
    super(isUri(messageOrUri) ? messageOrUri.toString(true) : messageOrUri);
    this.code = code;
    // Programs look at the name, too: it has the code, as in VS Code.
    this.name = `${code} (FileSystemError)`;
  }
}

export class FileDecoration {
  propagate?: boolean;
  constructor(
    public badge?: string,
    public tooltip?: string,
    public color?: vscode.ThemeColor,
  ) {}
}

export class DataTransferItem {
  constructor(
    readonly value: any,
    private readonly file?: vscode.DataTransferFile,
  ) {}
  async asString(): Promise<string> {
    return typeof this.value === "string" ? this.value : JSON.stringify(this.value);
  }
  asFile(): vscode.DataTransferFile | undefined {
    return this.file;
  }
}
export class DataTransfer implements Iterable<[mimeType: string, item: vscode.DataTransferItem]> {
  readonly #items = new Map<string, vscode.DataTransferItem[]>();

  constructor(items: Iterable<readonly [string, vscode.DataTransferItem]> = []) {
    for (const [mime, item] of items) this.#items.set(mime.toLowerCase(), [...(this.#items.get(mime.toLowerCase()) ?? []), item]);
  }
  get(mimeType: string): vscode.DataTransferItem | undefined {
    return this.#items.get(mimeType.toLowerCase())?.[0];
  }
  set(mimeType: string, value: vscode.DataTransferItem): void {
    this.#items.set(mimeType.toLowerCase(), [value]);
  }
  forEach(callback: (item: vscode.DataTransferItem, mimeType: string, dataTransfer: DataTransfer) => void, thisArg?: unknown): void {
    for (const [mime, item] of this) callback.call(thisArg, item, mime, this);
  }
  *[Symbol.iterator](): IterableIterator<[mimeType: string, item: vscode.DataTransferItem]> {
    for (const [mime, items] of this.#items) for (const item of items) yield [mime, item];
  }
}

// ---- Trees, pickers, timelines ----

export class TreeItem {
  label?: string | vscode.TreeItemLabel;
  id?: string;
  iconPath?: string | vscode.IconPath;
  description?: string | boolean;
  resourceUri?: Uri;
  tooltip?: string | vscode.MarkdownString;
  command?: vscode.Command;
  contextValue?: string;
  accessibilityInformation?: vscode.AccessibilityInformation;
  checkboxState?: vscode.TreeItem["checkboxState"];

  constructor(label: string | vscode.TreeItemLabel, collapsibleState?: TreeItemCollapsibleState);
  constructor(resourceUri: Uri, collapsibleState?: TreeItemCollapsibleState);
  constructor(
    labelOrUri: string | vscode.TreeItemLabel | Uri,
    public collapsibleState: TreeItemCollapsibleState = TreeItemCollapsibleState.None,
  ) {
    if (isUri(labelOrUri)) this.resourceUri = labelOrUri;
    else this.label = labelOrUri;
  }
}

export const QuickInputButtons = { Back: { iconPath: new ThemeIcon("arrow-left") } as vscode.QuickInputButton };

export class TimelineItem {
  label?: string;
  id?: string;
  iconPath?: vscode.IconPath;
  description?: string;
  tooltip?: string | vscode.MarkdownString;
  command?: vscode.Command;
  resourceUri?: Uri;
  contextValue?: string;
  accessibilityInformation?: vscode.AccessibilityInformation;

  constructor(label: string, timestamp: number);
  constructor(resourceUri: Uri, timestamp: number);
  constructor(
    labelOrUri: string | Uri,
    public timestamp: number,
  ) {
    if (isUri(labelOrUri)) this.resourceUri = labelOrUri;
    else this.label = labelOrUri;
  }
}

// ---- Terminals and tasks ----

export class TerminalLink {
  constructor(
    public startIndex: number,
    public length: number,
    public tooltip?: string,
  ) {
    if (typeof startIndex !== "number" || startIndex < 0) throw new Error("Illegal argument: startIndex");
    if (typeof length !== "number" || length < 1) throw new Error("Illegal argument: length");
  }
}
export class TerminalProfile {
  constructor(public options: vscode.TerminalOptions | vscode.ExtensionTerminalOptions) {
    if (typeof options !== "object") throw new Error("Illegal argument: options");
  }
}

export class TaskGroup {
  static Clean = new TaskGroup("clean", "Clean");
  static Build = new TaskGroup("build", "Build");
  static Rebuild = new TaskGroup("rebuild", "Rebuild");
  static Test = new TaskGroup("test", "Test");
  static from(id: string | undefined): TaskGroup | undefined {
    return [TaskGroup.Clean, TaskGroup.Build, TaskGroup.Rebuild, TaskGroup.Test].find((group) => group.id === id);
  }

  readonly isDefault: boolean | undefined;
  constructor(
    readonly id: string,
    readonly label: string,
  ) {}
}

export class ProcessExecution {
  args: string[];
  options?: vscode.ProcessExecutionOptions;
  constructor(process: string, options?: vscode.ProcessExecutionOptions);
  constructor(process: string, args: string[], options?: vscode.ProcessExecutionOptions);
  constructor(
    public process: string,
    argsOrOptions?: string[] | vscode.ProcessExecutionOptions,
    options?: vscode.ProcessExecutionOptions,
  ) {
    if (typeof process !== "string") throw new Error("Illegal argument: process");
    this.args = Array.isArray(argsOrOptions) ? argsOrOptions : [];
    this.options = Array.isArray(argsOrOptions) ? options : argsOrOptions;
  }
}
export class ShellExecution {
  commandLine: string | undefined;
  command: string | vscode.ShellQuotedString | undefined;
  args: (string | vscode.ShellQuotedString)[] | undefined;
  options?: vscode.ShellExecutionOptions;
  constructor(commandLine: string, options?: vscode.ShellExecutionOptions);
  constructor(command: string | vscode.ShellQuotedString, args: (string | vscode.ShellQuotedString)[], options?: vscode.ShellExecutionOptions);
  constructor(command: string | vscode.ShellQuotedString, argsOrOptions?: (string | vscode.ShellQuotedString)[] | vscode.ShellExecutionOptions, options?: vscode.ShellExecutionOptions) {
    if (Array.isArray(argsOrOptions)) {
      if (!command) throw new Error("command can't be undefined or null");
      this.command = command;
      this.args = argsOrOptions;
      this.options = options;
    } else {
      if (typeof command !== "string") throw new Error("Illegal argument: commandLine");
      this.commandLine = command;
      this.options = argsOrOptions;
    }
  }
}
export class CustomExecution {
  constructor(readonly callback: (resolvedDefinition: vscode.TaskDefinition) => Thenable<vscode.Pseudoterminal>) {}
}

const isExecution = (value: unknown) => value instanceof ProcessExecution || value instanceof ShellExecution || value instanceof CustomExecution;
export class Task {
  definition: vscode.TaskDefinition;
  readonly scope: vscode.Task["scope"];
  name: string;
  source: string;
  detail?: string;
  execution?: vscode.Task["execution"];
  isBackground = false;
  group?: vscode.TaskGroup;
  presentationOptions: vscode.TaskPresentationOptions = {};
  problemMatchers: string[];
  runOptions: vscode.RunOptions = {};

  constructor(definition: vscode.TaskDefinition, scope: vscode.WorkspaceFolder | TaskScope.Global | TaskScope.Workspace, name: string, source: string, execution?: vscode.Task["execution"], problemMatchers?: string | string[]);
  constructor(definition: vscode.TaskDefinition, name: string, source: string, execution?: vscode.ProcessExecution | vscode.ShellExecution, problemMatchers?: string | string[]);
  constructor(definition: vscode.TaskDefinition, ...rest: unknown[]) {
    // The older form has no scope.
    const scope = typeof rest[0] === "string" ? undefined : (rest.shift() as vscode.Task["scope"]);
    const [name, source, execution, problemMatchers] = rest as [string, string, vscode.Task["execution"], string | string[] | undefined];
    if (!definition) throw new Error("Illegal argument: Task definition can't be undefined or null");
    if (typeof name !== "string") throw new Error("Illegal argument: name");
    if (typeof source !== "string" || !source) throw new Error("Illegal argument: source must be a string of length > 0");
    if (execution && !isExecution(execution)) throw new Error("Illegal argument: execution");
    this.definition = definition;
    this.scope = scope;
    this.name = name;
    this.source = source;
    this.execution = execution;
    this.problemMatchers = problemMatchers === undefined ? [] : [problemMatchers].flat();
  }
}

// ---- Debugging ----

export class DebugAdapterExecutable {
  constructor(
    readonly command: string,
    readonly args: string[] = [],
    readonly options?: vscode.DebugAdapterExecutableOptions,
  ) {}
}
export class DebugAdapterServer {
  constructor(
    readonly port: number,
    readonly host?: string,
  ) {}
}
export class DebugAdapterNamedPipeServer {
  constructor(readonly path: string) {}
}
export class DebugAdapterInlineImplementation {
  constructor(readonly implementation: vscode.DebugAdapter) {}
}

export class Breakpoint {
  #id: string | undefined;
  readonly enabled: boolean;
  constructor(
    enabled?: boolean,
    readonly condition?: string,
    readonly hitCondition?: string,
    readonly logMessage?: string,
  ) {
    this.enabled = enabled ?? true;
  }
  get id(): string {
    return (this.#id ??= crypto.randomUUID());
  }
  /** One that the window has already. */
  static known<T extends Breakpoint>(id: string, breakpoint: T): T {
    (breakpoint as Breakpoint).#id = id;
    return breakpoint;
  }
}
export class SourceBreakpoint extends Breakpoint {
  constructor(
    readonly location: vscode.Location,
    enabled?: boolean,
    condition?: string,
    hitCondition?: string,
    logMessage?: string,
  ) {
    super(enabled, condition, hitCondition, logMessage);
    if (!location) throw new Error("Illegal argument: location");
  }
}
export class FunctionBreakpoint extends Breakpoint {
  constructor(
    readonly functionName: string,
    enabled?: boolean,
    condition?: string,
    hitCondition?: string,
    logMessage?: string,
  ) {
    super(enabled, condition, hitCondition, logMessage);
  }
}
export class DebugThread {
  constructor(
    readonly session: vscode.DebugSession,
    readonly threadId: number,
  ) {}
}
export class DebugStackFrame {
  constructor(
    readonly session: vscode.DebugSession,
    readonly threadId: number,
    readonly frameId: number,
  ) {}
}

// ---- Tests ----

export class TestTag {
  constructor(readonly id: string) {}
}
export class TestRunRequest {
  constructor(
    readonly include: readonly vscode.TestItem[] | undefined = undefined,
    readonly exclude: readonly vscode.TestItem[] | undefined = undefined,
    readonly profile: vscode.TestRunProfile | undefined = undefined,
    readonly continuous: boolean = false,
    readonly preserveFocus: boolean = true,
  ) {}
}
export class TestMessageStackFrame {
  constructor(
    public label: string,
    public uri?: Uri,
    public position?: vscode.Position,
  ) {}
}
export class TestMessage {
  static diff(message: string | vscode.MarkdownString, expected: string, actual: string): TestMessage {
    const result = new TestMessage(message);
    result.expectedOutput = expected;
    result.actualOutput = actual;
    return result;
  }
  expectedOutput?: string;
  actualOutput?: string;
  location?: vscode.Location;
  contextValue?: string;
  stackTrace?: TestMessageStackFrame[];
  constructor(public message: string | vscode.MarkdownString) {}
}
export class TestCoverageCount {
  constructor(
    public covered: number,
    public total: number,
  ) {
    if (covered > total) throw new Error("The total number of covered items cannot be greater than the total");
    if (total < 0) throw new Error("The number of covered items cannot be negative");
  }
}
export class StatementCoverage {
  constructor(
    public executed: number | boolean,
    public location: vscode.Position | vscode.Range,
    public branches: BranchCoverage[] = [],
  ) {}
}
export class BranchCoverage {
  constructor(
    public executed: number | boolean,
    public location?: vscode.Position | vscode.Range,
    public label?: string,
  ) {}
}
export class DeclarationCoverage {
  constructor(
    public name: string,
    public executed: number | boolean,
    public location: vscode.Position | vscode.Range,
  ) {}
}
export class FileCoverage {
  static fromDetails(uri: Uri, details: readonly vscode.FileCoverageDetail[]): FileCoverage {
    const count = (items: readonly { executed: number | boolean }[]) => new TestCoverageCount(items.filter((item) => !!item.executed).length, items.length);
    const statements = details.filter((detail) => "branches" in detail);
    const declarations = details.filter((detail) => "name" in detail);
    const branches = statements.flatMap((statement) => statement.branches);
    return new FileCoverage(uri, count(statements), branches.length ? count(branches) : undefined, declarations.length ? count(declarations) : undefined);
  }
  constructor(
    readonly uri: Uri,
    public statementCoverage: TestCoverageCount,
    public branchCoverage?: TestCoverageCount,
    public declarationCoverage?: TestCoverageCount,
    public includesTests: vscode.TestItem[] = [],
  ) {}
}

// ---- Notebooks ----

export class NotebookCellOutputItem {
  static text(value: string, mime = "text/plain"): NotebookCellOutputItem {
    return new NotebookCellOutputItem(toBytes.encode(String(value)), mime);
  }
  static json(value: unknown, mime = "text/x-json"): NotebookCellOutputItem {
    return NotebookCellOutputItem.text(JSON.stringify(value, undefined, "\t"), mime);
  }
  static stdout(value: string): NotebookCellOutputItem {
    return NotebookCellOutputItem.text(value, "application/vnd.code.notebook.stdout");
  }
  static stderr(value: string): NotebookCellOutputItem {
    return NotebookCellOutputItem.text(value, "application/vnd.code.notebook.stderr");
  }
  static error(value: Error): NotebookCellOutputItem {
    const { name, message, stack } = value;
    return NotebookCellOutputItem.json({ name, message, stack }, "application/vnd.code.notebook.error");
  }
  constructor(
    public data: Uint8Array,
    public mime: string,
  ) {
    if (!(data instanceof Uint8Array)) throw new Error("Illegal argument: data must be a Uint8Array");
    if (!/^[^/\s]+\/[^/\s]+/.test(mime)) throw new Error(`Illegal argument: '${mime}' is not a MIME type`);
  }
}
export class NotebookCellOutput {
  readonly id: string = crypto.randomUUID();
  constructor(
    public items: vscode.NotebookCellOutputItem[],
    public metadata?: { [key: string]: any },
  ) {}
}
export class NotebookCellData {
  outputs?: vscode.NotebookCellOutput[];
  metadata?: { [key: string]: any };
  executionSummary?: vscode.NotebookCellExecutionSummary;
  constructor(
    public kind: NotebookCellKind,
    public value: string,
    public languageId: string,
  ) {
    if (typeof value !== "string") throw new Error("Illegal argument: value must be a string");
    if (kind !== NotebookCellKind.Code && kind !== NotebookCellKind.Markup) throw new Error("Illegal argument: kind");
  }
}
export class NotebookData {
  metadata?: { [key: string]: any };
  constructor(public cells: vscode.NotebookCellData[]) {}
}
export class NotebookCellStatusBarItem {
  command?: string | vscode.Command;
  tooltip?: string;
  priority?: number;
  accessibilityInformation?: vscode.AccessibilityInformation;
  constructor(
    public text: string,
    public alignment: NotebookCellStatusBarAlignment,
  ) {}
}

// ---- Tabs ----

export class TabInputText {
  constructor(readonly uri: Uri) {}
}
export class TabInputTextDiff {
  constructor(
    readonly original: Uri,
    readonly modified: Uri,
  ) {}
}
export class TabInputCustom {
  constructor(
    readonly uri: Uri,
    readonly viewType: string,
  ) {}
}
export class TabInputWebview {
  constructor(readonly viewType: string) {}
}
export class TabInputNotebook {
  constructor(
    readonly uri: Uri,
    readonly notebookType: string,
  ) {}
}
export class TabInputNotebookDiff {
  constructor(
    readonly original: Uri,
    readonly modified: Uri,
    readonly notebookType: string,
  ) {}
}
export class TabInputTerminal {}

export class TelemetryTrustedValue<T = unknown> {
  constructor(readonly value: T) {}
}

// ---- Chat and language models ----

export class ChatRequestTurn {
  constructor(
    readonly prompt: string,
    readonly command: string | undefined,
    readonly references: vscode.ChatPromptReference[],
    readonly participant: string,
    readonly toolReferences: vscode.ChatLanguageModelToolReference[],
  ) {}
}
export class ChatResponseTurn {
  constructor(
    readonly response: vscode.ChatResponseTurn["response"],
    readonly result: vscode.ChatResult,
    readonly participant: string,
    readonly command?: string,
  ) {}
}
export class ChatResponseMarkdownPart {
  value: vscode.MarkdownString;
  constructor(value: string | vscode.MarkdownString) {
    this.value = typeof value === "string" ? new MarkdownString(value) : value;
  }
}
export class ChatResponseFileTreePart {
  constructor(
    public value: vscode.ChatResponseFileTree[],
    public baseUri: Uri,
  ) {}
}
export class ChatResponseAnchorPart {
  constructor(
    public value: Uri | vscode.Location,
    public title?: string,
  ) {}
}
export class ChatResponseProgressPart {
  constructor(public value: string) {}
}
export class ChatResponseReferencePart {
  constructor(
    public value: Uri | vscode.Location,
    public iconPath?: vscode.IconPath,
  ) {}
}
export class ChatResponseCommandButtonPart {
  constructor(public value: vscode.Command) {}
}

export class LanguageModelTextPart {
  constructor(public value: string) {}
}
export class LanguageModelPromptTsxPart {
  constructor(public value: unknown) {}
}
export class LanguageModelDataPart {
  static image(data: Uint8Array, mime: string): LanguageModelDataPart {
    return new LanguageModelDataPart(data, mime);
  }
  static json(value: unknown, mime = "text/x-json"): LanguageModelDataPart {
    return new LanguageModelDataPart(toBytes.encode(JSON.stringify(value, undefined, "\t")), mime);
  }
  static text(value: string, mime = "text/plain"): LanguageModelDataPart {
    return new LanguageModelDataPart(toBytes.encode(value), mime);
  }
  constructor(
    public data: Uint8Array,
    public mimeType: string,
  ) {}
}
export class LanguageModelToolCallPart {
  constructor(
    public callId: string,
    public name: string,
    public input: object,
  ) {}
}
export class LanguageModelToolResultPart {
  constructor(
    public callId: string,
    public content: unknown[],
  ) {}
}
export class LanguageModelToolResult {
  constructor(public content: unknown[]) {}
}
export class LanguageModelChatMessage {
  static User(content: string | vscode.LanguageModelChatMessage["content"], name?: string): LanguageModelChatMessage {
    return new LanguageModelChatMessage(LanguageModelChatMessageRole.User, content, name);
  }
  static Assistant(content: string | vscode.LanguageModelChatMessage["content"], name?: string): LanguageModelChatMessage {
    return new LanguageModelChatMessage(LanguageModelChatMessageRole.Assistant, content, name);
  }
  content: vscode.LanguageModelChatMessage["content"];
  constructor(
    public role: LanguageModelChatMessageRole,
    content: string | vscode.LanguageModelChatMessage["content"],
    public name: string | undefined = undefined,
  ) {
    this.content = typeof content === "string" ? [new LanguageModelTextPart(content)] : content;
  }
}
export class LanguageModelError extends Error {
  static NoPermissions = (message?: string) => new LanguageModelError(message, "NoPermissions");
  static Blocked = (message?: string) => new LanguageModelError(message, "Blocked");
  static NotFound = (message?: string) => new LanguageModelError(message, "NotFound");
  readonly code: string;
  constructor(message?: string, codeOrOptions: string | ErrorOptions = "") {
    super(message, typeof codeOrOptions === "string" ? undefined : codeOrOptions);
    this.name = "LanguageModelError";
    this.code = typeof codeOrOptions === "string" ? codeOrOptions : "";
  }
}

export class McpStdioServerDefinition {
  cwd?: Uri;
  constructor(
    readonly label: string,
    public command: string,
    public args: string[] = [],
    public env: Record<string, string | number | null> = {},
    public version?: string,
  ) {}
}
export class McpHttpServerDefinition {
  constructor(
    readonly label: string,
    public uri: Uri,
    public headers: Record<string, string> = {},
    public version?: string,
  ) {}
}

export { ThemeColor, ThemeIcon };
