// The window's workspace (SRS WB-2, WB-3): nothing, one folder, or a
// `.code-workspace` file with any number of folders. It loads the settings
// layers, watches every folder, and says which folder a file belongs to.

import { signal } from "@preact/signals";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Emitter } from "../base/event";
import { t } from "../base/l10n";
import { basename, isEqualOrParent, join, relative } from "../base/paths";
import { readTextFile, watch, windowSetRoots, writeTextFile, type FileChange } from "../platform/ipc";
import { textFiles } from "../editor-core/textFiles";
import { configuration } from "./config/configuration";
import { createContextKey } from "./context";
import { product } from "./product";
import { tildify } from "./ui/paths";
import { mainLog } from "./output/output";
import { folderContaining, parseWorkspace } from "./workspaceFile";

export type WorkbenchState = "empty" | "folder" | "workspace";

export interface WorkspaceFolder {
  /** Absolute. */
  path: string;
  name: string;
  index: number;
}

const changeEmitter = new Emitter<readonly FileChange[]>();
/** Changes on disk inside the workspace folders, made here or elsewhere. */
export const onDidFilesChange = changeEmitter.event;

/** The folders this window shows, in order; set as it starts. */
export const workspaceFolders = signal<readonly WorkspaceFolder[]>([]);

/** The `.code-workspace` file's data (`tasks`, `launch`, `extensions` ...). */
export const workspaceData = signal<Record<string, unknown>>({});

export function workbenchState(): WorkbenchState {
  const kind = product.target?.kind;
  return kind === "workspace" ? "workspace" : kind === "folder" ? "folder" : "empty";
}

/** The `.code-workspace` file, in a workspace window. */
export function workspaceFile(): string | undefined {
  return product.target?.kind === "workspace" ? product.target.path : undefined;
}

export function isUntitledWorkspace(): boolean {
  return product.target?.kind === "workspace" && product.target.untitled;
}

/** The first folder: the folder of a one-folder window. */
export function workspaceFolder(): string | undefined {
  return workspaceFolders.peek()[0]?.path;
}

/** The folder that contains `path` (the innermost, if folders nest). */
export function folderOf(path: string): WorkspaceFolder | undefined {
  return folderContaining(workspaceFolders.peek(), path);
}

/** `path` relative to its folder, with forward slashes. */
export function workspaceRelative(path: string): string | undefined {
  const folder = folderOf(path);
  return folder ? relative(folder.path, path) : undefined;
}

/**
 * How to show a path: relative inside the folder, "folder • relative" when
 * the window has several, else with "~".
 */
export function relativeLabel(path: string): string {
  const folder = folderOf(path);
  const rel = folder ? relative(folder.path, path) : undefined;
  if (!folder || rel === undefined) return tildify(path);
  if (workspaceFolders.peek().length > 1) return rel ? `${folder.name} • ${rel}` : folder.name;
  return rel !== "" ? rel : tildify(path);
}

/** The window's name: the folder's, or "team (Workspace)". */
export function workspaceName(): string | undefined {
  const target = product.target;
  if (!target || target.kind === "file") return undefined;
  if (target.kind === "workspace") return t("{0} (Workspace)", target.untitled ? t("Untitled") : target.name);
  return basename(target.path);
}

function settingsFile(folder: string): string {
  return join(folder, ".vscode", "settings.json");
}

const stopWatches = new Map<string, () => void>();

