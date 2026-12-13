// The `vscode` that an extension gets (SRS EXT-1, EXT-12). The compiler
// compares it with the published typings, so nothing can be missing or
// another shape than extensions are written for.

import type * as vscode from "vscode";
import { API_VERSION } from "../../manifest/engine";
import type { HostServices } from "../../protocol/services";
import type { Extension } from "../extension";
import type { Api, Host } from "../host";
import * as basics from "./basics";
import { Accounts } from "./accounts";
import { AgentTools } from "./agentTools";
import { Chat } from "./chat";
import { Commands } from "./commands";
import { Comments } from "./comments";
import { CustomEditors } from "./customEditors";
import { Debug } from "./debug";
import { Documents } from "./documents";
import { Editors } from "./editors";
import * as enums from "./enums";
import { createEnv, createL10n, Secrets } from "./env";
import { CancellationError, CancellationTokenSource, Disposable, EventEmitter } from "./events";
import { ExtensionList } from "./extensions";
import { languageCommands } from "./languageCommands";
import { LanguageModels } from "./languageModels";
import { Languages } from "./languages";
import * as language from "./languageTypes";
import * as objects from "./objects";
import { extend } from "./observed";
import { Links } from "./links";
import { Notebooks } from "./notebooks";
import { withProposed } from "./proposed";
import { QuickInputs } from "./quickInput";
import { Scm } from "./scm";
import { Trees } from "./trees";
import { Tasks } from "./tasks";
import { Terminals } from "./terminals";
import { Tests } from "./tests";
import { Timelines } from "./timelines";
import { Webviews } from "./webviews";
import { WindowPart } from "./window";
import { Workspace } from "./workspace";

const { Position, Range, Selection, Location, ThemeColor, ThemeIcon, RelativePattern, MarkdownString, SnippetString, TextEdit, SnippetTextEdit, NotebookRange, NotebookEdit, WorkspaceEdit, Uri } = basics;
const { text: _text, isMarkdown: _markdown, isSnippet: _snippet, isPosition: _position, ...languageTypes } = { text: undefined, ...language };

/** The classes and enums: the same for every extension, so that they know each other's. */
const shared = {
  ...enums,
  ...languageTypes,
  ...objects,
  CancellationError,
  CancellationTokenSource,
  Disposable,
  EventEmitter,
  Position,
  Range,
  Selection,
  Location,
  ThemeColor,
  ThemeIcon,
  RelativePattern,
  MarkdownString,
  SnippetString,
  TextEdit,
  SnippetTextEdit,
  NotebookRange,
  NotebookEdit,
  WorkspaceEdit,
  Uri,
};

/** Classes that the typings do not let anyone construct: their constructors are private there. */
type Closed = "CodeActionKind" | "DocumentDropOrPasteEditKind" | "TaskGroup" | "QuickInputButtons" | "Breakpoint" | "DebugThread" | "DebugStackFrame" | "ChatRequestTurn" | "ChatResponseTurn";
/** What is checked of them: all but the constructor. */
type Checked = Omit<Api, Closed> & { [K in Closed]: Omit<Api[K], "prototype"> };

export class ApiParts {
  readonly commands: Commands;
  readonly extensions: ExtensionList;
  readonly documents: Documents;
  readonly editors: Editors;
  readonly languages: Languages;
  readonly workspace: Workspace;
  readonly secrets: Secrets;
  readonly trees: Trees;
  readonly webviews: Webviews;
  readonly terminals: Terminals;
  private readonly tasks: Tasks;
  private readonly debug: Debug;
  private readonly scm: Scm;
  private readonly accounts: Accounts;
  private readonly links: Links;
  private readonly tests: Tests;
  private readonly comments: Comments;
  private readonly timelines: Timelines;
  readonly customEditors: CustomEditors;
  readonly notebooks: Notebooks;
  readonly models: LanguageModels;
  private readonly chat: Chat;
  private readonly agentTools: AgentTools;
  private readonly inputs: QuickInputs;
  private readonly window: WindowPart;
  private readonly env: typeof vscode.env;

