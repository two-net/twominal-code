// Typed client for the Rust services (src-tauri/src). No logic lives here:
// each function is one command.

import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface AppPaths {
  userDir: string;
  dataDir: string;
  logDir: string;
  homeDir: string | null;
}

export interface WindowTarget {
  path: string;
  name: string;
  /** "workspace": a `.code-workspace` file. */
  kind: "folder" | "file" | "workspace";
  exists: boolean;
  /** A workspace the app keeps for the window (Add Folder made it). */
  untitled: boolean;
}

export interface WindowContext {
  productName: string;
  version: string;
  os: string;
  label: string;
  target: WindowTarget | null;
  paths: AppPaths;
  /** Names this window's saved state and backups. */
  workspaceId: string | null;
  /** Files to open as the workbench starts. */
  filesToOpen: string[];
  /** Every extension is disabled (SRS EXT-14). */
  safeMode: boolean;
  /** The page before this one ended by itself (SRS REL-2). */
  recovered: boolean;
}

export const windowContext = () => invoke<WindowContext>("window_context");
/** Folders open in their own windows; files in the window of their folder, or their own. */
export const openPaths = (paths: string[]) => invoke<void>("open_paths", { paths });
export const newWindow = () => invoke<void>("new_window");
export const closeWindow = () => invoke<void>("close_window");
/**
 * Points this window at a folder or workspace file, or at none. "reload":
 * start over with it; "focused": another window already shows it and came
 * to the front. `migrate` keeps the window's layout, editors and backups.
 */
export const setWindowFolder = (path: string | null, migrate = false) =>
  invoke<"reload" | "focused">("set_window_folder", { path, migrate });
/** Links to the app that this window is to open. Each is given once. */
export const linksTake = () => invoke<string[]>("links_take");
export const onLinksArrived = (listener: () => void) => listen("links-arrived", listener);
/** A workspace window's folders, so that `twc <file>` inside them opens here. */
export const windowSetRoots = (roots: string[]) => invoke<void>("window_set_roots", { roots });

export type AppearanceMode = "system" | "dark" | "light";

/** Makes the whole app dark or light, or has it follow the system. */
export const appearanceSetMode = (mode: AppearanceMode) => invoke<void>("appearance_set_mode", { mode });

/** The Open… panel: files and folders together on macOS, files elsewhere. */
export const pickOpenPaths = () => invoke<string[]>("pick_open_paths");

// ---- Recently opened ----

export interface Recent {
  path: string;
  kind: "folder" | "file" | "workspace";
}

export const recentList = () => invoke<Recent[]>("recent_list");
export const recentAdd = (path: string, kind: Recent["kind"]) => invoke<void>("recent_add", { path, kind });
export const recentRemove = (path: string) => invoke<void>("recent_remove", { path });
export const recentClear = () => invoke<void>("recent_clear");

// ---- What the workbench keeps for every window ----

export const appStateRead = () => invoke<Record<string, unknown>>("app_state_read");
/** Null takes it away. */
export const appStateWrite = (key: string, value: unknown) => invoke<void>("app_state_write", { key, value: value ?? null });
/** `window` is the label of the one that changed it. */
export const onAppStateChanged = (listener: (changed: { window: string; key: string; value: unknown }) => void) => listen<{ window: string; key: string; value: unknown }>("app-state-changed", ({ payload }) => listener(payload));

// ---- Files ----

export interface Stat {
  kind: "file" | "directory" | "other";
  size: number;
  /** Milliseconds since the epoch, with sub-millisecond precision. */
  mtime: number;
  readonly: boolean;
  symlink: boolean;
}

/** The error every platform command rejects with. */
export interface PlatformError {
  code: string;
  message: string;
}

export function isPlatformError(err: unknown, code?: string): err is PlatformError {
  return (
    typeof err === "object" &&
    err !== null &&
    typeof (err as PlatformError).code === "string" &&
    (code === undefined || (err as PlatformError).code === code)
  );
}