async function startWatcher(folder: string, onChange: (changes: readonly FileChange[]) => void): Promise<void> {
  stopWatches.get(folder)?.();
  stopWatches.delete(folder);
  const exclude = configuration.get<Record<string, boolean>>("files.watcherExclude", { resource: folder }) ?? {};
  const globs = Object.entries(exclude)
    .filter(([, on]) => on)
    .map(([glob]) => glob);
  try {
    stopWatches.set(folder, await watch(folder, globs, onChange));
  } catch (err) {
    mainLog.error(`Cannot watch ${folder}: ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  }
}

/** Changes on disk: to open files, to listeners, and to settings files. */
function changesIn(folder: string, changes: readonly FileChange[]): void {
  textFiles.diskChanged(changes);
  changeEmitter.fire(changes);
  const touched = (file: string) => changes.some((c) => isEqualOrParent(file, c.path));
  const state = workbenchState();
  if (touched(settingsFile(folder))) {
    const reload = state === "workspace" ? configuration.reload("folder", folder) : configuration.reload("workspace");
    void reload.catch((err) => mainLog.error(`Cannot read ${settingsFile(folder)}: ${err}`));
  }
  const file = workspaceFile();
  if (file && touched(file)) void workspaceFileChanged();
}

let workspaceText: string | undefined;

/** Reads the workspace file again: new settings apply; a new list of folders reloads the window. */
async function workspaceFileChanged(): Promise<void> {
  const file = workspaceFile();
  if (!file) return;
  const text = (await readTextFile(file).catch(() => null)) ?? null;
  if (text === null || text === workspaceText) return;
  workspaceText = text;
  const parsed = parseWorkspace(text, file);
  workspaceData.value = parsed.data;
  const before = workspaceFolders.peek().map((f) => `${f.path}\0${f.name}`).join("\n");
  const after = parsed.folders.map((f) => `${f.path}\0${f.name}`).join("\n");
  if (before !== after) {
    mainLog.info("The workspace's folders changed; reloading the window.");
    const { flushSession } = await import("./session/session");
    await flushSession();
    location.reload();
    return;
  }
  await configuration.reload("workspace").catch((err) => mainLog.error(`Cannot read ${file}: ${err}`));
}

/**
 * Changes the workspace file (`edit` gets and returns its text); a change to
 * its folders reloads the window, which keeps its editors and backups.
 */
export async function updateWorkspaceFile(edit: (text: string, file: string) => string): Promise<boolean> {
  const file = workspaceFile();
  if (!file) return false;
  const text = (await readTextFile(file).catch(() => null)) ?? "";
  const next = edit(text, file);
  if (next === text) return false;
  // Ours: the watcher need not handle it.
  workspaceText = next;
  await writeTextFile(file, next, { mkdirp: true });
  const { flushSession } = await import("./session/session");
  await flushSession();
  location.reload();
  return true;
}

/** Loads the folders and their settings, and starts watching them. */
export async function startWorkspace(): Promise<void> {
  const target = product.target;
  if (target?.kind === "folder") {
    workspaceFolders.value = [{ path: target.path, name: basename(target.path), index: 0 }];
    await configuration
      .loadWorkspace(settingsFile(target.path))
      .catch((err) => mainLog.error(`Cannot read workspace settings: ${err?.message ?? err}`));
  } else if (target?.kind === "workspace") {
    const text = (await readTextFile(target.path).catch(() => null)) ?? "";
    workspaceText = text;
    const parsed = parseWorkspace(text, target.path);
    if (parsed.errors) mainLog.warn(`${target.path} has ${parsed.errors} syntax error(s); reading what it can.`);
    workspaceFolders.value = parsed.folders.map((f, index) => ({ ...f, index }));
    workspaceData.value = parsed.data;
    await configuration.loadWorkspace(target.path, "settings").catch((err) => mainLog.error(`Cannot read workspace settings: ${err?.message ?? err}`));
    await configuration.loadFolders(parsed.folders.map((f) => ({ folder: f.path, path: settingsFile(f.path) })));
    void windowSetRoots(parsed.folders.map((f) => f.path)).catch(() => undefined);
    // A workspace file outside its folders is not watched: read it again when the window comes back.
    if (!folderOf(target.path)) {
      void getCurrentWindow().onFocusChanged(({ payload: focused }) => {
        if (focused) void workspaceFileChanged();
      });
    }
  }
  const folders = workspaceFolders.peek();
  createContextKey("workspaceFolderCount", folders.length);
  await Promise.all(folders.map((f) => startWatcher(f.path, (changes) => changesIn(f.path, changes))));
  configuration.onDidChange((e) => {
    if (e.affects("files.watcherExclude")) for (const f of folders) void startWatcher(f.path, (changes) => changesIn(f.path, changes));
  });
}
