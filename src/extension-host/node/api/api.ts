// The `vscode` that an extension gets (SRS EXT-1, EXT-12). The compiler
// compares it with the published typings, so nothing can be missing or
// another shape than extensions are written for.

import type * as vscode from "vscode";
import { API_VERSION } from "../../manifest/engine";
import type { Extension } from "../extension";
import type { Api, Host } from "../host";
import * as basics from "./basics";
import { Commands } from "./commands";
import * as enums from "./enums";
import { CancellationError, CancellationTokenSource, Disposable, EventEmitter } from "./events";
import { ExtensionList } from "./extensions";
import * as language from "./languageTypes";
import * as objects from "./objects";
import { unfinished } from "./unfinished";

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

  constructor(private readonly host: Host) {
    this.commands = new Commands(host);
    this.extensions = new ExtensionList(host);
  }

  create(extension: Extension): Api {
    const api = {
      version: API_VERSION,
      ...shared,
      commands: this.commands.api(
        extension,
        () => undefined,
        async () => false,
      ),
      extensions: this.extensions.api(extension),
      window: unfinished<typeof vscode.window>("window"),
      workspace: unfinished<typeof vscode.workspace>("workspace"),
      languages: unfinished<typeof vscode.languages>("languages"),
      env: unfinished<typeof vscode.env>("env", { appName: this.host.init.app.name, language: this.host.init.app.language, uriScheme: this.host.init.app.uriScheme }),
      l10n: unfinished<typeof vscode.l10n>("l10n"),
      debug: unfinished<typeof vscode.debug>("debug"),
      tasks: unfinished<typeof vscode.tasks>("tasks"),
      scm: unfinished<typeof vscode.scm>("scm"),
      comments: unfinished<typeof vscode.comments>("comments"),
      tests: unfinished<typeof vscode.tests>("tests"),
      notebooks: unfinished<typeof vscode.notebooks>("notebooks"),
      authentication: unfinished<typeof vscode.authentication>("authentication"),
      chat: unfinished<typeof vscode.chat>("chat"),
      lm: unfinished<typeof vscode.lm>("lm"),
    } satisfies Checked;
    return Object.freeze(api) as unknown as Api;
  }
}
