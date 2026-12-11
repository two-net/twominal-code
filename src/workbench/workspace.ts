// The window's workspace: the folder it shows (if any), the file watcher on
// it, and the folder's `.vscode/settings.json`.

import { Emitter } from "../base/event";
import { basename, isEqualOrParent, join, relative } from "../base/paths";
import { watch, type FileChange } from "../platform/ipc";
import { textFiles } from "../editor-core/textFiles";
import { configuration } from "./config/configuration";
import { product } from "./product";
import { tildify } from "./ui/paths";
import { mainLog } from "./output/output";

const changeEmitter = new Emitter<readonly FileChange[]>();
/** Changes on disk inside the workspace folder, made here or elsewhere. */
export const onDidFilesChange = changeEmitter.event;

/** The folder this window shows, if it shows one. */
export function workspaceFolder(): string | undefined {
  return product.target?.kind === "folder" ? product.target.path : undefined;
}

/** `path` relative to the workspace folder, with forward slashes. */
export function workspaceRelative(path: string): string | undefined {
  const folder = workspaceFolder();
  return folder ? relative(folder, path) : undefined;
}

/** How to show a path: relative inside the workspace, else with "~". */
export function relativeLabel(path: string): string {
  const rel = workspaceRelative(path);
  return rel !== undefined && rel !== "" ? rel : tildify(path);
}

export function workspaceName(): string | undefined {
  const folder = workspaceFolder();
  return folder ? basename(folder) : undefined;
}

function settingsFile(folder: string): string {
  return join(folder, ".vscode", "settings.json");
}

let stopWatch: (() => void) | undefined;

async function startWatcher(folder: string): Promise<void> {
  stopWatch?.();
  stopWatch = undefined;
  const exclude = configuration.get<Record<string, boolean>>("files.watcherExclude", { resource: folder }) ?? {};
  const globs = Object.entries(exclude)
    .filter(([, on]) => on)
    .map(([glob]) => glob);
  try {
    stopWatch = await watch(folder, globs, (changes) => {
      textFiles.diskChanged(changes);
      changeEmitter.fire(changes);
      const settings = settingsFile(folder);
      if (changes.some((c) => isEqualOrParent(settings, c.path))) {
        void configuration.loadWorkspace(settings).catch((err) => mainLog.error(`Cannot read ${settings}: ${err}`));
      }
    });
  } catch (err) {
    mainLog.error(`Cannot watch ${folder}: ${err instanceof Error ? err.message : JSON.stringify(err)}`);
  }
}

/** Loads the folder's settings and starts watching it. */
export async function startWorkspace(): Promise<void> {
  const folder = workspaceFolder();
  if (!folder) return;
  await configuration
    .loadWorkspace(settingsFile(folder))
    .catch((err) => mainLog.error(`Cannot read workspace settings: ${err?.message ?? err}`));
  await startWatcher(folder);
  configuration.onDidChange((e) => {
    if (e.affects("files.watcherExclude")) void startWatcher(folder);
  });
}
