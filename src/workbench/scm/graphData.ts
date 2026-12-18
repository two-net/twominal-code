// What the Graph view shows of a repository: the commits of the branches it
// follows, with their refs, coloured as VS Code colours them.

import type { GitGraphCommit, GitHead } from "../../platform/ipc";
import { historyItemViews, REF_COLOR, REMOTE_REF_COLOR, type HistoryItem, type HistoryItemView, type HistoryRef } from "./graphModel";
import type { Repository } from "./repository";

/** What the graph reads of a repository. */
export type GraphSource = Pick<Repository, "head" | "graph" | "mergeBase">;

export const headRefOf = (head: GitHead) => (head.branch ? `refs/heads/${head.branch}` : undefined);
export const remoteRefOf = (head: GitHead) => (head.upstream ? `refs/remotes/${head.upstream}` : undefined);

export function shortName(id: string): string {
  return id.replace(/^refs\/(heads|remotes|tags)\//, "");
}

export interface GraphData {
  views: HistoryItemView[];
  /** There are older ones. */
  more: boolean;
}

function refOf(id: string, head: GitHead): HistoryRef | undefined {
  if (id.startsWith("refs/heads/")) return { id, name: shortName(id), icon: id === headRefOf(head) ? "target" : "git-branch" };
  if (id.startsWith("refs/remotes/")) return { id, name: shortName(id), icon: "cloud" };
  if (id.startsWith("refs/tags/")) return { id, name: shortName(id), icon: "tag" };
  return undefined;
}

export function toHistoryItem(commit: GitGraphCommit, head: GitHead): HistoryItem {
  return {
    id: commit.hash,
    parentIds: commit.parents,
    subject: commit.message.split("\n", 1)[0] ?? "",
    message: commit.message,
    author: commit.author,
    email: commit.email,
    timestamp: commit.authored,
    references: commit.refs.flatMap((id) => refOf(id, head) ?? []),
  };
}

/** The graph of what a filter shows: the commits, how they are drawn, and whether there are more. */
export async function readGraph(repository: GraphSource, filter: string, limit: number, show: { incoming: boolean; outgoing: boolean }): Promise<GraphData> {
  const head = repository.head.peek();
  const headRef = headRefOf(head);
  const remoteRef = remoteRefOf(head);
  const revisions = filter === "auto" ? [headRef ?? head.commit, remoteRef].filter((r): r is string => !!r) : filter === "all" ? [] : [filter];
  if (filter !== "all" && !revisions.length) return { views: [], more: false };
  const [commits, mergeBase] = await Promise.all([repository.graph(revisions, { all: filter === "all", limit: limit + 1, skip: 0 }), headRef && remoteRef ? repository.mergeBase(headRef, remoteRef).catch(() => null) : null]);
  const shown = commits.slice(0, limit);
  const colors = new Map<string, string | undefined>();
  if (headRef) {
    colors.set(headRef, REF_COLOR);
    if (remoteRef) colors.set(remoteRef, REMOTE_REF_COLOR);
  }
  // The refs that the graph follows take the colour of their lane.
  if (filter === "all") for (const commit of shown) for (const id of commit.refs) if (!colors.has(id)) colors.set(id, undefined);
  if (filter !== "auto" && filter !== "all" && !colors.has(filter)) colors.set(filter, undefined);
  const follows = (ref: string | undefined) => !!ref && (filter === "auto" || filter === "all" || filter === ref);
  // The upstream's commit, or where it is when nothing is coming in.
  const remoteRevision = shown.find((c) => remoteRef && c.refs.includes(remoteRef))?.hash ?? (head.behind ? "" : (mergeBase ?? ""));
  const views = historyItemViews(
    shown.map((commit) => toHistoryItem(commit, head)),
    {
      colors,
      head: head.commit ? { id: headRef ?? "HEAD", revision: head.commit, name: head.branch ?? head.commit.slice(0, 8) } : undefined,
      remote: remoteRef ? { id: remoteRef, revision: remoteRevision, name: head.upstream! } : undefined,
      mergeBase: mergeBase ?? undefined,
      incoming: show.incoming && follows(remoteRef),
      outgoing: show.outgoing && follows(headRef),
    },
  );
  return { views, more: commits.length > limit };
}
