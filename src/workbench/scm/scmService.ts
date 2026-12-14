// Source control for this window (SRS WB-9): finds git and the repository
// of each workspace folder, keeps their status current, and opens changes
// as diffs.

import { effect, signal, untracked } from "@preact/signals";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { t } from "../../base/l10n";
import { basename, isEqualOrParent } from "../../base/paths";
import { languageFor } from "../../editor-core/languages";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { errorMessage, gitFind, gitInit, gitRoot, type GitFound } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { decorationsChanged, registerDecorationProvider } from "../decorations/decorations";
import { editors, inputPath, type DiffInput } from "../editor/editors";
import { mainLog } from "../output/output";
import { quickInput } from "../quickinput/quickinput";
import { workspaceTrusted } from "../trust/trust";
import { tildify } from "../ui/paths";
import { onDidFilesChange, workspaceFolders } from "../workspace";
import { isIgnored, type GitColor, type GitResource } from "./gitModel";
import { logGitLine, Repository, showGitError } from "./repository";
import { activeSource, sourceFor, sources } from "./sources";

export type ScmState = "loading" | "disabled" | "untrusted" | "noGit" | "noFolder" | "noRepo" | "ready";

export const scm = {
  state: signal<ScmState>("loading"),
  git: signal<GitFound | null>(null),
  /** One per workspace folder that is in a repository (folders may share one). */
  repositories: signal<readonly Repository[]>([]),
  /** The active repository: the active editor's, else the last one used, else the first. */
  repository: signal<Repository | undefined>(undefined),
};

/** The colour variable for a git decoration colour. */
export function gitColorVar(color: GitColor): string {
  return `var(--wb-git-${color})`;
}

/** The repository that contains `path` (the innermost, if they nest). */
export function repositoryFor(path: string): Repository | undefined {
  let best: Repository | undefined;
  for (const repository of scm.repositories.peek()) {
    if (isEqualOrParent(path, repository.root) && (!best || repository.root.length > best.root.length)) best = repository;
  }
  return best;
}

/** The repository a command acts on: the only one, or the one picked. */
export async function pickRepository(placeholder = t("Choose a repository")): Promise<Repository | undefined> {
  const repositories = scm.repositories.peek();
  if (repositories.length <= 1) return repositories[0];
  const picked = await quickInput.pick(
    repositories.map((r) => ({ label: r.name, description: tildify(r.root), icon: "repo", repository: r })),
    { placeholder, matchOnDescription: true },
  );
  return picked?.repository;
}

const refreshTimers = new Map<Repository, ReturnType<typeof setTimeout>>();

/** Refreshes soon (all repositories, or those given); changes on disk come in bursts. */
export function scheduleRefresh(delay = 400, repositories: readonly Repository[] = scm.repositories.peek()): void {
  for (const repository of repositories) {
    clearTimeout(refreshTimers.get(repository));
    refreshTimers.set(
      repository,
      setTimeout(() => void repository.refresh().catch(reportRefreshError), delay),
    );
  }
}

let lastRefreshError = "";
function reportRefreshError(err: unknown): void {
  // A status that keeps failing is reported once, not on every change.
  const message = errorMessage(err);
  if (message === lastRefreshError) return;
  lastRefreshError = message;
  showGitError(err);
}

let opening = 0;

function setRepositories(repositories: Repository[], state: ScmState): void {
  scm.repositories.value = repositories;
  if (!repositories.includes(scm.repository.peek()!)) scm.repository.value = repositories[0];
  scm.state.value = state;
}

/** Finds git and the folders' repositories; again when the settings that pick them change. */
export async function openRepositories(): Promise<void> {
  // A later call wins over one still running.
  const run = ++opening;
  const stale = () => run !== opening;
  if (!settingValue("git.enabled", true)) return setRepositories([], "disabled");
  // A repository's own configuration can name programs that even `git status` runs.
  if (!workspaceTrusted.peek()) {
    scm.git.value = null;
    return setRepositories([], "untrusted");
  }
  const setting = settingValue<string | string[] | null>("git.path", null);
  const candidates = Array.isArray(setting) ? setting : setting ? [setting] : [];
  const found = await gitFind(candidates).catch(() => null);
  if (stale()) return;
  scm.git.value = found;
  if (!found) {
    mainLog.warn("Git was not found; source control is off. Install Git, or set git.path.");
    return setRepositories([], "noGit");
  }
  logGitLine(`Using git ${found.version} from ${found.path}`);
  const folders = workspaceFolders.peek();
  if (folders.length === 0) return setRepositories([], "noFolder");
  // "git.enabled" may be off for some folders.
  const enabled = folders.filter((f) => settingValue("git.enabled", true, { resource: f.path }));
  const roots = await Promise.all(enabled.map((f) => gitRoot(found.path, f.path).catch(() => null)));
  if (stale()) return;
  const unique = [...new Set(roots.filter((r): r is string => !!r))];
  const current = scm.repositories.peek();
  const repositories = unique.map((root) => current.find((r) => r.root === root && r.git === found.path) ?? new Repository(found.path, root));
  setRepositories(repositories, repositories.length ? "ready" : "noRepo");
  await Promise.all(repositories.map((r) => r.refresh().catch(reportRefreshError)));
}

