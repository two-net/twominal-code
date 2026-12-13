// What an extension gets when it starts: where it is, where it may keep
// things, and what it kept (SRS EXT-6).

import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type * as vscode from "vscode";
import { extensionKey } from "../manifest/manifest";
import type { InitData } from "../protocol/services";
import { Uri } from "./api/basics";
import { EventEmitter } from "./api/events";
import { ExtensionMode } from "./api/enums";
import type { Extension } from "./extension";
import { Memento } from "./storage";

export interface ContextParts {
  init: InitData;
  extensionOf(extension: Extension): vscode.Extension<unknown>;
  secrets(extension: Extension): vscode.SecretStorage;
  environment(extension: Extension): vscode.GlobalEnvironmentVariableCollection;
  languageModels(extension: Extension): vscode.LanguageModelAccessInformation;
}

/** What is kept for `globalState` and `workspaceState`; written before the host ends. */
const open = new Set<Memento>();
export async function flushMementos(): Promise<void> {
  await Promise.allSettled([...open].map((memento) => memento.flush()));
}

const storage = (folder: string, key: string) => join(folder, "extension-storage", key);
/** Where an extension keeps things for the workspace, or for all without one. */
export const storageFolder = ({ init: { paths } }: Pick<ContextParts, "init">, id: string): string => storage(paths.workspaceData ?? paths.data, extensionKey(id));

export async function createContext(extension: Extension, parts: ContextParts): Promise<vscode.ExtensionContext> {
  const { data, workspaceData, logs } = parts.init.paths;
  const state = (folder: string | undefined) => folder && join(folder, "extension-state", `${extension.key}.json`);
  const [globalState, workspaceState] = await Promise.all([Memento.open(state(data)), Memento.open(state(workspaceData))]);
  open.add(globalState).add(workspaceState);
  // The extension makes its own folders; the ones around them are there.
  const globalStorageUri = Uri.file(storage(data, extension.key));
  const storageUri = workspaceData ? Uri.file(storage(workspaceData, extension.key)) : undefined;
  const logFolder = join(logs, "extensions");
  const logUri = Uri.file(join(logFolder, extension.key));
  await Promise.all([join(data, "extension-storage"), ...(workspaceData ? [join(workspaceData, "extension-storage")] : []), logFolder].map((folder) => mkdir(folder, { recursive: true })));

  return Object.freeze<vscode.ExtensionContext>({
    subscriptions: [],
    globalState,
    workspaceState,
    secrets: parts.secrets(extension),
    extensionUri: extension.uri,
    extensionPath: extension.data.path,
    environmentVariableCollection: parts.environment(extension),
    asAbsolutePath: (path) => join(extension.data.path, path),
    storageUri,
    storagePath: storageUri?.fsPath,
    globalStorageUri,
    globalStoragePath: globalStorageUri.fsPath,
    logUri,
    logPath: logUri.fsPath,
    extensionMode: ExtensionMode.Production,
    extension: parts.extensionOf(extension),
    languageModelAccessInformation: parts.languageModels(extension),
  });
}

export const never: vscode.Event<never> = new EventEmitter<never>().event;
