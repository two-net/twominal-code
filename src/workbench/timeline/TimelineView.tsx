// The Timeline view in the Explorer. A click on a commit shows what it
// changed, and one on an item of an extension does what the extension says.

import { basename } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { errorMessage } from "../../platform/ipc";
import { ago } from "../agents/agentText";
import { settingValue } from "../config/settingValue";
import { fileDecoration } from "../decorations/decorations";
import { openDiff } from "../editor/openCommands";
import { contextMenu } from "../menus";
import { notifications } from "../notifications/notifications";
import { statusText } from "../scm/gitModel";
import { openChange } from "../scm/scmService";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { AnyIcon } from "../ui/FileIcon";
import { Codicon } from "../ui/labels";
import { MenuActions } from "../ui/MenuActions";
import { Tree, type TreeRow } from "../ui/Tree";
import type { TreeNode } from "../ui/treeModel";
import { compareWithFile, hashOf, openAt, openCommit, textAt, titleOf, type OpenWhere } from "./gitTimeline";
import { following, forWorkspace, hasWorkspaceSource, hiddenSources, model, reading, readMore, refresh, sources, target, timeline, toggleSource, type TimelineItem } from "./timeline";

type Shown = Exclude<TimelineItem, { kind: "more" }>;

const tell = (work: Promise<unknown>) => void work.catch((error: unknown) => notifications.error(errorMessage(error)));
const copy = (text: string) => tell(navigator.clipboard.writeText(text));

function rowOf({ value }: TreeNode<TimelineItem>): TreeRow {
  if (value.kind === "more") return { label: "Load more", text: "Load more", icon: <Codicon name="more" /> };
  if (value.kind === "change") {
    const label = value.change.group === "index" ? "Staged Changes" : value.change.group === "merge" ? "Merge Changes" : "Uncommitted Changes";
    return { label, text: label, icon: <Codicon name="git-commit" />, description: statusText(value.change.type) };
  }
  if (value.kind === "other") {
    const { label, description, icon, tooltip, time, spoken, alike } = value;
    const decoration = alike?.scheme === "file" ? fileDecoration(alike.fsPath) : undefined;
    return {
      label,
      text: label,
      aria: spoken,
      icon: <AnyIcon icon={icon} />,
      description: [description, ago(time)].filter(Boolean).join(", "),
      hover: () => tooltip ?? `${label}\n\n${new Date(time).toLocaleString()}`,
      color: decoration?.color,
      class: decoration?.strikethrough ? "deco-strike" : undefined,
      end: decoration?.letter && (
        <span class="deco-letter" style={decoration.color ? { color: decoration.color } : undefined}>
          {decoration.letter}
        </span>
      ),
    };
  }
  const { commit, time } = value;
  const title = titleOf(commit);
  const author = settingValue<boolean>("git.timeline.showAuthor", true) ? commit.author : "";
  return {
    label: title,
    text: title,
    icon: <Codicon name="git-commit" />,
    description: [author, ago(time)].filter(Boolean).join(", "),
    hover: () => `${commit.author}, ${new Date(time).toLocaleString()} (${hashOf(commit)})\n\n${commit.message}`,
  };
}

export async function openItem(item: TimelineItem, where: OpenWhere): Promise<void> {
  if (item.kind === "more") await readMore();
  else if (item.kind === "change") await openChange(item.repository, item.change, where);
  else if (item.kind === "commit") await openCommit(item.repository, item.commit, where);
  else await item.open?.();
}

/** The file as it was then, if the item is about one. */
const textOf = (item: Shown): monaco.Uri | undefined => (item.kind === "commit" ? textAt(item.repository, item.commit) : item.kind === "other" ? item.resource : undefined);
const nameOf = (item: Shown): string => (item.kind === "commit" ? hashOf(item.commit) : item.kind === "other" ? item.label : "");
/** What "Compare with Selected" compares with. */
let selected: Shown | undefined;

function compareItems(item: Shown): ContextMenuItem[] {
  const text = textOf(item);
  if (!text) return [];
  const other = selected && textOf(selected);
  return [
    { group: "3_compare" },
    ...(other && other.toString() !== text.toString() ? [{ label: "Compare with Selected", run: () => tell(openDiff(other, text, `${basename(other.path)} (${nameOf(selected!)}) ↔ ${basename(text.path)} (${nameOf(item)})`)) }] : []),
    { label: "Select for Compare", run: () => void (selected = item) },
  ];
}

