// The Git repository of this window's folder: its status, kept current, and
// the operations the Source Control view offers. Every git run is logged to
// the Git output channel.

import { batch, computed, signal } from "@preact/signals";
import { Emitter } from "../../base/event";
import { t } from "../../base/l10n";
import { basename, join, relative } from "../../base/paths";
import {
  errorMessage,
  gitCheckout,
  gitCommit,
  gitCommitChanges,
  gitCreateBranch,
  gitDiscard,
  gitFetch,
  gitFileHistory,
  gitGraph,
  gitMergeBase,
  gitPublish,
  gitPull,
  gitPush,
  gitRefs,
  gitRemotes,
  gitShow,
  gitStage,
  gitStatus,
  gitSync,
  gitUndoCommit,
  gitUnstage,
  type GitCommitChange,
  type GitFileCommit,
  type GitGraphCommit,
  type GitHead,
  type GitRef,
  type GitRemote,
} from "../../platform/ipc";
import { executeCommand } from "../commands";
import { settingValue } from "../config/settingValue";
import { notifications } from "../notifications/notifications";
import { activeOutputChannel, getOutputChannel } from "../output/output";
import { layout } from "../layout/layout";
import { decorations, resourceGroups, type GitResource, type ResourceGroups, type UntrackedChanges } from "./gitModel";

export const EMPTY_GROUPS: ResourceGroups = { merge: [], index: [], workingTree: [], untracked: [] };

export const gitLog = getOutputChannel("git", "Git");

export function showGitLog(): void {
  activeOutputChannel.value = gitLog.id;
  layout.activePanel.value = "workbench.panel.output";
  layout.panelVisible.value = true;
}

/** Shows a failed git command as VS Code does: "Git: <message>", with the log a click away. */
export function showGitError(err: unknown): void {
  const message = errorMessage(err).split("\n").find((line) => line.trim()) ?? t("Git failed");
  notifications.error(t("Git: {0}", message.replace(/^(fatal|error): /, "")), {
    actions: [{ label: t("Open Git Log"), run: showGitLog }],
  });
}

export class Repository {
  readonly name: string;
  /** The commit message box. */
  readonly input = signal("");
  readonly groups = signal<ResourceGroups>(EMPTY_GROUPS);
  readonly head = signal<GitHead>({ branch: null, commit: null, upstream: null, ahead: 0, behind: 0 });
  readonly ignored = signal<string[]>([]);
  readonly decorations = computed(() => decorations(this.groups.value, this.ignored.value));
  readonly remotes = signal<readonly GitRemote[]>([]);
  /** Operations running now; the view shows progress while it is not 0. */
  readonly operations = signal(0);
  /** Fetches, pulls and pushes running now. */
  readonly syncing = signal(0);
  /** Goes up when commits or branches may have changed in ways the status does not show. */
  readonly historyVersion = signal(0);
  /** Per changed file, from the last status: its letters and index object id. */
  private statusKeys = new Map<string, string>();
  private readonly statusEmitter = new Emitter<void>();
  /** Fires after each status refresh. */
  readonly onDidRefresh = this.statusEmitter.event;
  private refreshing: Promise<void> | undefined;
  private again = false;

  constructor(
    readonly git: string,
    readonly root: string,
  ) {
    this.name = basename(root);
  }

  abs(rel: string): string {
    return join(this.root, ...rel.split("/"));
  }

  /** `path` relative to the root with forward slashes, if it is inside. */
  rel(path: string): string | undefined {
    const rel = relative(this.root, path);
    return rel === undefined ? undefined : rel.replace(/\\/g, "/");
  }

  /**
   * A key that changes whenever a file's index version may have: HEAD (for
   * clean files), the file's letters, and its index object id.
   */
  statusKey(rel: string): string {
    return `${this.head.peek().commit ?? ""}|${this.statusKeys.get(rel) ?? ""}`;
  }

