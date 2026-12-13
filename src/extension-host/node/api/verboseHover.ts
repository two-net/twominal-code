// A hover that can say more or less about the same thing. It is not in the
// stable API, so only extensions that come with the app can make one.

import type * as vscode from "vscode";
import { Hover } from "./languageTypes";

export class VerboseHover extends Hover {
  constructor(
    contents: vscode.MarkdownString | vscode.MarkedString | (vscode.MarkdownString | vscode.MarkedString)[],
    range?: vscode.Range,
    public canIncreaseVerbosity?: boolean,
    public canDecreaseVerbosity?: boolean,
  ) {
    super(contents, range);
  }
}
