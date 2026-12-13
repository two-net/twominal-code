// Parts of an extension's context that are still to come.

import type * as vscode from "vscode";
import type { Extension } from "../extension";
import { EventEmitter } from "./events";

export const createModelAccess = (_extension: Extension): vscode.LanguageModelAccessInformation => ({ onDidChange: new EventEmitter<void>().event, canSendRequest: () => undefined });
