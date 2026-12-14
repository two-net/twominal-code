// Worktrees for threads (SRS AP-7): a copy of the repository with a branch of
// its own, beside the repository, in which an agent works without touching
// the working copy. What it did can be merged back or thrown away.

import { t } from "../base/l10n";
import { basename, dirname, join } from "../base/paths";
import { gitAhead, gitCommit, gitMerge, gitRefs, gitStage, gitStatus, gitWorktreeAdd, gitWorktreeRemove, stat } from "../platform/ipc";

export interface Worktree {
  /** The folder it is in. */
  path: string;
  branch: string;
  /** The root of the working copy it was made from. */
  repository: string;
  /** The commit of its branch that was merged back last. */
  merged?: string;
}

/** Beside the repository, as VS Code does. */
export function worktreePath(repository: string, branch: string): string {
  return join(dirname(repository), `${basename(repository)}.worktrees`, branch.replace(/[\\/:*?"<>|]+/g, "-"));
}

/** What cannot be the name of a branch and a folder, in words; Git has the last word. */
export function nameProblem(name: string, taken: ReadonlySet<string>): string | undefined {
  if (!name.trim()) return t("Enter a name.");
  if (/[\s~^:?*[\\\u0000-\u001f\u007f]|\.\.|@\{|\/\/|^[-/.]|[/.]$|\.lock$|\/\./.test(name)) return t("This cannot be the name of a branch.");
  return taken.has(name) ? t("There is a branch “{0}” already.", name) : undefined;
}

/** A name that is free, and those that are not. */
export async function worktreeNames(git: string, repository: string): Promise<{ free: string; taken: ReadonlySet<string> }> {
  const taken = new Set((await gitRefs(git, repository)).filter((ref) => ref.kind === "head").map((ref) => ref.name));
  for (let n = 1; ; n++) {
    const free = `agent-${n}`;
    if (!taken.has(free) && !(await exists(worktreePath(repository, free)))) return { free, taken };
  }
}

export const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

export async function addWorktree(git: string, repository: string, branch: string): Promise<Worktree> {
  const path = worktreePath(repository, branch);
  await gitWorktreeAdd(git, repository, path, branch);
  return { path, branch, repository };
}

/** What is only in the worktree: files that are not committed, and commits that were not merged back. */
export interface Unmerged {
  files: number;
  commits: number;
}

export async function unmergedIn(git: string, worktree: Worktree): Promise<Unmerged> {
  // The user may have removed it on their own.
  if (!(await exists(worktree.path))) return { files: 0, commits: 0 };
  const { head, files } = await gitStatus(git, worktree.path);
  const commits = worktree.merged !== undefined && head.commit === worktree.merged ? 0 : await gitAhead(git, worktree.repository, worktree.branch);
  return { files: files.length, commits };
}

/**
 * Commits what is open in the worktree, and merges its branch into what is
 * checked out in the working copy; with `squash`, its changes are staged there
 * and left for the user to commit. `conflicts` are files that Git could not
 * merge: the merge is then open in the working copy.
 */
export async function mergeBack(git: string, worktree: Worktree, message: string, squash: boolean): Promise<{ conflicts: string[]; merged: string | undefined }> {
  if ((await gitStatus(git, worktree.path)).files.length) {
    await gitStage(git, worktree.path, ["."]);
    await gitCommit(git, worktree.path, message, false, false);
  }
  const conflicts = await gitMerge(git, worktree.repository, worktree.branch, squash);
  const { head } = await gitStatus(git, worktree.path);
  return { conflicts, merged: head.commit ?? undefined };
}

export const removeWorktree = (git: string, { repository, path, branch }: Worktree): Promise<void> => gitWorktreeRemove(git, repository, path, branch);
