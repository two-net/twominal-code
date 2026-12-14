// The Timeline view in the Explorer. A click on a commit shows what it
// changed, and one on an item of an extension does what the extension says.

import { t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { monaco } from "../../editor-core/monaco";
import { errorMessage } from "../../platform/ipc";
import { ago } from "../agents/agentText";
import { executeCommand, registerCommand } from "../commands";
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
import { rowKind } from "../ui/rowKind";
import { Tree, type TreeRow } from "../ui/Tree";
import type { TreeNode } from "../ui/treeModel";
import { compareWithFile, hashOf, openAt, openCommit, textAt, titleOf, type OpenWhere } from "./gitTimeline";
import { following, forWorkspace, hasWorkspaceSource, hiddenSources, model, reading, readMore, sources, target, timeline, toggleSource, type TimelineItem } from "./timeline";

type Shown = Exclude<TimelineItem, { kind: "more" }>;

const tell = (work: Promise<unknown>) => void work.catch((error: unknown) => notifications.error(errorMessage(error)));
const copy = (text: string) => tell(writeText(text));

const timelineRows = rowKind<TimelineItem>("timelineItemFocused");

function rowOf({ value }: TreeNode<TimelineItem>): TreeRow {
  if (value.kind === "more") return { label: t("Load more"), text: t("Load more"), icon: <Codicon name="more" /> };
  if (value.kind === "change") {
    const label = value.change.group === "index" ? t("Staged Changes") : value.change.group === "merge" ? t("Merge Changes") : t("Uncommitted Changes");
    return { label, text: label, icon: <Codicon name="git-commit" />, description: statusText(value.change.type) };
  }
  if (value.kind === "other") {
    const { label, description, icon, tooltip, time, spoken, alike } = value;
    const decoration = alike?.scheme === "file" ? fileDecoration(alike.fsPath) : undefined;
    return {
      label,
      text: label,
      aria: spoken,
      state: decoration?.tooltip,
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
    ...(other && other.toString() !== text.toString() ? [{ label: t("Compare with Selected"), command: "git.timeline.compareWithSelected", args: [item] }] : []),
    { label: t("Select for Compare"), command: "git.timeline.selectForCompare", args: [item] },
  ];
}

function compareWithSelected(item: Shown): void {
  const text = textOf(item);
  const other = selected && textOf(selected);
  if (!text || !other) return void notifications.info(t("Select something for the comparison first, with 'Select for Compare'."));
  tell(openDiff(other, text, `${basename(other.path)} (${nameOf(selected!)}) ↔ ${basename(text.path)} (${nameOf(item)})`));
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
  return { context, argument: { id: item.id, label: t("Uncommitted Changes"), timestamp: Date.now(), contextValue: context } };
}

function ownItems(item: Shown): ContextMenuItem[] {
  if (item.kind !== "commit") return item.kind === "change" || item.open ? [{ group: "1_actions" }, { label: item.kind === "change" ? t("Open Changes") : t("Open"), command: "git.timeline.openDiff", args: [item] }] : [];
  return [
    { group: "1_actions" },
    { label: t("Open Changes"), command: "git.timeline.openDiff", args: [item] },
    ...(timeline.peek()?.resource ? [{ label: t("Compare with the File on Disk"), command: "twominal.timeline.compareWithFile", args: [item] }] : []),
    { label: t("Open File at This Commit"), enabled: !item.commit.deleted, command: "twominal.timeline.openFile", args: [item] },
  ];
}

function menuOf({ value }: TreeNode<TimelineItem>): void {
  const now = timeline.peek();
  if (!now || value.kind === "more") return;
  const own: ContextMenuItem[] = [...ownItems(value), ...compareItems(value)];
  if (value.kind === "commit") own.push({ group: "5_copy" }, { label: t("Copy Commit ID"), command: "git.timeline.copyCommitId", args: [value] }, { label: t("Copy Commit Message"), command: "git.timeline.copyCommitMessage", args: [value] });
  const { context, argument } = argumentOf(value);
  const source = value.source.id;
  const items = contextMenu("timeline/item/context", own, { context: { timelineItem: context, timelineSource: source, timelineFollowActiveEditor: following.peek(), listMultiSelection: false }, args: [argument, now.resource, source] });
  if (items.length) void showContextMenu(items);
}

export function registerTimelineItemCommands(): void {
  const add = (id: string, title: string, run: (item: Shown) => void) =>
    registerCommand({ id, title, category: t("Timeline"), precondition: "timelineItemFocused", run: timelineRows.on((item) => (item.kind === "more" ? undefined : run(item))) });
  add("git.timeline.openDiff", t("Open Changes"), (item) => tell(openItem(item, { preview: false })));
  add("twominal.timeline.compareWithFile", t("Compare with the File on Disk"), (item) => {
    const file = timeline.peek()?.resource;
    if (item.kind === "commit" && file) tell(compareWithFile(item.repository, item.commit, file));
  });
  add("twominal.timeline.openFile", t("Open File at This Commit"), (item) => item.kind === "commit" && !item.commit.deleted && tell(openAt(item.repository, item.commit)));
  add("git.timeline.selectForCompare", t("Select for Compare"), (item) => textOf(item) && void (selected = item));
  add("git.timeline.compareWithSelected", t("Compare with Selected"), compareWithSelected);
  add("git.timeline.copyCommitId", t("Copy Commit ID"), (item) => item.kind === "commit" && copy(item.commit.hash));
  add("git.timeline.copyCommitMessage", t("Copy Commit Message"), (item) => item.kind === "commit" && copy(item.commit.message));
}

export function TimelineView() {
  const now = timeline.value;
  if (!now && !forWorkspace.value && !target.value) return <div class="view-empty">{t("The active editor has no file whose timeline could be shown.")}</div>;
  if (!now?.items.length) return <div class="view-empty">{reading.value ? t("Reading the timeline…") : forWorkspace.value ? t("There is no timeline for this workspace yet.") : t("Nothing is known about the history of this file yet.")}</div>;
  const open = (node: TreeNode<TimelineItem>, where: OpenWhere) => tell(openItem(node.value, where));
  return <Tree model={model} kind={timelineRows} label={t("Timeline")} row={rowOf} onOpen={(node, keep) => open(node, { preview: keep, preserveFocus: keep })} onMenu={(node) => node && menuOf(node)} />;
}

/** Which sources are shown. One can have a timeline for files and one for the workspace. */
export function filterTimeline(): void {
  const all = new Map(sources.peek().map(({ id, label }) => [id, label]));
  void showContextMenu([...all].map(([id, label]) => ({ label, checked: !hiddenSources.peek().includes(id), choice: () => toggleSource(id) })));
}

export function TimelineActions() {
  const follows = following.value;
  const whole = forWorkspace.value;
  return (
    <MenuActions menu="timeline/title" context={{ timelineForWorkspace: whole, timelineFollowActiveEditor: follows }} args={[whole ? undefined : target.value]}>
      {hasWorkspaceSource.value && (
        <button type="button" class="action-button" title={whole ? t("Show the Timeline of the Active File") : t("Show the Timeline of the Workspace")} aria-label={t("Timeline of the Workspace")} aria-pressed={whole} onClick={() => void executeCommand(whole ? "twominal.timeline.showActiveFile" : "timeline.showWorkspace")}>
          <Codicon name="root-folder" />
        </button>
      )}
      {!whole && (
        <button type="button" class="action-button" title={follows ? t("Pin the Current Timeline") : t("Unpin the Current Timeline")} aria-label={t("Pin the Current Timeline")} aria-pressed={!follows} onClick={() => void executeCommand("timeline.toggleFollowActiveEditor")}>
          <Codicon name={follows ? "pin" : "pinned"} />
        </button>
      )}
      {(sources.value.length > 1 || hiddenSources.value.length > 0) && (
        <button type="button" class="action-button" title={t("Filter Timeline")} aria-label={t("Filter Timeline")} aria-haspopup="menu" onClick={() => void executeCommand("twominal.timeline.filter")}>
          <Codicon name={hiddenSources.value.length ? "filter-filled" : "filter"} />
        </button>
      )}
      <button type="button" class="action-button" title={t("Refresh")} aria-label={t("Refresh")} onClick={() => void executeCommand("timeline.refresh")}>
        <Codicon name="refresh" />
      </button>
    </MenuActions>
  );
}