export function errorMessage(err: unknown): string {
  if (isPlatformError(err)) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

export const stat = (path: string) => invoke<Stat>("fs_stat", { path });

export async function readFile(path: string): Promise<Uint8Array> {
  const buffer = await invoke<ArrayBuffer>("fs_read", { path });
  return new Uint8Array(buffer);
}

export interface WriteOptions {
  /** Fail with `EEXIST` rather than replace an existing file. */
  noOverwrite?: boolean;
  /** Create missing parent folders. */
  mkdirp?: boolean;
  /** Fail with `ECONFLICT` unless the file on disk still has this version. */
  expect?: { mtime: number; size: number };
  /** Be done only when it is on the disk, before anything that is written later. */
  sync?: boolean;
}

export function writeFile(path: string, contents: Uint8Array, options: WriteOptions = {}) {
  const headers: Record<string, string> = { "x-path": encodeURIComponent(path) };
  if (options.noOverwrite) headers["x-no-overwrite"] = "1";
  if (options.mkdirp) headers["x-mkdirp"] = "1";
  if (options.sync) headers["x-sync"] = "1";
  if (options.expect) {
    headers["x-etag-mtime"] = String(options.expect.mtime);
    headers["x-etag-size"] = String(options.expect.size);
  }
  return invoke<Stat>("fs_write", contents, { headers });
}

export interface DirEntry {
  name: string;
  /** For a symbolic link, what its target is. */
  kind: Stat["kind"];
  symlink: boolean;
}

/** Where each path leads with every symbolic link followed, also for files that do not exist yet. */
export const realPaths = (paths: string[]) => invoke<string[]>("fs_realpath", { paths });

export const listDir = (path: string) => invoke<DirEntry[]>("fs_list", { path });
export const mkdir = (path: string, recursive = false) => invoke<void>("fs_mkdir", { path, recursive });
/** Renames or moves. Without `overwrite`, an existing target fails with `EEXIST`. */
export const rename = (from: string, to: string, overwrite = false) =>
  invoke<void>("fs_rename", { from, to, overwrite });
export const copy = (from: string, to: string, overwrite = false) =>
  invoke<void>("fs_copy", { from, to, overwrite });
/** To the trash, or with `useTrash` off, for good. */
export const deletePath = (path: string, useTrash: boolean) => invoke<void>("fs_delete", { path, useTrash });

/** Encodes text in a legacy encoding, by WHATWG label (e.g. "windows-1252"). */
export async function encodeText(encoding: string, text: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>("text_encode", { encoding, text }));
}

// ---- Watching ----

export interface FileChange {
  kind: "added" | "changed" | "deleted";
  path: string;
}

let nextWatchId = 1;

/**
 * Watches a folder and, if `recursive`, everything in it. `excludes` are
 * globs relative to the folder. Returns a function that stops the watch.
 */
export async function watch(
  path: string,
  excludes: string[],
  onChanges: (changes: FileChange[]) => void,
  recursive = true,
): Promise<() => void> {
  const id = nextWatchId++;
  const channel = new Channel<FileChange[]>();
  channel.onmessage = onChanges;
  await invoke<void>("watch_start", { id, path, excludes, recursive, channel });
  return () => void invoke<void>("watch_stop", { id });
}

// ---- Session (state and hot-exit backups of this window's workspace) ----

export const workspaceStateRead = () => invoke<unknown>("workspace_state_read");
export const workspaceStateWrite = (state: unknown) => invoke<void>("workspace_state_write", { state });

export interface Backup<M = Record<string, unknown>> {
  /** The editor's resource, e.g. "file:///a.ts" or "untitled:Untitled-1". */
  key: string;
  meta: M;
  content: string;
}

/** What comes before the text in a backup: one line that says whose it is. */
export const backupHead = (key: string, meta: unknown): string => `${JSON.stringify({ key, meta })}\n`;
/** Keeps a backup: its head and the text, as UTF-8. */
export const backupWrite = (backup: Uint8Array) => invoke<void>("backup_write", backup);
export const backupDelete = (key: string) => invoke<void>("backup_delete", { key });
export const backupList = <M = Record<string, unknown>>() => invoke<Backup<M>[]>("backup_list");

/** Quits the app; every window saves first. */
export const appQuit = () => invoke<void>("app_quit");
export interface FontFamily {
  name: string;
  monospaced: boolean;
}
/** The fonts that are installed, by name. */
export const fontsList = () => invoke<FontFamily[]>("fonts_list");

/** Whether a screen reader reads what is on the screen. */
/** Null where the system does not say. */
export const screenReaderOn = () => invoke<boolean | null>("screen_reader_on");

/** The files on the system's clipboard, in the order in which they were chosen. */
export const clipboardFiles = () => invoke<string[]>("clipboard_files");
export const clipboardSetFiles = (paths: readonly string[]) => invoke<void>("clipboard_set_files", { paths });
/** The files of the last drag, for a page that something was just dropped on. `drop` is the number that Windows needs (src/workbench/ui/systemDrop.ts). */
export const droppedFiles = (drop: number) => invoke<string[]>("dropped_files", { drop });

/** Puts `twc` on the user's PATH, or takes it away. A dialog says how it went. */
export const shellCommandInstall = () => invoke<void>("shell_command_install");
export const shellCommandUninstall = () => invoke<void>("shell_command_uninstall");
/** Every other window saves, as for a quit, and the app starts over in safe mode. */
export const restartSafeMode = () => invoke<void>("restart_safe_mode");
/** Shows the app log in the file manager. */
export const openLogs = () => invoke<void>("open_logs");
/** This window got the quit request and is saving. */
export const quitAck = () => invoke<void>("quit_ack");
/** This window is ready for the app to quit, or (false) the user cancelled. */
export const quitReply = (proceed: boolean) => invoke<void>("quit_reply", { proceed });

// ---- Updates of the app (SRS UPD-1) ----

