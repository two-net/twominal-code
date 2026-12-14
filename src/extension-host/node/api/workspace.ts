// vscode.workspace: folders, files, settings and documents (SRS EXT-6).

import type * as vscode from "vscode";
import { isEqualOrParent, relative } from "../../../base/paths";
import type { FolderData, HostServices } from "../../protocol/services";
import { asUri, fromWorkspaceEdit } from "../convert";
import { currentWork, type Extension } from "../extension";
import type { Host } from "../host";
import { isUri } from "./basics";
import { ConfigurationPart } from "./configuration";
import type { Documents } from "./documents";
import { EventEmitter } from "./events";
import { asBuffer, Files, patternData } from "./fileSystem";
import type { Notebooks } from "./notebooks";
import { extend } from "./observed";
import type { Timelines } from "./timelines";

type Api = typeof vscode.workspace;

export class Workspace {
  private list: readonly vscode.WorkspaceFolder[];
  private trusted: boolean;
  private readonly foldersChanged = new EventEmitter<vscode.WorkspaceFoldersChangeEvent>();
  private readonly trustGranted = new EventEmitter<void>();
  readonly files: Files;
  readonly configuration: ConfigurationPart;

  constructor(
    private readonly host: Host,
    private readonly documents: Documents,
    private readonly notebooks: Notebooks,
    private readonly timelines: Timelines,
  ) {
    const { folders, trusted } = host.init.workspace;
    this.list = this.foldersOf(folders);
    this.trusted = trusted;
    this.files = new Files(host, () => this.list);
    this.configuration = new ConfigurationPart(host);
  }

  get folders(): readonly vscode.WorkspaceFolder[] {
    return this.list;
  }

  /** A folder that stays keeps its object, if its name and place are the same. */
  private foldersOf(folders: readonly FolderData[]): readonly vscode.WorkspaceFolder[] {
    return Object.freeze(
      folders.map(({ uri, name }, index) => {
        const known = this.list?.find((folder) => folder.uri.toString() === uri.toString() && folder.name === name && folder.index === index);
        return known ?? Object.freeze({ uri: uri as vscode.Uri, name, index });
      }),
    );
  }

  readonly service: HostServices["workspace"] = {
    onFolders: (folders) => {
      const before = this.list;
      this.list = this.foldersOf(folders);
      const without = (list: readonly vscode.WorkspaceFolder[], others: readonly vscode.WorkspaceFolder[]) => list.filter((folder) => !others.some((other) => other.uri.toString() === folder.uri.toString()));
      const [added, removed] = [without(this.list, before), without(before, this.list)];
      if (added.length || removed.length) this.foldersChanged.fire(Object.freeze({ added, removed }));
    },
    onTrusted: () => {
      if (this.trusted) return;
      this.trusted = true;
      this.trustGranted.fire();
    },
  };

  /** The innermost folder that a file is in. */
  folderOf(uri: vscode.Uri): vscode.WorkspaceFolder | undefined {
    const inside = this.list.filter((folder) => folder.uri.scheme === uri.scheme && folder.uri.authority === uri.authority && (uri.scheme === "file" ? isEqualOrParent(uri.fsPath, folder.uri.fsPath) : `${uri.path}/`.startsWith(`${folder.uri.path.replace(/\/$/, "")}/`)));
    return inside.sort((a, b) => b.uri.path.length - a.uri.path.length)[0];
  }

  private relativePath(what: string | vscode.Uri, withFolder?: boolean): string {
    const path = typeof what === "string" ? what : what.fsPath;
    const folder = typeof what === "string" ? this.list.filter((one) => isEqualOrParent(path, one.uri.fsPath)).sort((a, b) => b.uri.path.length - a.uri.path.length)[0] : this.folderOf(what);
    const inside = folder && relative(folder.uri.fsPath, path)?.replace(/\\/g, "/");
    if (!folder || !inside) return path;
    return (withFolder ?? this.list.length > 1) ? `${folder.name}/${inside}` : inside;
  }

  private updateFolders(start: number, remove: number | undefined | null, add: readonly { readonly uri: vscode.Uri; readonly name?: string }[]): boolean {
    const count = remove ?? 0;
    const valid = Number.isInteger(start) && start >= 0 && Number.isInteger(count) && count >= 0 && start + count <= this.list.length && (count > 0 || add.length > 0) && add.every(({ uri }) => isUri(uri));
    if (!valid) return false;
    const after = [...this.list.slice(0, start), ...add, ...this.list.slice(start + count)].map(({ uri }) => uri.toString());
    if (new Set(after).size !== after.length) return false;
    void this.host.window.workspace.updateFolders(start, count, add.map(({ uri, name }) => ({ uri, name }))).catch((error: unknown) => this.host.log("warn", `The folders of the workspace could not be changed: ${String(error)}`));
    return true;
  }

