// The Comments panel (SRS EXT-6): the threads of all files.

import { effect, signal, untracked } from "@preact/signals";
import { plural, t } from "../../base/l10n";
import { basename } from "../../base/paths";
import type { monaco } from "../../editor-core/monaco";
import { ago } from "../agents/agentText";
import { executeCommand } from "../commands";
import { editors } from "../editor/editors";
import { FileIcon } from "../ui/FileIcon";
import { plainText } from "../ui/hover";
import { Codicon } from "../ui/labels";
import { Tree, type TreeRow } from "../ui/Tree";
import { TreeModel, type TreeNode } from "../ui/treeModel";
import { relativeLabel } from "../workspace";
import { enterThread } from "./commentEditor";
import { compareThreads, lineOf, threads, threadsVersion, written, type CommentThread } from "./comments";

type Item = { id: string; uri: monaco.Uri; thread?: CommentThread };

/** Whether those that are resolved are in the list. */
export const showResolved = signal(true);

const listed = (): CommentThread[] => written().filter((thread) => showResolved.value || !thread.info.peek().resolved).sort(compareThreads);

export const collapseFiles = (): void => model.collapseAll();
const model = new TreeModel<Item>({
  children: async (parent) => {
    const all = untracked(listed);
    const of = (uri: monaco.Uri) => all.filter((thread) => thread.info.peek().uri.toString() === uri.toString());
    if (parent) return of(parent.uri).map((thread) => ({ id: `${parent.id}\0${thread.id}`, uri: parent.uri, thread }));
    return [...new Map(all.map((thread) => [thread.info.peek().uri.toString(), thread.info.peek().uri]))].map(([id, uri]) => ({ id, uri }));
  },
  idOf: ({ id }) => id,
  stateOf: ({ thread }) => (thread ? "leaf" : "open"),
});

const fileLabel = (uri: monaco.Uri) => basename(uri.path) || uri.toString(true);
/** The folder that a file is in, if that says more than its name; else what kind of text it is. */
function placeOf(uri: monaco.Uri, label: string): string | undefined {
  if (uri.scheme !== "file") return uri.scheme;
  const path = relativeLabel(uri.fsPath);
  return path === label ? undefined : path;
}
const firstLine = (text: string) => text.trim().split("\n")[0]!.slice(0, 300);

function rowOf({ value: { uri, thread } }: TreeNode<Item>): TreeRow {
  void threadsVersion.value;
  if (!thread) {
    const label = fileLabel(uri);
    return { label, text: label, icon: <FileIcon path={uri.path} />, description: placeOf(uri, label) };
  }
  const info = thread.info.value;
  const [first, ...rest] = info.comments;
  if (!first) return { label: "", text: "" };
  const said = firstLine(plainText(first.body));
  const place = info.range ? t("[Ln {0}]", info.range.startLineNumber) : t("[File]");
  const more = rest.length ? plural(rest.length, "1 reply, the last by {1}", "{0} replies, the last by {1}", rest.at(-1)!.author.name) : "";
  const time = first.time === undefined ? "" : ago(first.time);
  return {
    label: `${first.author.name}: ${said}`,
    text: `${first.author.name}: ${said}`,
    icon: <Codicon name={info.resolved ? "comment" : "comment-unresolved"} />,
    description: [place, time, more, info.resolved ? t("resolved") : ""].filter(Boolean).join(" · "),
    hover: () => first.body,
  };
}

async function open({ value: { uri, thread } }: TreeNode<Item>, keep: boolean): Promise<void> {
  if (!thread) return;
  const { range } = thread.info.peek();
  const line = Math.max(1, lineOf({ range }));
  await editors.openPlace(uri, { preserveFocus: keep, selection: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1 } });
  thread.setOpen(true);
  if (!keep) enterThread(false, thread);
}

export function CommentsView() {
  if (model.loaded.value && model.isEmpty) return <div class="view-empty">{written().length ? t("All comments are resolved.") : t("There are no comments in this workspace yet.")}</div>;
  return <Tree model={model} label={t("Comments")} row={rowOf} onOpen={(node, keep) => void open(node, keep)} foldsOnClick={({ value }) => !value.thread} />;
}

export function CommentsActions() {
  const all = showResolved.value;
  return (
    <>
      <button type="button" class={`action-button${all ? "" : " checked"}`} title={t("Show Only Unresolved Comments")} aria-label={t("Show Only Unresolved Comments")} aria-pressed={!all} onClick={() => void executeCommand("twominal.comments.toggleResolved")}>
        <Codicon name="filter" />
      </button>
      <button type="button" class="action-button" title={t("Collapse All")} aria-label={t("Collapse All")} onClick={() => void executeCommand("twominal.comments.collapseFiles")}>
        <Codicon name="collapse-all" />
      </button>
    </>
  );
}

export const focusComments = (): void => model.viewport?.focus();

export function followComments(): void {
  effect(() => {
    void [threads.value, threadsVersion.value, showResolved.value];
    untracked(() => void model.refresh());
  });
}
