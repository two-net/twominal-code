// What one lane changed and did not commit, for another one to review
// (SRS HAR-9): a diff against the last commit. It goes along with the message,
// so the other lane sees the same as the user, wherever it works itself.

import { t } from "../base/l10n";
import { unifiedDiff, type FileText } from "../base/lines";
import { join } from "../base/paths";
import { comparableText, presentText } from "../editor-core/workspaceEdit";
import { gitRoot, gitShow, gitStatus, realPaths, type GitFileStatus } from "../platform/ipc";
import type { ContentPart } from "./protocol/types";
import type { AgentSession } from "./session";

/** A longer diff would fill the context of the one that reads it. */
const DIFF_LIMIT = 60_000;

export interface OpenChanges {
  /** The root of the working copy or the worktree. */
  root: string;
  diff: string;
  /** How many files the diff has. */
  files: number;
  /** Files that changed and are not in the diff: too much, or no text. */
  left: string[];
}

/**
 * In a worktree all that is not committed is the lane's. In the working copy,
 * which others change too, it is what the lane itself changed. Throws with
 * words for the user if there is no repository.
 */
export async function openChanges(git: string | undefined, thread: AgentSession): Promise<OpenChanges> {
  const root = git === undefined ? null : await gitRoot(git, thread.folder);
  if (git === undefined || root === null) throw new Error(t("A review needs a Git repository, as it is about what changed since the last commit."));
  const { head, files } = await gitStatus(git, root);
  const own = thread.worktree.peek() ? undefined : await changedBy(thread);
  const paths = files.map((file) => join(root, file.path));
  const real = own?.size ? await realPaths(paths) : [];
  const result: OpenChanges = { root, diff: "", files: 0, left: [] };
  for (const [index, file] of files.entries()) {
    const path = paths[index];
    if (own && !own.has(real[index])) continue;
    const diff = await diffOf(git, root, file, path, head.commit !== null).catch(() => undefined);
    // It is as it was: only its place in the index or its rights differ.
    if (diff === "") continue;
    if (diff === undefined || result.diff.length + diff.length > DIFF_LIMIT) {
      result.left.push(file.path);
      continue;
    }
    result.diff += diff;
    result.files++;
  }
  return result;
}

/** The files that the turns of a thread changed, by where they really are: Git names them so. */
async function changedBy(thread: AgentSession): Promise<ReadonlySet<string>> {
  const paths = [...thread.transcript.changes.turns.peek().values()].flatMap((turn) => (turn.undone ? [] : turn.files.map((file) => file.path)));
  return new Set(await realPaths([...new Set(paths)]));
}

async function diffOf(git: string, root: string, { path, origPath, xy }: GitFileStatus, file: string, committed: boolean): Promise<string> {
  // One that Git does not know yet, or only since the last commit.
  const isNew = !committed || xy === "??" || (xy.startsWith("A") && origPath === undefined);
  const before: FileText = isNew ? null : comparableText(await gitShow(git, root, "HEAD", origPath ?? path), file).text;
  return unifiedDiff(path, before, await presentText(file), origPath);
}

/** The message that asks for the review. How to go about it is said in `laneText.ts`. */
export function reviewRequest(lane: string, { root, diff, files, left }: OpenChanges, elsewhere: boolean): ContentPart[] {
  const text = [
    `Review the uncommitted changes of ${lane}${files ? `, in ${files} ${files === 1 ? "file" : "files"}` : ""}.`,
    ...(elsewhere ? [`The files are in ${root}, not where you work.`] : []),
    ...(left.length ? [`These changed too, but are too large or are not text, so they are not in the diff: ${left.join(", ")}`] : []),
  ].join("\n");
  return [{ type: "text", text }, ...(diff ? [{ type: "resource" as const, uri: "attachment:///changes.diff", text: diff }] : [])];
}
