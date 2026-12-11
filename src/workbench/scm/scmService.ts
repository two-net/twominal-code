// Source control for this window (SRS WB-9): finds git and the folder's
// repository, keeps its status current, and opens changes as diffs.

import { effect, signal } from "@preact/signals";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { basename } from "../../base/paths";
import { monaco, languageFor } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { errorMessage, gitFind, gitInit, gitRoot, type GitFound } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { decorationsChanged, registerDecorationProvider } from "../decorations/decorations";
import { editors, type DiffInput } from "../editor/editors";
import { mainLog } from "../output/output";
import { onDidFilesChange, workspaceFolder } from "../workspace";
import { isIgnored, type GitColor, type GitResource } from "./gitModel";
import { logGitLine, Repository, showGitError } from "./repository";

export type ScmState = "loading" | "disabled" | "noGit" | "noFolder" | "noRepo" | "ready";

export const scm = {
  state: signal<ScmState>("loading"),
  git: signal<GitFound | null>(null),
  repository: signal<Repository | undefined>(undefined),
  /** The commit message box. */
  input: signal(""),
};

/** The colour variable for a git decoration colour. */
export function gitColorVar(color: GitColor): string {
  return `var(--wb-git-${color})`;
}

let refreshTimer: ReturnType<typeof setTimeout> | undefined;

/** Refreshes soon; changes on disk come in bursts. */
export function scheduleRefresh(delay = 400): void {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void scm.repository.peek()?.refresh().catch(reportRefreshError), delay);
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

/** Finds git and the repository; again when the settings that pick them change. */
export async function openRepository(): Promise<void> {
  // A later call wins over one still running.
  const run = ++opening;
  const stale = () => run !== opening;
  if (!settingValue("git.enabled", true)) {
    scm.repository.value = undefined;
    scm.state.value = "disabled";
    return;
  }
  const setting = settingValue<string | string[] | null>("git.path", null);
  const candidates = Array.isArray(setting) ? setting : setting ? [setting] : [];
  const found = await gitFind(candidates).catch(() => null);
  if (stale()) return;
  scm.git.value = found;
  if (!found) {
    scm.repository.value = undefined;
    scm.state.value = "noGit";
    mainLog.warn("Git was not found; source control is off. Install Git, or set git.path.");
    return;
  }
  logGitLine(`Using git ${found.version} from ${found.path}`);
  const folder = workspaceFolder();
  if (!folder) {
    scm.repository.value = undefined;
    scm.state.value = "noFolder";
    return;
  }
  const root = await gitRoot(found.path, folder).catch(() => null);
  if (stale()) return;
  if (!root) {
    scm.repository.value = undefined;
    scm.state.value = "noRepo";
    return;
  }
  const current = scm.repository.peek();
  const repository = current && current.root === root && current.git === found.path ? current : new Repository(found.path, root);
  scm.repository.value = repository;
  scm.state.value = "ready";
  await repository.refresh().catch(reportRefreshError);
}

export async function initRepository(): Promise<void> {
  const git = scm.git.peek();
  const folder = workspaceFolder();
  if (!git || !folder) return;
  try {
    await gitInit(git.path, folder);
  } catch (err) {
    showGitError(err);
    return;
  }
  await openRepository();
}

export function startScmService(): void {
  void listen<string>("git-log", (event) => logGitLine(event.payload));
  void openRepository();
  configuration.onDidChange((e) => {
    if (e.affects("git.enabled") || e.affects("git.path")) void openRepository();
    else if (e.affects("git.untrackedChanges")) scheduleRefresh(0);
  });
  onDidFilesChange(() => {
    if (scm.repository.peek() && settingValue("git.autorefresh", true)) scheduleRefresh();
  });
  void getCurrentWindow().onFocusChanged(({ payload: focused }) => {
    if (focused && scm.repository.peek()) scheduleRefresh(0);
  });
  startDecorations();
  startDiffRefresh();
}

function startDecorations(): void {
  registerDecorationProvider((path, isFolder) => {
    const repository = scm.repository.value;
    if (!repository || !settingValue("git.decorations.enabled", true)) return undefined;
    const rel = repository.rel(path);
    if (rel === undefined) return undefined;
    const decorations = repository.decorations.value;
    if (isFolder) {
      const color = decorations.folders.get(rel);
      if (color) return { color: gitColorVar(color), bubble: true, tooltip: "Contains emphasized items" };
    } else {
      const file = decorations.files.get(rel);
      if (file) return { letter: file.letter, color: gitColorVar(file.color), tooltip: file.tooltip, strikethrough: file.strikethrough };
    }
    if (rel && isIgnored(rel, decorations.ignored)) return { color: gitColorVar("ignored"), tooltip: "Ignored" };
    return undefined;
  });
  // The provider reads signals the decorations' readers do not see.
  effect(() => {
    void scm.repository.value?.decorations.value;
    decorationsChanged();
  });
}

// ---- Diffs ----

interface OpenDiff {
  input: DiffInput;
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
  if (resource.type === "DELETED" || resource.type === "INDEX_DELETED") return `${name} (Deleted)`;
  if (resource.group === "index") return resource.origRel ? `${basename(resource.origRel)} → ${name} (Index)` : `${name} (Index)`;
  return `${name} (Working Tree)`;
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
  openDiffs.set(id, { input, resource, original, modified });
  editors.openInput(input, { preview: options.preview ?? true, preserveFocus: options.preserveFocus });
}

export async function openFile(repository: Repository, resource: GitResource, options: { preview?: boolean; preserveFocus?: boolean } = {}): Promise<void> {
  if (resource.type === "DELETED" || resource.type === "INDEX_DELETED" || resource.type === "BOTH_DELETED") return;
  await editors.openFile(repository.abs(resource.rel), { preview: options.preview ?? false, preserveFocus: options.preserveFocus });
}

/** Open diffs follow the repository: what they compare changes with staging and commits. */
function startDiffRefresh(): void {
  let unsubscribe: (() => void) | undefined;
  effect(() => {
    const repository = scm.repository.value;
    unsubscribe?.();
    unsubscribe = undefined;
    if (!repository) return;
    const disposable = repository.onDidRefresh(() => {
      for (const diff of openDiffs.values()) {
        if (diff.original.isDisposed()) continue;
        void diffTexts(repository, diff.resource).then((texts) => {
          if (!diff.original.isDisposed() && diff.original.getValue() !== texts.original) diff.original.setValue(texts.original);
          if (diff.modified && !diff.modified.isDisposed() && texts.modified !== undefined && diff.modified.getValue() !== texts.modified) diff.modified.setValue(texts.modified);
        });
      }
    });
    unsubscribe = () => disposable.dispose();
  });
}