/** Where an update of the app is. `page` is the release's page on GitHub. */
export type UpdateStatus =
  /** This build does not update itself: one in development, or the one to try. */
  | { kind: "disabled" }
  /** Nothing newer is known. `error` says why the last try failed. */
  | { kind: "idle"; error: string | null }
  | { kind: "checking" }
  /** A newer version that the app cannot install itself. */
  | { kind: "available"; version: string; page: string }
  | { kind: "downloading"; version: string; page: string; percent: number | null }
  /** Downloaded and verified: restarting installs it. */
  | { kind: "ready"; version: string; page: string };

export const updateState = () => invoke<UpdateStatus>("update_state");
/** Asks the newest release: `now` always, `start` unless this run of the app has an answer, `daily` unless it has one of the last day. */
export const updateCheck = (when: "now" | "start" | "daily") => invoke<UpdateStatus>("update_check", { when });
/** Every window saves, as for a quit, and the app starts again as the new version. */
export const updateRestart = () => invoke<void>("update_restart");
/** Calls `listener` in every window when the status changes. */
export const onUpdateState = (listener: (status: UpdateStatus) => void): Promise<() => void> => listen<UpdateStatus>("update-state", ({ payload }) => listener(payload));

// ---- Git ----

export interface GitFound {
  path: string;
  version: string;
}

export interface GitHead {
  /** The branch; null when detached. */
  branch: string | null;
  /** The commit; null before the first one. */
  commit: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
}

export interface GitFileStatus {
  /** Relative to the repository root, with forward slashes. */
  path: string;
  origPath?: string;
  /** The index's object id for the file, when it has one. */
  indexHash?: string;
  /** Git's X and Y letters: "M.", ".D", "??", "UU" ... */
  xy: string;
}

export interface GitStatus {
  head: GitHead;
  files: GitFileStatus[];
  /** Ignored files and folders (folders end with "/"). */
  ignored: string[];
}

export interface GitRef {
  name: string;
  kind: "head" | "remote" | "tag";
  commit: string;
  current: boolean;
}

/** A commit that changed a file. Paths are relative to the root. */
export interface GitFileCommit {
  hash: string;
  /** None for the first commit. */
  parent: string | null;
  author: string;
  authored: number;
  committed: number;
  message: string;
  /** What the file was called after it, and before: null if the commit added it. */
  path: string;
  before: string | null;
  deleted: boolean;
}

/** The first of `candidates` (the `git.path` setting) that runs, else git on the PATH. */
export const gitFind = (candidates: string[]) => invoke<GitFound | null>("git_find", { candidates });
/** The repository containing `path`, named as `path` names it. */
export const gitRoot = (git: string, path: string) => invoke<string | null>("git_root", { git, path });
/** The repositories in a folder's subfolders, `depth` levels down at most (-1: no limit), not entering folders named in `ignored`. */
export const gitScan = (git: string, folder: string, depth: number, ignored: string[]) => invoke<string[]>("git_scan", { git, folder, depth, ignored });
export const gitInit = (git: string, path: string) => invoke<void>("git_init", { git, path });
export const gitStatus = (git: string, root: string) => invoke<GitStatus>("git_status", { git, root });
/** A file's content at `rev` ("HEAD", or "" for the index). */
export const gitShow = (git: string, root: string, rev: string, path: string) =>
  invoke<ArrayBuffer>("git_show", { git, root, rev, path }).then((buffer) => new Uint8Array(buffer));
export const gitStage = (git: string, root: string, paths: string[]) => invoke<void>("git_stage", { git, root, paths });
export const gitUnstage = (git: string, root: string, paths: string[]) => invoke<void>("git_unstage", { git, root, paths });
/** Puts tracked files back as the index has them. */
export const gitDiscard = (git: string, root: string, paths: string[]) => invoke<void>("git_discard", { git, root, paths });
export const gitCommit = (git: string, root: string, message: string, amend: boolean, all: boolean) =>
  invoke<void>("git_commit", { git, root, message, amend, all });
/** Undoes the last commit, keeping its changes staged; resolves with its message. */
export const gitUndoCommit = (git: string, root: string) => invoke<string>("git_undo_commit", { git, root });
export const gitRefs = (git: string, root: string) => invoke<GitRef[]>("git_refs", { git, root });
/** The newest commits that changed a file. `path` is relative to the root, with forward slashes. */
export const gitFileHistory = (git: string, root: string, path: string, limit: number) => invoke<GitFileCommit[]>("git_file_history", { git, root, path, limit });
export const gitCheckout = (git: string, root: string, target: string, options: { detach?: boolean; track?: boolean } = {}) =>
  invoke<void>("git_checkout", { git, root, target, detach: !!options.detach, track: !!options.track });
export const gitCreateBranch = (git: string, root: string, name: string, from?: string) =>
  invoke<void>("git_create_branch", { git, root, name, from: from ?? null });

/** A commit in the Graph view. */
export interface GitGraphCommit {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  /** Milliseconds since 1970. */
  authored: number;
  /** Full names: "refs/heads/main", "refs/remotes/origin/main", "refs/tags/v1". */
  refs: string[];
  message: string;
}

/** What a commit changed in a file, since its first parent. */
export interface GitCommitChange {
  /** A, M, D, R, C or T. */
  status: string;
  /** Relative to the root, with forward slashes. */
  path: string;
  origPath?: string;
}