  requestTrust(extension: Extension, reason?: string): Promise<boolean> {
    return this.trusted ? Promise.resolve(true) : this.host.window.workspace.requestTrust(extension.id, reason);
  }

  isTrusted(folder: vscode.Uri): Promise<boolean> {
    return this.trusted ? this.host.window.workspace.isTrusted(folder) : Promise.resolve(false);
  }

  /** All but `registerTaskProvider`, which is another name for that of `tasks`. */
  api(extension: Extension): Omit<Api, "registerTaskProvider"> {
    const part = this;
    const { documents, files, configuration, host } = this;
    const { workspace } = host.init;
    const window = host.window.documents;
    return extend(extend(this.notebooks.workspaceApi(extension), this.timelines.api(extension)), {
      fs: files.fs,
      get rootPath() {
        return part.list[0]?.uri.fsPath;
      },
      get workspaceFolders() {
        return part.list.length ? part.list : undefined;
      },
      name: workspace.name,
      workspaceFile: workspace.file as vscode.Uri | undefined,
      isAgentManaged: false,
      onDidChangeWorkspaceFolders: extension.event(this.foldersChanged.event),
      getWorkspaceFolder: (uri: vscode.Uri) => this.folderOf(asUri(uri)),
      asRelativePath: (what: string | vscode.Uri, withFolder?: boolean) => this.relativePath(what, withFolder),
      updateWorkspaceFolders: (start: number, remove: number | undefined | null, ...add: { readonly uri: vscode.Uri; readonly name?: string }[]) => this.updateFolders(start, remove, add),
      createFileSystemWatcher: (pattern: vscode.GlobPattern, ignoreCreate?: boolean, ignoreChange?: boolean, ignoreDelete?: boolean) => files.createWatcher(extension, pattern, ignoreCreate, ignoreChange, ignoreDelete),
      // Null for `exclude` means that nothing is left out, undefined that the settings say what is.
      findFiles: async (include: vscode.GlobPattern, exclude?: vscode.GlobPattern | null, limit?: number, token?: vscode.CancellationToken) => {
        const search = host.window.files.find(patternData(include), exclude ? patternData(exclude) : exclude === null ? null : undefined, limit, token as never) as Promise<vscode.Uri[]>;
        // Whoever gives up on it gets no error.
        return search.catch((error: unknown) => (token?.isCancellationRequested ? [] : Promise.reject(error)));
      },
      save: async (uri: vscode.Uri) => ((await window.save(asUri(uri))) ? uri : undefined),
      saveAs: async (uri: vscode.Uri) => (await window.saveAs(asUri(uri))) as vscode.Uri | undefined,
      saveAll: (untitledToo = false) => window.saveAll(untitledToo),
      applyEdit: async (edit: vscode.WorkspaceEdit, metadata?: vscode.WorkspaceEditMetadata) => window.applyEdit(await fromWorkspaceEdit(edit), { isRefactoring: metadata?.isRefactoring, work: currentWork() }),
      get textDocuments() {
        return documents.list;
      },
      openTextDocument: ((what?: string | vscode.Uri | { language?: string; content?: string; encoding?: string }, options?: { encoding?: string }) => documents.open(what, options)) as Api["openTextDocument"],
      registerTextDocumentContentProvider: (scheme: string, provider: vscode.TextDocumentContentProvider) => documents.registerContentProvider(extension, scheme, provider),
      onDidOpenTextDocument: extension.event(documents.opened.event),
      onDidCloseTextDocument: extension.event(documents.closed.event),
      onDidChangeTextDocument: extension.event(documents.changed.event),
      onWillSaveTextDocument: documents.onWillSave(extension),
      onDidSaveTextDocument: extension.event(documents.saved.event),
      ...files.events(extension),
      getConfiguration: (section?: string, scope?: vscode.ConfigurationScope | null) => configuration.get(section, scope),
      onDidChangeConfiguration: configuration.onDidChange(extension),
      registerFileSystemProvider: (scheme: string, provider: vscode.FileSystemProvider, options?: { readonly isReadonly?: boolean | vscode.MarkdownString; readonly isCaseSensitive?: boolean }) => files.registerProvider(extension, scheme, provider, options),
      get isTrusted() {
        return part.trusted;
      },
      onDidGrantWorkspaceTrust: extension.event(this.trustGranted.event),
      decode: (content: Uint8Array, options: { readonly encoding?: string; readonly uri?: vscode.Uri } = {}) => window.decode(content, { encoding: options.encoding, uri: options.uri }),
      encode: (content: string, options: { readonly encoding?: string; readonly uri?: vscode.Uri } = {}) => window.encode(content, { encoding: options.encoding, uri: options.uri }).then(asBuffer),
    } satisfies Partial<Api>);
  }
}
