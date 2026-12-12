// Parts of an extension's context that are still to come.

import type * as vscode from "vscode";
import type { Extension } from "../extension";
import { EventEmitter } from "./events";
import { unfinished } from "./unfinished";

export const createSecretStorage = (_extension: Extension): vscode.SecretStorage => unfinished<vscode.SecretStorage>("ExtensionContext.secrets");
export const createEnvironment = (_extension: Extension): vscode.GlobalEnvironmentVariableCollection => unfinished<vscode.GlobalEnvironmentVariableCollection>("ExtensionContext.environmentVariableCollection");
export const createModelAccess = (_extension: Extension): vscode.LanguageModelAccessInformation => ({ onDidChange: new EventEmitter<void>().event, canSendRequest: () => undefined });