export interface GitRemote {
  name: string;
  fetchUrl: string | null;
  pushUrl: string | null;
}

/** The newest commits of `revisions`, or of every branch and tag with `all`, newest first. */
export const gitGraph = (git: string, root: string, revisions: string[], options: { all?: boolean; limit: number; skip: number }) =>
  invoke<GitGraphCommit[]>("git_graph", { git, root, revisions, all: !!options.all, limit: options.limit, skip: options.skip });
/** Where two branches went apart, if they did. */
export const gitMergeBase = (git: string, root: string, one: string, other: string) => invoke<string | null>("git_merge_base", { git, root, one, other });
export const gitCommitChanges = (git: string, root: string, commit: string) => invoke<GitCommitChange[]>("git_commit_changes", { git, root, commit });
export const gitRemotes = (git: string, root: string) => invoke<GitRemote[]>("git_remotes", { git, root });
/** From the branch's remote, or from all of them. */
export const gitFetch = (git: string, root: string, all: boolean) => invoke<void>("git_fetch", { git, root, all });
export const gitPull = (git: string, root: string, rebase: boolean) => invoke<void>("git_pull", { git, root, rebase });
/** The branch to its upstream. */
export const gitPush = (git: string, root: string) => invoke<void>("git_push", { git, root });
/** The branch to a remote for the first time, which it then follows. */
export const gitPublish = (git: string, root: string, remote: string) => invoke<void>("git_publish", { git, root, remote });
/** Pull, then push what is still ahead. */
export const gitSync = (git: string, root: string, rebase: boolean) => invoke<void>("git_sync", { git, root, rebase });

/**
 * The working copy as it is now, kept apart from the repository. `store` names
 * a caller's snapshots: the ones it compares have to be in the same.
 */
export interface GitSnapshot {
  tree: string;
  large: Record<string, string>;
}

export interface GitSnapshotChange {
  /** Relative to the root, with `/`. */
  path: string;
  kind: "added" | "changed" | "deleted";
  /** Whether the file can be read back from the snapshots. */
  kept: boolean;
}

export const gitSnapshot = (git: string, root: string, store: string) => invoke<GitSnapshot>("git_snapshot", { git, root, store });
export const gitSnapshotChanges = (git: string, root: string, store: string, from: GitSnapshot, to: GitSnapshot) =>
  invoke<GitSnapshotChange[]>("git_snapshot_changes", { git, root, store, from, to });
export const gitSnapshotShow = (git: string, root: string, store: string, snapshot: GitSnapshot, path: string) =>
  invoke<ArrayBuffer>("git_snapshot_show", { git, root, store, snapshot, path }).then((buffer) => new Uint8Array(buffer));
export const gitSnapshotDrop = (store: string) => invoke<void>("git_snapshot_drop", { store });

/** A new worktree at `path`, on a new branch from the last commit. */
export const gitWorktreeAdd = (git: string, root: string, path: string, branch: string) =>
  invoke<void>("git_worktree_add", { git, root, path, branch });
/** Removes a worktree with everything in it, and its branch. */
export const gitWorktreeRemove = (git: string, root: string, path: string, branch?: string) =>
  invoke<void>("git_worktree_remove", { git, root, path, branch: branch ?? null });
/** Merges a branch, with `squash` as staged changes. Resolves to the files with conflicts. */
export const gitMerge = (git: string, root: string, branch: string, squash: boolean) =>
  invoke<string[]>("git_merge", { git, root, branch, squash });
/** How many commits a branch has that are not in what is checked out at `root`. */
export const gitAhead = (git: string, root: string, branch: string) => invoke<number>("git_ahead", { git, root, branch });
/** Back to before a merge that has conflicts. */
export const gitMergeAbort = (git: string, root: string) => invoke<void>("git_merge_abort", { git, root });

// ---- Terminals ----

export interface TerminalSpawnOptions {
  /** A path or a name on the PATH; the user's shell if none. */
  shell?: string;
  args?: string[];
  cwd?: string;
  /** Variables to set; null removes one. */
  env?: Record<string, string | null>;
  /** The environment is only `env`. */
  strictEnv?: boolean;
  /** What extensions change after that, in this order. */
  changes?: EnvironmentChange[];
  /** Has the shell say what it runs. `env` is for our script (src-tauri/shell/env.sh). */
  integration?: { nonce: string; env: string };
  cols: number;
  rows: number;
}

export interface EnvironmentChange {
  name: string;
  kind: "replace" | "append" | "prepend";
  value: string;
}

export interface SpawnedTerminal {
  id: number;
  pid: number | null;
  shell: string;
  args: string[];
  /** The shell runs our script. */
  integrated: boolean;
  /** Of Windows, whose builds treat a terminal differently; null elsewhere. */
  windowsBuild: number | null;
}

