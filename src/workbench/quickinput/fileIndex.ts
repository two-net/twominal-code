// Keeps the Rust file index of each workspace folder (behind Quick Open)
// open, current with the watcher, and in step with the settings it uses.

import { fileIndexChanges, fileIndexOpen, type FileIndexOptions } from "../../platform/ipc";
import { excludeSpecs, type GlobExpression } from "./queries";
import { configuration } from "../config/configuration";
import { mainLog } from "../output/output";
import { isEqualOrParent } from "../../base/paths";
import { onDidFilesChange, workspaceFolders } from "../workspace";

const SETTINGS = [
  "files.exclude",
  "search.exclude",
  "search.useIgnoreFiles",
  "search.useGlobalIgnoreFiles",
  "search.useParentIgnoreFiles",
  "search.followSymlinks",
];

function options(folder: string): FileIndexOptions {
  const get = <T>(key: string, fallback: T) => configuration.get<T>(key, { resource: folder }) ?? fallback;
  return {
    excludes: excludeSpecs(get<GlobExpression>("files.exclude", {}), get<GlobExpression>("search.exclude", {})),
    useIgnoreFiles: get("search.useIgnoreFiles", true),
    useGlobalIgnoreFiles: get("search.useGlobalIgnoreFiles", false),
    useParentIgnoreFiles: get("search.useParentIgnoreFiles", false),
    followSymlinks: get("search.followSymlinks", true),
  };
}

export function startFileIndex(): void {
  const folders = workspaceFolders.peek().map((f) => f.path);
  if (folders.length === 0) return;
  const open = (folder: string) => fileIndexOpen(folder, options(folder)).catch((err) => mainLog.error(`Cannot index ${folder}: ${err?.message ?? err}`));
  for (const folder of folders) void open(folder);
  configuration.onDidChange((e) => {
    if (SETTINGS.some((key) => e.affects(key))) for (const folder of folders) void open(folder);
  });
  onDidFilesChange((changes) => {
    const relevant = changes.filter((c) => c.kind !== "changed");
    // Each folder's index takes the changes inside it (folders may nest).
    for (const folder of folders) {
      const inside = relevant.filter((c) => isEqualOrParent(c.path, folder));
      if (inside.length) void fileIndexChanges(folder, inside).catch(() => {});
    }
  });
}