  constructor(private readonly host: Host) {
    this.commands = new Commands(host);
    this.extensions = new ExtensionList(host);
    this.documents = new Documents(host);
    this.editors = new Editors(host, this.documents);
    this.languages = new Languages(host, this.documents, this.commands);
    for (const [id, run] of languageCommands(host, this.documents, this.languages)) this.commands.builtIn.set(id, run);
    this.timelines = new Timelines(host, this.commands);
    this.notebooks = new Notebooks(host, this.documents, this.languages.kept);
    for (const [id, run] of this.notebooks.commands()) this.commands.builtIn.set(id, run);
    this.languages.notebookOf = (uri) => this.notebooks.cellAt(uri)?.notebook;
    this.workspace = new Workspace(host, this.documents, this.notebooks, this.timelines);
    this.documents.ignoresCase = (uri) => this.workspace.files.ignoresCase(uri);
    this.secrets = new Secrets(host);
    this.inputs = new QuickInputs(host);
    this.trees = new Trees(host, this.commands);
    this.webviews = new Webviews(host);
    this.customEditors = new CustomEditors(host, this.documents, this.webviews);
    this.terminals = new Terminals(host);
    this.tasks = new Tasks(host, this.workspace, this.terminals);
    this.tests = new Tests(host);
    this.debug = new Debug(host, this.workspace, this.tests);
    this.scm = new Scm(host, this.commands);
    this.accounts = new Accounts(host);
    // Servers that stand between a sign-in and its service. This app has none.
    this.commands.builtIn.set("workbench.getCodeExchangeProxyEndpoints", () => undefined);
    this.links = new Links(host);
    this.comments = new Comments(host, this.documents);
    this.models = new LanguageModels(host);
    this.chat = new Chat(host, this.models, this.languages.kept);
    this.agentTools = new AgentTools(host, this.chat.sessionOf);
    this.window = new WindowPart(host, this.editors, this.inputs, this.workspace, this.trees, this.webviews, this.customEditors, this.terminals, this.links, this.notebooks);
    this.env = createEnv(host);
    // A document in some language starts the extensions for that language.
    this.documents.onOpen = (document) => void host.activator.activateByEvent(`onLanguage:${document.language}`).then(() => host.activator.activateByEvent("onLanguage"));
  }

  /** What the window may ask of the parts. */
  get services(): Omit<HostServices, "lifecycle"> {
    return {
      extensions: this.extensions.service,
      commands: this.commands.service,
      documents: this.documents.service,
      editors: this.editors.service,
      languages: this.languages.service,
      trees: this.trees.service,
      webviews: this.webviews.service,
      terminals: this.terminals.service,
      tasks: this.tasks.service,
      debug: this.debug.service,
      scm: this.scm.service,
      accounts: this.accounts.service,
      links: this.links.service,
      tests: this.tests.service,
      comments: this.comments.service,
      timelines: this.timelines.service,
      customEditors: this.customEditors.service,
      notebooks: this.notebooks.service,
      ai: { ...this.models.service, ...this.agentTools.service, ...this.chat.service },
      configuration: this.workspace.configuration.service,
      workspace: this.workspace.service,
      files: this.workspace.files.service,
      quickInput: this.inputs.service,
      progress: this.window.progressService,
      window: this.window.service,
      secrets: this.secrets.service,
    };
  }

  create(extension: Extension): Api {
    const tasks = this.tasks.api(extension);
    const api = {
      version: API_VERSION,
      ...shared,
      commands: this.commands.api(
        extension,
        () => this.editors.active,
        (editor: vscode.TextEditor, run) => editor.edit(run as (edit: vscode.TextEditorEdit) => void),
      ),
      extensions: this.extensions.api(extension),
      window: this.window.api(extension),
      workspace: extend(this.workspace.api(extension), { registerTaskProvider: tasks.registerTaskProvider }),
      languages: this.languages.api(extension),
      env: this.env,
      l10n: createL10n(extension, this.host.init.app.language),
      debug: this.debug.api(extension),
      tasks,
      scm: this.scm.api(extension),
      comments: this.comments.api(extension),
      tests: this.tests.api(extension),
      notebooks: this.notebooks.api(extension),
      authentication: this.accounts.api(extension),
      chat: this.chat.api(extension),
      // Its list of tools is read anew each time.
      lm: extend(this.agentTools.api(extension), this.models.api(extension)),
    } satisfies Checked;
    return withProposed(Object.freeze(api) as unknown as Api, this, extension);
  }
}