/** Starts a terminal. Output comes to `onData` as bytes; its exit code to `onExit`. */
export function terminalSpawn(
  options: TerminalSpawnOptions,
  onData: (bytes: Uint8Array) => void,
  onExit: (code: number | null) => void,
): Promise<SpawnedTerminal> {
  const data = new Channel<ArrayBuffer>();
  data.onmessage = (buffer) => onData(new Uint8Array(buffer));
  const exit = new Channel<number | null>();
  exit.onmessage = onExit;
  return invoke<SpawnedTerminal>("terminal_spawn", { options, onData: data, onExit: exit });
}

export const terminalWrite = (id: number, data: string) => invoke<void>("terminal_write", { id, data });
export const terminalResize = (id: number, cols: number, rows: number) => invoke<void>("terminal_resize", { id, cols, rows });
export const terminalKill = (id: number) => invoke<void>("terminal_kill", { id });
export interface TerminalProcessInfo {
  /** The foreground program, e.g. "zsh" or "node". */
  name: string | null;
  /** The shell's current folder. */
  cwd: string | null;
}
export const terminalProcess = (id: number) => invoke<TerminalProcessInfo>("terminal_process", { id });
/** Ends the terminals a previous load of this page left. */
export const terminalKillWindow = () => invoke<void>("terminal_kill_window");
/** Which programs can run: each as a path, or null. */
export const terminalWhich = (programs: string[]) => invoke<(string | null)[]>("terminal_which", { programs });
export const terminalDefaultShell = () => invoke<string>("terminal_default_shell");
/** The login shell's environment, which terminals and tasks start with. */
export const loginEnv = () => invoke<Record<string, string>>("env_login");

// ---- Menu ----

/** Opens the menu with this letter, or goes to the menu bar. Only on Windows. */
export const menuOpen = (letter: string | null) => invoke<void>("menu_open", { letter });
/** The keys menu items show, by command ("Shift+Cmd+P"). */
export const menuSetAccelerators = (accelerators: Record<string, string>) => invoke<void>("menu_set_accelerators", { accelerators });

// ---- File index (Quick Open) ----

export interface ExcludeSpec {
  pattern: string;
  /** A sibling, with `$(basename)`, that must exist for the pattern to apply. */
  when?: string;
}

export interface FileIndexOptions {
  excludes: ExcludeSpec[];
  useIgnoreFiles: boolean;
  useGlobalIgnoreFiles: boolean;
  useParentIgnoreFiles: boolean;
  followSymlinks: boolean;
}

export interface FileMatch {
  /** Relative to the root, with `/`. */
  path: string;
  score: number;
  /** Matched `[start, end)` ranges of `path`. */
  ranges: [number, number][];
}

export const fileIndexOpen = (root: string, options: FileIndexOptions) => invoke<void>("file_index_open", { root, options });
export const fileIndexClose = (root: string) => invoke<void>("file_index_close", { root });
export const fileIndexChanges = (root: string, changes: FileChange[]) => invoke<void>("file_index_changes", { root, changes });
export const fileIndexQuery = (root: string, query: string, limit: number) =>
  invoke<{ matches: FileMatch[]; incomplete: boolean }>("file_index_query", { root, query, limit });

/** Files of a folder by a glob, for extensions. */
export const findFiles = (root: string, include: string, options: FileIndexOptions, limit?: number) => invoke<string[]>("find_files", { root, include, options, limit });

// ---- What extensions keep secret ----

export const secretGet = (extension: string, key: string) => invoke<string | null>("secret_get", { extension, key });
/** Null forgets it. */
export const secretSet = (extension: string, key: string, value: string | null) => invoke<void>("secret_set", { extension, key, value });
export const secretKeys = (extension: string) => invoke<string[]>("secret_keys", { extension });
/** In any window. */
export const onSecretsChanged = (listener: (changed: { extension: string; key: string }) => void) => listen<{ extension: string; key: string }>("secrets-changed", ({ payload }) => listener(payload));

// ---- Text search ----

export interface TextSearchQuery {
  pattern: string;
  isRegExp: boolean;
  isCaseSensitive: boolean;
  isWordMatch: boolean;
}

export interface TextSearchOptions extends FileIndexOptions {
  /** Globs relative to the folder; a file must match one, if any. */
  includes: string[];
  /** Files searched elsewhere, such as those open in editors. */
  skip: string[];
  maxResults: number;
  /** `files.encoding`, for files without a byte order mark. */
  encoding?: string;
}

/** Lines count from 0; columns are UTF-16 offsets. */
export interface TextSearchMatch {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  /** The first line of the match, shortened around it if long. */
  preview: string;
  /** The column of `line` where `preview` starts. */
  previewColumn: number;
}

export interface TextSearchFile {
  path: string;
  matches: TextSearchMatch[];
}

export interface TextSearchSummary {
  limitHit: boolean;
  cancelled: boolean;
  filesSearched: number;
}

let nextSearchId = 1;

