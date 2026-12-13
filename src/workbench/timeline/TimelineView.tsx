// The Timeline view in the Explorer: the commits that changed a file. A
// click shows what one of them changed.

import { errorMessage } from "../../platform/ipc";
import { monaco } from "../../editor-core/monaco";
import { ago } from "../agents/agentText";
import { settingValue } from "../config/settingValue";
import { contextMenu } from "../menus";
import { notifications } from "../notifications/notifications";
import { statusText } from "../scm/gitModel";
import { showContextMenu } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { Tree, type TreeRow } from "../ui/Tree";
import type { TreeNode } from "../ui/treeModel";
import { compareWithFile, following, hashOf, model, openAt, openCommit, openItem, reading, refresh, target, timeline, titleOf, type OpenWhere, type TimelineItem } from "./timeline";

const tell = (work: Promise<unknown>) => void work.catch((error: unknown) => notifications.error(errorMessage(error)));
const copy = (text: string) => tell(navigator.clipboard.writeText(text));

function rowOf({ value }: TreeNode<TimelineItem>): TreeRow {
  if (value.kind === "more") return { label: "Load more", text: "Load more", icon: <Codicon name="more" /> };
  if (value.kind === "change") {
    const label = value.change.group === "index" ? "Staged Changes" : value.change.group === "merge" ? "Merge Changes" : "Uncommitted Changes";
    return { label, text: label, icon: <Codicon name="git-commit" />, description: statusText(value.change.type) };
  }
  const { commit } = value;
  const title = titleOf(commit);
  const time = settingValue<string>("git.timeline.date", "committed") === "authored" ? commit.authored : commit.committed;
  const author = settingValue<boolean>("git.timeline.showAuthor", true) ? commit.author : "";
  return {
    label: title,
    text: title,
    icon: <Codicon name="git-commit" />,
    description: [author, ago(time)].filter(Boolean).join(", "),
    hover: () => `${commit.author}, ${new Date(time).toLocaleString()} (${hashOf(commit)})\n\n${commit.message}`,
  };
}

/** The items of extensions get what VS Code's Git gives them. */
function menuOf({ value }: TreeNode<TimelineItem>): void {
  const now = timeline.peek();
  if (!now || value.kind === "more") return;
  const commit = value.kind === "commit" ? value.commit : undefined;
  const own = commit
    ? [
        { group: "1_actions" },
        { label: "Open Changes", run: () => tell(openCommit(now, commit, { preview: false })) },
        { label: "Compare with the File on Disk", run: () => tell(compareWithFile(now, commit)) },
        { label: "Open File at This Commit", enabled: !commit.deleted, run: () => tell(openAt(now, commit)) },
        { group: "5_copy" },
        { label: "Copy Commit ID", run: () => copy(commit.hash) },
        { label: "Copy Commit Message", run: () => copy(commit.message) },
      ]
    : [{ group: "1_actions" }, { label: "Open Changes", run: () => tell(openItem(value, { preview: false })) }];
  const item = commit
    ? { id: commit.hash, ref: commit.hash, previousRef: commit.parent ?? "", message: commit.message, label: titleOf(commit), timestamp: commit.committed, contextValue: "git:file:commit" }
    : { id: value.id, label: "Uncommitted Changes", timestamp: Date.now(), contextValue: value.kind === "change" && value.change.group === "index" ? "git:file:index" : "git:file:working" };
  void showContextMenu(contextMenu("timeline/item/context", own, { context: { timelineItem: item.contextValue, timelineSource: "git-history", timelineFollowActiveEditor: following.peek() }, args: [item, monaco.Uri.file(now.path), "git-history"] }));
}

export function TimelineView() {
  const now = timeline.value;
  if (!now) return <div class="view-empty">{target.value === undefined ? "The active editor has no file whose timeline could be shown." : reading.value ? "Reading the history…" : "This file is in no Git repository."}</div>;
  if (!now.items.length) return <div class="view-empty">No commit has changed this file yet.</div>;
  const open = (node: TreeNode<TimelineItem>, where: OpenWhere) => tell(openItem(node.value, where));
  return <Tree model={model} label="Timeline" row={rowOf} onOpen={(node, keep) => open(node, { preview: keep, preserveFocus: keep })} onMenu={(node) => node && menuOf(node)} />;
}

export function TimelineActions() {
  const follows = following.value;
  return (
    <>
      <button type="button" class="action-button" title={follows ? "Pin the Current Timeline" : "Unpin the Current Timeline"} aria-label="Pin the Current Timeline" aria-pressed={!follows} onClick={() => (following.value = !follows)}>
        <Codicon name={follows ? "pin" : "pinned"} />
      </button>
      <button type="button" class="action-button" title="Refresh" aria-label="Refresh" onClick={() => void refresh()}>
        <Codicon name="refresh" />
      </button>
    </>
  );
}