  /** Reads the status again; calls during a refresh fold into one more. */
  refresh(): Promise<void> {
    if (this.refreshing) {
      this.again = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.again = false;
        await this.loadStatus();
      } while (this.again);
    })().finally(() => (this.refreshing = undefined));
    return this.refreshing;
  }

  private async loadStatus(): Promise<void> {
    const [status, remotes] = await Promise.all([gitStatus(this.git, this.root), gitRemotes(this.git, this.root).catch(() => undefined)]);
    const untracked = settingValue<UntrackedChanges>("git.untrackedChanges", "mixed", { resource: this.root });
    this.statusKeys = new Map(status.files.map((f) => [f.path, `${f.xy}|${f.indexHash ?? ""}`]));
    batch(() => {
      if (!sameHead(this.head.peek(), status.head)) this.head.value = status.head;
      if (remotes && JSON.stringify(remotes) !== JSON.stringify(this.remotes.peek())) this.remotes.value = remotes;
      const groups = resourceGroups(status.files, untracked);
      // Each change knows its repository, for commands given only the change.
      for (const list of Object.values(groups)) for (const r of list) r.root = this.root;
      this.groups.value = groups;
      this.ignored.value = status.ignored;
    });
    this.statusEmitter.fire();
  }

  /** Runs an operation with progress, reports a failure, and refreshes after. */
  async run<T>(work: () => Promise<T>): Promise<T | undefined> {
    this.operations.value++;
    try {
      return await work();
    } catch (err) {
      showGitError(err);
      return undefined;
    } finally {
      this.operations.value--;
      await this.refresh().catch(showGitError);
    }
  }

  /** The count on the activity bar (`git.countBadge`). */
  readonly count = computed(() => {
    const groups = this.groups.value;
    const mode = settingValue<string>("git.countBadge", "all");
    if (mode === "off") return 0;
    const all = [...groups.merge, ...groups.index, ...groups.workingTree, ...groups.untracked];
    return mode === "tracked" ? all.filter((r) => r.type !== "UNTRACKED").length : all.length;
  });

  hasChanges(): boolean {
    const g = this.groups.peek();
    return g.merge.length + g.index.length + g.workingTree.length + g.untracked.length > 0;
  }

  stage(rels: string[]): Promise<void | undefined> {
    return this.run(() => gitStage(this.git, this.root, unique(rels)));
  }

  unstage(rels: string[]): Promise<void | undefined> {
    return this.run(() => gitUnstage(this.git, this.root, unique(rels)));
  }

  /** Tracked files back to their index version. */
  discardTracked(rels: string[]): Promise<void | undefined> {
    return this.run(() => gitDiscard(this.git, this.root, unique(rels)));
  }

  commit(message: string, options: { amend?: boolean; all?: boolean } = {}): Promise<boolean> {
    return this.changingHistory(() => gitCommit(this.git, this.root, message, !!options.amend, !!options.all).then(() => true)).then((ok) => ok === true);
  }

  undoCommit(): Promise<string | undefined> {
    return this.changingHistory(() => gitUndoCommit(this.git, this.root));
  }

  /** An operation after which the Graph view reads the commits again. */
  private async changingHistory<T>(work: () => Promise<T>, remote = false): Promise<T | undefined> {
    if (remote) this.syncing.value++;
    try {
      return await this.run(work);
    } finally {
      if (remote) this.syncing.value--;
      this.historyVersion.value++;
    }
  }

  /** From the branch's remote, or from all of them. */
  fetchRemotes(all = false): Promise<void | undefined> {
    return this.changingHistory(() => gitFetch(this.git, this.root, all), true);
  }

  pull(rebase = false): Promise<void | undefined> {
    return this.changingHistory(() => gitPull(this.git, this.root, rebase), true);
  }

  push(): Promise<void | undefined> {
    return this.changingHistory(() => gitPush(this.git, this.root), true);
  }

  /** Pushes the branch to `remote`, which it follows from then on. */
  publish(remote: string): Promise<void | undefined> {
    return this.changingHistory(() => gitPublish(this.git, this.root, remote), true);
  }

  /** Pulls, then pushes what is still ahead. */
  sync(rebase = false): Promise<void | undefined> {
    return this.changingHistory(() => gitSync(this.git, this.root, rebase), true);
  }

  /** The newest commits of some branches (or of all), for the Graph view. */
  graph(revisions: string[], options: { all?: boolean; limit: number; skip: number }): Promise<GitGraphCommit[]> {
    return gitGraph(this.git, this.root, revisions, options);
  }

  mergeBase(one: string, other: string): Promise<string | null> {
    return gitMergeBase(this.git, this.root, one, other);
  }

  /** What a commit changed, since its first parent. */
  commitChanges(commit: string): Promise<GitCommitChange[]> {
    return gitCommitChanges(this.git, this.root, commit);
  }

  refs(): Promise<GitRef[]> {
    return gitRefs(this.git, this.root);
  }

  checkout(target: string, options: { detach?: boolean; track?: boolean } = {}): Promise<boolean> {
    return this.changingHistory(() => gitCheckout(this.git, this.root, target, options).then(() => true)).then((ok) => ok === true);
  }

  createBranch(name: string, from?: string): Promise<boolean> {
    return this.changingHistory(() => gitCreateBranch(this.git, this.root, name, from).then(() => true)).then((ok) => ok === true);
  }

  /** The newest commits that changed a file. */
  history(rel: string, limit: number): Promise<GitFileCommit[]> {
    return gitFileHistory(this.git, this.root, rel, limit);
  }

  /** What a file was at a commit, or in the index (""). Fails if it was not there. */
  bytesAt(rev: string, rel: string): Promise<Uint8Array> {
    return gitShow(this.git, this.root, rev, rel);
  }

  /** A file's text at HEAD or in the index (""), or undefined when it has none there. */
  async show(rev: "HEAD" | "", rel: string): Promise<string | undefined> {
    try {
      const bytes = await gitShow(this.git, this.root, rev, rel);
      return new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
    } catch {
      return undefined;
    }
  }

  /** Every resource in the groups, for "all" commands. */
  resources(): GitResource[] {
    const g = this.groups.peek();
    return [...g.merge, ...g.index, ...g.workingTree, ...g.untracked];
  }
}

const sameHead = (a: GitHead, b: GitHead) => a.branch === b.branch && a.commit === b.commit && a.upstream === b.upstream && a.ahead === b.ahead && a.behind === b.behind;

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

export function logGitLine(line: string): void {
  const now = new Date();
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
  const [first, ...rest] = line.split("\n");
  gitLog.appendLine(`${stamp} [info] ${first}`);
  for (const extra of rest) gitLog.appendLine(extra);
}

/** Runs a command and reports any error like a git failure. */
export function runReporting(id: string, ...args: unknown[]): void {
  void executeCommand(id, ...args).catch(showGitError);
}