/** Searches `folder`; `onFiles` receives results as they come. */
export function searchText(
  folder: string,
  query: TextSearchQuery,
  options: TextSearchOptions,
  onFiles: (files: TextSearchFile[]) => void,
): { done: Promise<TextSearchSummary>; cancel(): void } {
  const id = nextSearchId++;
  const channel = new Channel<{ kind: "files"; files: TextSearchFile[] }>();
  channel.onmessage = (event) => onFiles(event.files);
  const done = invoke<TextSearchSummary>("search_text_start", { id, folder, query, options, onEvent: channel });
  return { done, cancel: () => void invoke<void>("search_text_cancel", { id }) };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Reads a UTF-8 file, or `undefined` if it does not exist. */
export async function readTextFile(path: string): Promise<string | undefined> {
  try {
    return decoder.decode(await readFile(path));
  } catch (err) {
    if (isPlatformError(err, "ENOENT")) return undefined;
    throw err;
  }
}

export function writeTextFile(path: string, text: string, options: WriteOptions = {}) {
  return writeFile(path, encoder.encode(text), options);
}

// ---- Debug adapters ----

/** How to reach a debug adapter. */
export type AdapterLaunch =
  | { kind: "executable"; command: string; args?: string[]; cwd?: string; env?: Record<string, string> }
  | { kind: "server"; host?: string; port: number }
  /** A program that listens on the port put in place of `{port}` in its arguments. */
  | { kind: "executableServer"; command: string; args?: string[]; cwd?: string; env?: Record<string, string> };

export type DapEvent = { kind: "message"; body: string } | { kind: "log"; text: string } | { kind: "exit"; code: number | null };

/** Starts or connects to a debug adapter; its messages come on `onEvent`. */
export function dapStart(launch: AdapterLaunch, onEvent: (event: DapEvent) => void): Promise<number> {
  const events = new Channel<DapEvent>();
  events.onmessage = onEvent;
  return invoke<number>("dap_start", { launch, events });
}
export const dapSend = (id: number, message: string) => invoke<void>("dap_send", { id, message });
export const dapStop = (id: number) => invoke<void>("dap_stop", { id });
/** Ends the adapters a previous load of this page left. */
export const dapKillWindow = () => invoke<void>("dap_kill_window");
export interface FoundAdapter {
  command: string;
  args: string[];
}
/** A built-in adapter on this machine ("lldb-dap", "debugpy" or "dlv"), or null. */
export const debugFindAdapter = (name: string) => invoke<FoundAdapter | null>("debug_find_adapter", { name });

// ---- Agents ----

/** The program of an agent, started in the project folder. */
export interface AgentLaunch {
  command: string;
  args?: string[];
  cwd: string;
  env?: Record<string, string>;
}

export type AgentProcessEvent =
  /** One line of its stdout: a protocol message. */
  | { kind: "message"; body: string }
  /** One line of its stderr. */
  | { kind: "log"; text: string }
  /** It ended, with its exit code or the signal that ended it. */
  | { kind: "exit"; code: number | null; signal: number | null };

/** Starts an agent; what it says comes on `onEvent`, "exit" last. */
export function agentStart(launch: AgentLaunch, onEvent: (event: AgentProcessEvent) => void): Promise<number> {
  const events = new Channel<AgentProcessEvent>();
  events.onmessage = onEvent;
  return invoke<number>("agent_start", { launch, events });
}
export const agentSend = (id: number, message: string) => invoke<void>("agent_send", { id, message });
/** Closes an agent's input, and makes it end if it does not. */
export const agentStop = (id: number) => invoke<void>("agent_stop", { id });
/** Ends the agents a previous load of this page left. */
export const agentKillWindow = () => invoke<void>("agent_kill_window");

/** What comes from an agent that uses this app's own tools. It can have several connections. */
export type LaneToolsEvent = { kind: "opened" | "closed"; connection: number } | { kind: "message"; connection: number; body: string };

/** Lets the agent of one session reach this app's tools, with a token that only it gets. Resolves with the program for it to start. */
export function laneToolsOpen(token: string, onEvent: (event: LaneToolsEvent) => void): Promise<{ command: string; args: string[]; env: Record<string, string> }> {
  const events = new Channel<LaneToolsEvent>();
  events.onmessage = onEvent;
  return invoke("lane_tools_open", { token, events });
}
/** Sends one message: JSON text without line breaks. */
export const laneToolsSend = (connection: number, message: string) => invoke<void>("lane_tools_send", { connection, message });
/** Ends a token, and the connections made with it. */
export const laneToolsClose = (token: string) => invoke<void>("lane_tools_close", { token });

/** Where an agent comes from. */
export type AgentSource =
  | { kind: "binary"; archive: string; cmd: string; sha256: string | null }
  | { kind: "npm"; package: string }
  | { kind: "uv"; package: string };

export interface RegistryAgent {
  id: string;
  name: string;
  version: string;
  description: string;
  website: string | null;
  repository: string | null;
  authors: string[];
  license: string | null;
  /** Null: the registry has nothing for this platform. */
  source: AgentSource | null;
  args: string[];
  env: Record<string, string>;
}

export interface AgentRegistry {
  agents: RegistryAgent[];
  /** When this copy was fetched, in milliseconds since the epoch. */
  fetchedAt: number | null;
  /** Why it could not be fetched now. The agents are then the last copy's. */
  error: string | null;
}

export interface InstalledAgent {
  id: string;
  name: string;
  version: string;
  source: AgentSource;
  launch: { command: string; args: string[]; env: Record<string, string> } | null;
  /** Why it cannot be started: its files or Node.js are gone. */
  missing: "files" | "node" | null;
}

export type InstallProgress =
  | { kind: "download"; received: number; total: number | null }
  | { kind: "unpack" }
  | { kind: "log"; text: string };

/** The public registry: the last copy while it is at most a day old, unless `refresh`. */
export const agentsRegistry = (refresh: boolean) => invoke<AgentRegistry>("agents_registry", { refresh });
export const agentsInstalled = () => invoke<InstalledAgent[]>("agents_installed");
/**
 * Installs the registry's version of an agent, or updates to it. Fails with
 * `ENOCHECKSUM` if no checksum was published for a part of it and `allowUnverified` is off.
 */
export function agentsInstall(id: string, allowUnverified: boolean, onProgress: (event: InstallProgress) => void): Promise<void> {
  const progress = new Channel<InstallProgress>();
  progress.onmessage = onProgress;
  return invoke<void>("agents_install", { id, allowUnverified, progress });
}
export const agentsRemove = (id: string) => invoke<void>("agents_remove", { id });
/** Calls `listener` when any window installed, updated or removed an agent. */
export const onAgentsChanged = (listener: () => void): Promise<() => void> => listen("agents-changed", listener);

// ---- Workspace trust ----

/** The folders and workspace files the user trusts, with all that is inside them. */
export const trustList = () => invoke<string[]>("trust_list");
export const trustChange = (add: string[], remove: string[]) => invoke<void>("trust_change", { add, remove });
/** Calls `listener` when any window changed the list. */
export const onTrustChanged = (listener: () => void): Promise<() => void> => listen("trust-changed", listener);

// ---- Extensions ----

/** An extension in the registry's list. */
export interface RegistryExtension {
  /** `publisher.name`. */
  id: string;
  name: string;
  publisher: string;
  version: string;
  description: string;
  downloads: number;
  /** From 1 to 5. */
  rating: number | null;
  /** The registry knows that the publisher is who they say. */
  verified: boolean;
  deprecated: boolean;
  icon: string | null;
}

export interface ExtensionVersion {
  version: string;
  /** `engines.vscode`. */
  engine: string;
  preRelease: boolean;
  date: string;
}

export interface RegistryExtensionDetails extends RegistryExtension, ExtensionVersion {
  categories: string[];
  license: string | null;
  homepage: string | null;
  repository: string | null;
  bugs: string | null;
  dependencies: string[];
  pack: string[];
  /** Addresses for `extensionsAsset`. */
  readme: string | null;
  changelog: string | null;
  /** The registry has a checksum to check the download against. */
  checksum: boolean;
}

export type ExtensionSource = { kind: "registry"; address: string } | { kind: "file" } | { kind: "builtin" };

export interface InstalledExtension {
  id: string;
  version: string;
  source: ExtensionSource;
  /** The user takes versions of it that are not final. */
  preRelease: boolean;
  installedAt: number;
  /** Its folder. */
  path: string;
  /** `package.json`; null if it cannot be read, and `problem` says why. */
  manifest: unknown;
  /** `package.nls.json`. */
  nls: unknown;
  problem: string | null;
}

export type ExtensionProgress = { kind: "download"; received: number; total: number | null } | { kind: "unpack" };
export type ExtensionSort = "relevance" | "downloadCount" | "rating" | "timestamp";

export const extensionsSearch = (query: string, options: { category?: string; sort: ExtensionSort; offset: number; size: number }) =>
  invoke<{ total: number; extensions: RegistryExtension[] }>("extensions_search", { query, category: options.category ?? null, sort: options.sort, offset: options.offset, size: options.size });
/** The versions for this computer, the newest first. `next` is the offset of the others, if there are more. */
export const extensionsVersions = (id: string, offset = 0) => invoke<{ versions: ExtensionVersion[]; next: number | null }>("extensions_versions", { id, offset });
export const extensionsDetails = (id: string, version: string) => invoke<RegistryExtensionDetails>("extensions_details", { id, version });
/** A README, a changelog or an icon of the registry. */
export const extensionsAsset = (url: string) => invoke<ArrayBuffer>("extensions_asset", { url });
/** A picture that a README or a changelog shows, from anywhere on the web. */
export const extensionsPicture = (url: string) => invoke<ArrayBuffer>("extensions_picture", { url });
/** What is installed, and what comes with the app. The files stay while this window is open; `anew` says that it has just started. */
export const extensionsInstalled = (anew: boolean) => invoke<{ extensions: InstalledExtension[]; disabled: string[] }>("extensions_installed", { anew });
/** Installs a version, or updates to it. Fails with `ENOCHECKSUM` if the registry has no checksum and `allowUnverified` is off. */
export function extensionsInstall(id: string, version: string, options: { preRelease: boolean; allowUnverified: boolean }, onProgress: (event: ExtensionProgress) => void): Promise<void> {
  const progress = new Channel<ExtensionProgress>();
  progress.onmessage = onProgress;
  return invoke<void>("extensions_install", { id, version, ...options, progress });
}
/** The manifest in a VSIX file, and what that is made for if it is not this computer, such as "win32-x64". */
export const extensionsReadVsix = (path: string) => invoke<{ manifest: unknown; nls: unknown; otherPlatform?: string | null }>("extensions_read_vsix", { path });
export const extensionsInstallVsix = (path: string) => invoke<void>("extensions_install_vsix", { path });
export const extensionsRemove = (id: string) => invoke<void>("extensions_remove", { id });
/** Turns an extension off or on in every workspace. */
export const extensionsDisable = (id: string, disabled: boolean) => invoke<void>("extensions_disable", { id, disabled });
/** Calls `listener` when any window installed, removed, enabled or disabled an extension. */
export const onExtensionsChanged = (listener: () => void): Promise<() => void> => listen("extensions-changed", listener);

export interface StoredThread<M = Record<string, unknown>> {
  id: string;
  meta: M;
}

export const transcriptList = <M = Record<string, unknown>>() => invoke<StoredThread<M>[]>("transcript_list");
export const transcriptWriteMeta = (thread: string, meta: unknown) => invoke<void>("transcript_write_meta", { thread, meta });
/** Adds lines, each one JSON object. */
export const transcriptAppend = (thread: string, lines: string) => invoke<void>("transcript_append", { thread, lines });
export const transcriptRead = (thread: string) => invoke<string>("transcript_read", { thread });
export const transcriptDelete = (thread: string) => invoke<void>("transcript_delete", { thread });

/** A summary that one agent wrote for another: a Markdown file of the workspace's storage. */
export interface StoredHandoff {
  id: string;
  path: string;
  text: string;
}
export const handoffList = () => invoke<StoredHandoff[]>("handoff_list");
/** Resolves with where it is. */
export const handoffWrite = (id: string, text: string) => invoke<string>("handoff_write", { id, text });
export const handoffDelete = (id: string) => invoke<void>("handoff_delete", { id });

// ---- First run and VS Code import ----

/** A VS Code (or Insiders, or VSCodium) user folder with something to import. */
export interface ImportSource {
  /** "code", "insiders" or "vscodium". */
  id: string;
  name: string;
  userDir: string;
  settings: string | null;
  keybindings: string | null;
  /** Snippet files: `<language>.json` and `*.code-snippets`. */
  snippets: string[];
}

export const vscodeImportSources = () => invoke<ImportSource[]>("vscode_import_sources");
/** True for the one window of this run that should offer the first-run setup. */
export const firstRunClaim = () => invoke<boolean>("first_run_claim");
export const firstRunComplete = () => invoke<void>("first_run_complete");
/** macOS: whether a key held down repeats, rather than offering accented letters. */
export const setKeyRepeat = (repeat: boolean) => invoke<void>("key_repeat_set", { repeat });

/** Whether the system has a route to the internet. Asking sends nothing. */
export const networkOnline = () => invoke<boolean>("network_online");

/** What the extension host's process does besides sending messages. */
export type ExtensionHostEvent = { kind: "output"; text: string; error: boolean } | { kind: "exit"; code: number | null; signal: number | null };

/** Starts this window's extension host, in place of one it has. Resolves with its number. Messages come as bytes, whole ones only. */
export function extensionHostStart(token: string, on: { event(event: ExtensionHostEvent): void; messages(bytes: Uint8Array): void; watchdog(bytes: Uint8Array): void }): Promise<number> {
  const events = new Channel<ExtensionHostEvent>();
  events.onmessage = on.event;
  const messages = new Channel<ArrayBuffer>();
  messages.onmessage = (bytes) => on.messages(new Uint8Array(bytes));
  const watchdog = new Channel<ArrayBuffer>();
  watchdog.onmessage = (bytes) => on.watchdog(new Uint8Array(bytes));
  return invoke<number>("extension_host_start", { token, events, messages, watchdog });
}
/** Sends whole messages to a host. */
export const extensionHostSend = (host: number, messages: Uint8Array) => invoke<void>("extension_host_send", messages, { headers: { "x-extension-host": String(host) } });
/** Ends this window's host. `now`: it is stuck, and gets no time to clean up. */
export const extensionHostStop = (now: boolean) => invoke<void>("extension_host_stop", { now });

/** A page that an extension draws, as the server on this computer gives it out. */
export interface WebviewPage {
  /** Whose it is, as `publisher.name`. */
  extension: string;
  html: string;
  /** A `Content-Security-Policy` that holds whatever the page says itself. */
  policy?: string;
  /** The folders whose files it can load, or single files. */
  roots: readonly string[];
}
/** Where the pages of an extension are: `http://127.0.0.1:<port>`. */
export const webviewPort = (extension: string) => invoke<number>("webview_port", { extension });
/** Serves a page under its token, or from now on another one. */
export const webviewSet = (token: string, page: WebviewPage) => invoke<void>("webview_set", { token, page });
export const webviewRemove = (token: string) => invoke<void>("webview_remove", { token });