/** Items of Git give extensions what VS Code's Git gives them. */
function argumentOf(item: Shown): { context: string | undefined; argument: unknown } {
  if (item.kind === "other") return { context: item.context, argument: item.argument };
  if (item.kind === "commit") {
    const { commit, time } = item;
    const context = "git:file:commit";
    return { context, argument: { id: commit.hash, ref: commit.hash, previousRef: commit.parent ?? "", message: commit.message, label: titleOf(commit), timestamp: time, contextValue: context } };
  }
  const context = item.change.group === "index" ? "git:file:index" : "git:file:working";
  return { context, argument: { id: item.id, label: "Uncommitted Changes", timestamp: Date.now(), contextValue: context } };
}

function ownItems(item: Shown): ContextMenuItem[] {
  if (item.kind !== "commit") return item.kind === "change" || item.open ? [{ group: "1_actions" }, { label: item.kind === "change" ? "Open Changes" : "Open", run: () => tell(openItem(item, { preview: false })) }] : [];
  const { repository, commit } = item;
  const file = timeline.peek()?.resource;
  return [
    { group: "1_actions" },
    { label: "Open Changes", run: () => tell(openCommit(repository, commit, { preview: false })) },
    ...(file ? [{ label: "Compare with the File on Disk", run: () => tell(compareWithFile(repository, commit, file)) }] : []),
    { label: "Open File at This Commit", enabled: !commit.deleted, run: () => tell(openAt(repository, commit)) },
  ];
}

function menuOf({ value }: TreeNode<TimelineItem>): void {
  const now = timeline.peek();
  if (!now || value.kind === "more") return;
  const own: ContextMenuItem[] = [...ownItems(value), ...compareItems(value)];
  if (value.kind === "commit") own.push({ group: "5_copy" }, { label: "Copy Commit ID", run: () => copy(value.commit.hash) }, { label: "Copy Commit Message", run: () => copy(value.commit.message) });
  const { context, argument } = argumentOf(value);
  const source = value.source.id;
  const items = contextMenu("timeline/item/context", own, { context: { timelineItem: context, timelineSource: source, timelineFollowActiveEditor: following.peek(), listMultiSelection: false }, args: [argument, now.resource, source] });
  if (items.length) void showContextMenu(items);
}

export function TimelineView() {
  const now = timeline.value;
  if (!now && !forWorkspace.value && !target.value) return <div class="view-empty">The active editor has no file whose timeline could be shown.</div>;
  if (!now?.items.length) return <div class="view-empty">{reading.value ? "Reading the timeline…" : forWorkspace.value ? "There is no timeline for this workspace yet." : "Nothing is known about the history of this file yet."}</div>;
  const open = (node: TreeNode<TimelineItem>, where: OpenWhere) => tell(openItem(node.value, where));
  return <Tree model={model} label="Timeline" row={rowOf} onOpen={(node, keep) => open(node, { preview: keep, preserveFocus: keep })} onMenu={(node) => node && menuOf(node)} />;
}

/** Which sources are shown. One can have a timeline for files and one for the workspace. */
function filter(): void {
  const all = new Map(sources.peek().map(({ id, label }) => [id, label]));
  void showContextMenu([...all].map(([id, label]) => ({ label, checked: !hiddenSources.peek().includes(id), run: () => toggleSource(id) })));
}

export function TimelineActions() {
  const follows = following.value;
  const whole = forWorkspace.value;
  return (
    <MenuActions menu="timeline/title" context={{ timelineForWorkspace: whole, timelineFollowActiveEditor: follows }} args={[whole ? undefined : target.value]}>
      {hasWorkspaceSource.value && (
        <button type="button" class="action-button" title={whole ? "Show the Timeline of the Active File" : "Show the Timeline of the Workspace"} aria-label="Timeline of the Workspace" aria-pressed={whole} onClick={() => (forWorkspace.value = !whole)}>
          <Codicon name="root-folder" />
        </button>
      )}
      {!whole && (
        <button type="button" class="action-button" title={follows ? "Pin the Current Timeline" : "Unpin the Current Timeline"} aria-label="Pin the Current Timeline" aria-pressed={!follows} onClick={() => (following.value = !follows)}>
          <Codicon name={follows ? "pin" : "pinned"} />
        </button>
      )}
      {(sources.value.length > 1 || hiddenSources.value.length > 0) && (
        <button type="button" class="action-button" title="Filter Timeline" aria-label="Filter Timeline" aria-haspopup="menu" onClick={filter}>
          <Codicon name={hiddenSources.value.length ? "filter-filled" : "filter"} />
        </button>
      )}
      <button type="button" class="action-button" title="Refresh" aria-label="Refresh" onClick={() => void refresh()}>
        <Codicon name="refresh" />
      </button>
    </MenuActions>
  );
}