/** `git init` in a folder without a repository (asking which, with several). */
export async function initRepository(folder?: string): Promise<void> {
  const git = scm.git.peek();
  if (!git) return;
  if (!folder) {
    const candidates = workspaceFolders.peek().filter((f) => !repositoryFor(f.path));
    if (candidates.length === 0) return;
    if (candidates.length === 1) folder = candidates[0]!.path;
    else {
      const picked = await quickInput.pick(
        candidates.map((f) => ({ label: f.name, description: tildify(f.path), icon: "root-folder", path: f.path })),
        { placeholder: t("Choose Workspace Folder to Initialize a Git Repo") },
      );
      folder = picked?.path;
    }
  }
  if (!folder) return;
  try {
    await gitInit(git.path, folder);
  } catch (err) {
    showGitError(err);
    return;
  }
  await openRepositories();
}

export function startScmService(): void {
  void listen<string>("git-log", (event) => logGitLine(event.payload));
  effect(() => {
    void workspaceTrusted.value;
    untracked(() => void openRepositories());
  });
  configuration.onDidChange((e) => {
    if (e.affects("git.enabled") || e.affects("git.path")) void openRepositories();
    else if (e.affects("git.untrackedChanges")) scheduleRefresh(0);
  });
  onDidFilesChange((changes) => {
    if (!settingValue("git.autorefresh", true)) return;
    const touched = scm.repositories.peek().filter((r) => changes.some((c) => isEqualOrParent(c.path, r.root)));
    if (touched.length) scheduleRefresh(400, touched);
  });
  void getCurrentWindow().onFocusChanged(({ payload: focused }) => {
    if (focused) scheduleRefresh(0);
  });
  // The active repository follows the active editor.
  effect(() => {
    const entry = editors.activeEntry.value;
    void scm.repositories.value;
    void sources.value;
    const path = entry ? inputPath(entry.input) : undefined;
    const repository = path ? repositoryFor(path) : undefined;
    const source = path ? sourceFor(path) : undefined;
    if (repository) scm.repository.value = repository;
    // The innermost one counts.
    if (source && source.info.peek().root!.fsPath.length > (repository?.root.length ?? 0)) activeSource.value = source;
    else if (repository) activeSource.value = undefined;
    else if (!activeSource.peek() && !scm.repositories.peek().length) activeSource.value = sources.peek()[0];
  });
  startDecorations();
  startDiffRefresh();
}

function startDecorations(): void {
  registerDecorationProvider((path, isFolder) => {
    void scm.repositories.value;
    const repository = repositoryFor(path);
    if (!repository || !settingValue("git.decorations.enabled", true)) return undefined;
    const rel = repository.rel(path);
    if (rel === undefined) return undefined;
    const decorations = repository.decorations.value;
    if (isFolder) {
      const color = decorations.folders.get(rel);
      if (color) return { color: gitColorVar(color), bubble: true, tooltip: t("Contains emphasized items") };
    } else {
      const file = decorations.files.get(rel);
      if (file) return { letter: file.letter, color: gitColorVar(file.color), tooltip: file.tooltip, strikethrough: file.strikethrough };
    }
    if (rel && isIgnored(rel, decorations.ignored)) return { color: gitColorVar("ignored"), tooltip: t("Ignored") };
    return undefined;
  });
  // The provider reads signals the decorations' readers do not see.
  effect(() => {
    for (const repository of scm.repositories.value) void repository.decorations.value;
    decorationsChanged();
  });
}

// ---- Diffs ----

interface OpenDiff {
  input: DiffInput;
  repository: Repository;
  resource: GitResource;
  original: monaco.editor.ITextModel;
  /** The index version, shown read-only for staged changes. */
  modified?: monaco.editor.ITextModel;
}

const openDiffs = new Map<string, OpenDiff>();
let diffCount = 0;

