// Keeps the Rust file index of the workspace folder (behind Quick Open)
// open, current with the watcher, and in step with the settings it uses.

import { fileIndexChanges, fileIndexOpen, type FileIndexOptions } from "../../platform/ipc";
import { excludeSpecs, type GlobExpression } from "./queries";
import { configuration } from "../config/configuration";
import { mainLog } from "../output/output";
import { onDidFilesChange, workspaceFolder } from "../workspace";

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
  const folder = workspaceFolder();
  if (!folder) return;
  const open = () => fileIndexOpen(folder, options(folder)).catch((err) => mainLog.error(`Cannot index ${folder}: ${err?.message ?? err}`));
  void open();
  configuration.onDidChange((e) => {
    if (SETTINGS.some((key) => e.affects(key))) void open();
  });
  onDidFilesChange((changes) => {
    const relevant = changes.filter((c) => c.kind !== "changed");
    if (relevant.length) void fileIndexChanges(folder, relevant).catch(() => {});
  });
}