/** The two sides of a change: what it was, and (for staged ones) what the index has. */
async function diffTexts(repository: Repository, resource: GitResource): Promise<{ original: string; modified?: string }> {
  switch (resource.group) {
    case "index": {
      const before = resource.type === "INDEX_ADDED" ? "" : ((await repository.show("HEAD", resource.origRel ?? resource.rel)) ?? "");
      const after = resource.type === "INDEX_DELETED" ? "" : ((await repository.show("", resource.rel)) ?? "");
      return { original: before, modified: after };
    }
    default: {
      // Changes: the index (or HEAD) against the file on disk.
      const before = (await repository.show("", resource.rel)) ?? (await repository.show("HEAD", resource.rel)) ?? "";
      return { original: before, modified: resource.type === "DELETED" ? "" : undefined };
    }
  }
}

function diffTitle(resource: GitResource): string {
  const name = basename(resource.rel);
  if (resource.type === "DELETED" || resource.type === "INDEX_DELETED") return t("{0} (Deleted)", name);
  if (resource.group === "index") return resource.origRel ? t("{0} → {1} (Index)", basename(resource.origRel), name) : t("{0} (Index)", name);
  return t("{0} (Working Tree)", name);
}

/** Whether a change opens as a diff (`git.openDiffOnClick`), or as the file itself. */
export function opensAsDiff(resource: GitResource): boolean {
  return !["UNTRACKED", "INTENT_TO_ADD", "INDEX_ADDED"].includes(resource.type) && resource.group !== "merge";
}

/** Opens a change: a diff, or the file for new and conflicted files. */
export async function openChange(repository: Repository, resource: GitResource, options: { preview?: boolean; preserveFocus?: boolean } = {}): Promise<void> {
  if (!opensAsDiff(resource)) {
    await openFile(repository, resource, options);
    return;
  }
  const path = repository.abs(resource.rel);
  const id = `diff:git:${resource.group}:${path}`;
  const texts = await diffTexts(repository, resource);
  const existing = openDiffs.get(id);
  if (existing && !existing.original.isDisposed()) {
    existing.resource = resource;
    if (existing.original.getValue() !== texts.original) existing.original.setValue(texts.original);
    if (existing.modified && texts.modified !== undefined && existing.modified.getValue() !== texts.modified) existing.modified.setValue(texts.modified);
    editors.openInput(existing.input, { preview: options.preview ?? true, preserveFocus: options.preserveFocus });
    return;
  }
  const file = await textFiles.open(path, { allowMissing: true });
  const language = file.model.getLanguageId() || languageFor(path) || "plaintext";
  const n = ++diffCount;
  const original = monaco.editor.createModel(texts.original, language, monaco.Uri.from({ scheme: "git", path, query: `original-${n}` }));
  const modified = texts.modified === undefined ? undefined : monaco.editor.createModel(texts.modified, language, monaco.Uri.from({ scheme: "git", path, query: `index-${n}` }));
  const input: DiffInput = {
    kind: "diff",
    id,
    label: diffTitle(resource),
    original,
    modified: file,
    modifiedModel: modified,
    dispose: () => {
      original.dispose();
      modified?.dispose();
      if (openDiffs.get(id)?.input === input) openDiffs.delete(id);
    },
  };
  openDiffs.set(id, { input, repository, resource, original, modified });
  editors.openInput(input, { preview: options.preview ?? true, preserveFocus: options.preserveFocus });
}

export async function openFile(repository: Repository, resource: GitResource, options: { preview?: boolean; preserveFocus?: boolean } = {}): Promise<void> {
  if (resource.type === "DELETED" || resource.type === "INDEX_DELETED" || resource.type === "BOTH_DELETED") return;
  await editors.openFile(repository.abs(resource.rel), { preview: options.preview ?? false, preserveFocus: options.preserveFocus });
}

/** Open diffs follow their repository: what they compare changes with staging and commits. */
function startDiffRefresh(): void {
  let subscriptions: { dispose(): void }[] = [];
  effect(() => {
    const repositories = scm.repositories.value;
    for (const s of subscriptions) s.dispose();
    subscriptions = repositories.map((repository) =>
      repository.onDidRefresh(() => {
        for (const diff of openDiffs.values()) {
          if (diff.repository !== repository || diff.original.isDisposed()) continue;
          void diffTexts(repository, diff.resource).then((texts) => {
            if (!diff.original.isDisposed() && diff.original.getValue() !== texts.original) diff.original.setValue(texts.original);
            if (diff.modified && !diff.modified.isDisposed() && texts.modified !== undefined && diff.modified.getValue() !== texts.modified) diff.modified.setValue(texts.modified);
          });
        }
      }),
    );
  });
}
