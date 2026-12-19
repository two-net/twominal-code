// The Graph view of Source Control (SRS WB-9), as in VS Code: the commits of
// the branch that is checked out and of its upstream, in coloured lanes, with
// the changes that are not pushed or pulled yet above them. A commit opens to
// the files it changed, and a file to its diff.

import { computed, signal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../base/l10n";
import { basename, dirname } from "../../base/paths";
import type { GitCommitChange, GitRef } from "../../platform/ipc";
import { ago } from "../agents/agentText";
import { executeCommand } from "../commands";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { openDiff } from "../editor/openCommands";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { FileIcon } from "../ui/FileIcon";
import { Codicon } from "../ui/labels";
import { moveBetweenRows } from "../ui/rowKeys";
import { tildify } from "../ui/paths";
import type { GitColor } from "./gitModel";
import { gitUri, NOTHING } from "./gitTexts";
import { readGraph, shortName, type GraphData } from "./graphData";
import { circleIndex, graphShapes, LANE_HEIGHT, LANE_WIDTH, textOn, type GraphShapes, type HistoryItem, type HistoryItemView, type HistoryRef, type Lane } from "./graphModel";
import { action } from "./parts";
import type { Repository } from "./repository";
import { gitColorVar, scm } from "./scmService";
import { selectionMode } from "./selection";

export const GRAPH_ID = "workbench.scm.history";

// ---- Which repository, and which branches ----

/** The repository picked for the graph, or "auto": the active one. */
const pickedRoot = signal<string>("auto");

export const graphRepository = computed<Repository | undefined>(() => {
  const all = scm.state.value === "ready" ? scm.repositories.value : [];
  const picked = pickedRoot.value !== "auto" ? all.find((r) => r.root === pickedRoot.value) : undefined;
  const active = scm.repository.value;
  return picked ?? (active && all.includes(active) ? active : all[0]);
});

/** Per repository: "auto" (the branch and its upstream), "all", or a ref's full name. */
const filters = signal<Readonly<Record<string, string>>>({});
const filterOf = (repository: Repository): string => filters.value[repository.root] ?? "auto";

/** Commits opened to their files, by hash. */
const expanded = signal<ReadonlySet<string>>(new Set());
/** Reads the graph again, as Refresh does. */
const reloads = signal(0);


/** A ref's full name, from its kind and short name. */
const fullName = (ref: GitRef) => (ref.kind === "head" ? `refs/heads/${ref.name}` : ref.kind === "remote" ? `refs/remotes/${ref.name}` : `refs/tags/${ref.name}`);

function filterLabel(repository: Repository): string {
  const filter = filterOf(repository);
  return filter === "auto" ? t("Auto") : filter === "all" ? t("All") : shortName(filter);
}

function filterTooltip(repository: Repository): string {
  const filter = filterOf(repository);
  if (filter === "all") return t("All branches and tags");
  if (filter !== "auto") return shortName(filter);
  const head = repository.head.value;
  return [head.branch, head.upstream].filter(Boolean).join(", ");
}

export async function pickGraphRepository(): Promise<void> {
  const all = scm.repositories.peek();
  const items: (QuickPickItem & { root: string })[] = [
    { label: t("Auto"), description: t("The repository of the active editor"), icon: "repo", root: "auto" },
    ...all.map((r) => ({ label: r.name, description: tildify(r.root), icon: "repo", root: r.root })),
  ];
  const picked = await quickInput.pick(items, { placeholder: t("Select a source control repository"), matchOnDescription: true });
  if (picked) pickedRoot.value = picked.root;
}

export async function pickGraphBranches(): Promise<void> {
  const repository = graphRepository.peek();
  if (!repository) return;
  const items = repository.refs().then((refs) => {
    const list: (QuickPickItem & { filter: string })[] = [
      { label: t("Auto"), description: filterTooltip(repository), icon: "git-branch", filter: "auto" },
      { label: t("All"), description: t("All branches and tags"), icon: "git-branch", filter: "all" },
    ];
    const add = (kind: GitRef["kind"], title: string, icon: string) =>
      refs.filter((ref) => ref.kind === kind).forEach((ref, i) => list.push({ label: ref.name, description: ref.commit, icon, filter: fullName(ref), separator: i === 0 ? title : undefined }));
    add("head", t("branches"), "git-branch");
    add("remote", t("remote branches"), "cloud");
    add("tag", t("tags"), "tag");
    return list;
  });
  const picked = await quickInput.pick(items, { placeholder: t("Select the branches to show in the graph"), matchOnDescription: true, keepOrder: true });
  if (picked) filters.value = { ...filters.peek(), [repository.root]: picked.filter };
}

export function refreshGraph(): void {
  reloads.value++;
}

export function revealCurrentCommit(): void {
  const row = document.querySelector<HTMLElement>(`[data-pane="${GRAPH_ID}"] .scm-graph-item.current`);
  row?.scrollIntoView({ block: "nearest" });
  row?.focus();
}

function useGraph(repository: Repository) {
  const head = repository.head.value;
  const history = repository.historyVersion.value;
  void configuration.version.value;
  const filter = filterOf(repository);
  const pageSize = Math.min(1000, Math.max(1, settingValue("scm.graph.pageSize", 50)));
  const show = { incoming: settingValue("scm.graph.showIncomingChanges", true), outgoing: settingValue("scm.graph.showOutgoingChanges", true) };
  const [data, setData] = useState<GraphData | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [limit, setLimit] = useState(pageSize);
  const key = JSON.stringify([head, history, filter, show, limit, reloads.value]);
  useEffect(() => {
    let stale = false;
    setLoading(true);
    readGraph(repository, filter, Math.max(limit, pageSize), show)
      .then((read) => !stale && setData(read))
      .catch(() => !stale && setData({ views: [], more: false }))
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [key]);
  const loadMore = () => {
    if (!loading && data?.more) setLimit((data.views.filter((v) => v.kind === "HEAD" || v.kind === "node").length || limit) + pageSize);
  };
  return { data, loading, loadMore };
}

// ---- Drawing ----

function Lanes({ shapes, kind }: { shapes: GraphShapes; kind: string }) {
  return (
    <svg class={`scm-graph-lanes ${kind}`} width={shapes.width} height={LANE_HEIGHT} aria-hidden="true">
      {shapes.paths.map((path, i) => (
        <path key={`p${i}`} d={path.d} fill="none" stroke-width="1" stroke-linecap="round" style={{ stroke: path.color }} />
      ))}
      {shapes.circles.map((c, i) =>
        c.hole ? (
          <g key={`c${i}`}>
            <circle class="hole" cx={c.cx} cy={c.cy} r={c.r} />
            <circle class="hole-state" cx={c.cx} cy={c.cy} r={c.r} />
          </g>
        ) : c.dashed ? (
          <circle key={`c${i}`} cx={c.cx} cy={c.cy} r={c.r} fill="none" stroke-width="1" stroke-dasharray="4,2" style={{ stroke: c.dashed }} />
        ) : (
          <circle key={`c${i}`} class={c.ring ? "ring" : undefined} cx={c.cx} cy={c.cy} r={c.r} style={{ fill: c.fill }} />
        ),
      )}
    </svg>
  );
}

/** The lanes that go on past the files of an opened commit; its own is thicker. */
function LanesThrough({ lanes, own }: { lanes: readonly Lane[]; own: number }) {
  return (
    <svg class="scm-graph-lanes" width={LANE_WIDTH * (lanes.length + 1)} height={LANE_HEIGHT} aria-hidden="true">
      {lanes.map((lane, i) => (
        <path key={i} d={`M ${LANE_WIDTH * (i + 1)} 0 V ${LANE_HEIGHT}`} fill="none" stroke-width={i === own ? "3" : "1"} stroke-linecap="round" style={{ stroke: lane.color }} />
      ))}
    </svg>
  );
}

function Badge({ refs, named }: { refs: readonly HistoryRef[]; named: boolean }) {
  const [first] = refs;
  if (!first) return null;
  const color = first.color;
  return (
    <span class="scm-graph-badge" style={color ? { background: color, color: textOn(color) } : undefined} title={refs.map((r) => r.name).join(", ")}>
      {refs.length > 1 && <span class="scm-graph-badge-count">{refs.length}</span>}
      <Codicon name={first.icon} />
      {named && <span class="scm-graph-badge-name">{first.name}</span>}
    </span>
  );
}

/** As VS Code shows them: the first coloured ref with its name, the others by colour and kind. */
function Badges({ refs, all }: { refs: readonly HistoryRef[]; all: boolean }) {
  const rest = [...refs];
  const shown = [];
  if (rest[0]?.color) shown.push(<Badge key="first" refs={[rest.shift()!]} named />);
  const groups = new Map<string, HistoryRef[]>();
  for (const ref of rest) {
    if (!ref.color && !all) continue;
    const key = `${ref.color ?? ""}|${ref.icon}`;
    groups.set(key, [...(groups.get(key) ?? []), ref]);
  }
  for (const [key, group] of groups) shown.push(<Badge key={key} refs={group} named={false} />);
  return shown.length ? <span class="scm-graph-badges">{shown}</span> : null;
}

function tooltip(item: HistoryItem): string {
  const when = item.timestamp ? `${ago(item.timestamp)} (${new Date(item.timestamp).toLocaleString()})` : "";
  const who = [item.author && (item.email ? `${item.author} <${item.email}>` : item.author), when].filter(Boolean).join(", ");
  const refs = item.references.map((r) => r.name).join(", ");
  return [who, item.message.trim() || item.subject, refs, item.id.slice(0, 8)].filter(Boolean).join("\n\n");
}

/** What the commands of a commit are given. */
export interface CommitArgument {
  root: string;
  hash: string;
  message: string;
}

export const isCommitArgument = (value: unknown): value is CommitArgument => !!value && typeof value === "object" && "root" in value && "hash" in value && typeof (value as CommitArgument).hash === "string";

let focusedCommit: CommitArgument | undefined;
/** The commit of the row with the focus, for commands given none. */
export const graphFocusedCommit = (): CommitArgument | undefined => (focusedCommit && document.activeElement?.closest(".scm-graph") ? focusedCommit : undefined);

function commitMenu(commit: CommitArgument): ContextMenuItem[] {
  return [
    { label: t("Checkout (Detached)"), command: "git.graph.checkoutDetached", args: [commit] },
    { label: t("Create Branch..."), command: "git.branch", args: [commit] },
    "-",
    { label: t("Copy Commit ID"), command: "git.copyCommitId", args: [commit] },
    { label: t("Copy Commit Message"), command: "git.copyCommitMessage", args: [commit] },
  ];
}

function toggle(id: string): void {
  const next = new Set(expanded.peek());
  if (!next.delete(id)) next.add(id);
  expanded.value = next;
}

function CommitRow({ repository, view, open }: { repository: Repository; view: HistoryItemView; open: boolean }) {
  const { item, kind } = view;
  const isCommit = kind === "HEAD" || kind === "node";
  void configuration.version.value;
  const all = settingValue<string>("scm.graph.badges", "filter") === "all";
  const commit: CommitArgument = { root: repository.root, hash: item.id, message: item.message };
  return (
    <div
      class={`scm-row scm-graph-item${kind === "HEAD" ? " current" : ""}${open ? " open" : ""}`}
      role="treeitem"
      aria-level={1}
      aria-expanded={isCommit ? open : undefined}
      aria-label={[item.subject, item.author, item.references.map((r) => r.name).join(", ")].filter(Boolean).join(", ")}
      tabIndex={0}
      title={isCommit ? tooltip(item) : undefined}
      onFocus={() => (focusedCommit = isCommit ? commit : undefined)}
      onClick={() => isCommit && toggle(item.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || !isCommit) return;
        if (e.key === "Enter" || e.key === " " || e.key === (open ? "ArrowLeft" : "ArrowRight")) {
          e.preventDefault();
          toggle(item.id);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (isCommit) void showContextMenu(commitMenu(commit));
      }}
    >
      <Lanes shapes={graphShapes(view)} kind={kind} />
      <span class="scm-graph-subject">{item.subject}</span>
      {item.author && <span class="scm-graph-author">{item.author}</span>}
      <Badges refs={item.references} all={all} />
    </div>
  );
}

const STATUS_COLORS: Record<string, GitColor> = { A: "added", C: "added", D: "deleted", R: "renamed", M: "modified", T: "modified" };

async function openCommitChange(repository: Repository, item: HistoryItem, change: GitCommitChange): Promise<void> {
  const name = basename(change.path);
  const short = item.id.slice(0, 8);
  const parent = item.parentIds[0];
  const before = change.status === "A" || !parent ? gitUri(repository.abs(change.path), NOTHING) : gitUri(repository.abs(change.origPath ?? change.path), parent);
  const after = change.status === "D" ? gitUri(repository.abs(change.path), NOTHING) : gitUri(repository.abs(change.path), item.id);
  const title = change.status === "A" || !parent ? `${name} (${short})` : change.status === "D" ? `${name} (${parent.slice(0, 8)})` : `${basename(change.origPath ?? change.path)} (${parent.slice(0, 8)}) ↔ ${name} (${short})`;
  await openDiff(before, after, title, { preview: true, preserveFocus: true });
}

function CommitChanges({ repository, view }: { repository: Repository; view: HistoryItemView }) {
  const [changes, setChanges] = useState<GitCommitChange[] | undefined>(undefined);
  useEffect(() => {
    let stale = false;
    repository.commitChanges(view.item.id).then(
      (list) => !stale && setChanges(list),
      () => !stale && setChanges([]),
    );
    return () => {
      stale = true;
    };
  }, [repository, view.item.id]);
  const own = circleIndex(view);
  if (!changes) return null;
  return (
    <>
      {changes.map((change) => {
        const name = basename(change.path);
        const folder = change.path.includes("/") ? dirname(change.path) : "";
        const color = gitColorVar(STATUS_COLORS[change.status] ?? "modified");
        // Relative to the repository, with "/" as Git writes it.
        const where = change.origPath ? `${change.origPath} → ${change.path}` : change.path;
        return (
          <div
            key={change.path}
            class="scm-row scm-graph-change"
            role="treeitem"
            aria-level={2}
            tabIndex={0}
            title={where}
            onFocus={() => (focusedCommit = undefined)}
            onClick={() => void openCommitChange(repository, view.item, change)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && e.target === e.currentTarget) {
                e.preventDefault();
                void openCommitChange(repository, view.item, change);
              }
            }}
          >
            <LanesThrough lanes={view.output} own={own} />
            <FileIcon path={repository.abs(change.path)} class="scm-file-icon" />
            <span class={`scm-name${change.status === "D" ? " deleted" : ""}`} style={{ color }}>
              {name}
            </span>
            {folder && <span class="scm-folder">{folder}</span>}
            <span class="scm-letter" style={{ color }}>
              {change.status}
            </span>
          </div>
        );
      })}
    </>
  );
}

function Graph({ repository }: { repository: Repository }) {
  const { data, loading, loadMore } = useGraph(repository);
  const list = useRef<HTMLDivElement>(null);
  const open = expanded.value;
  void configuration.version.value;
  const pageOnScroll = settingValue("scm.graph.pageOnScroll", true);
  // The progress bar sits beside the tree, not in it: a tree holds only its rows.
  return (
    <div class="scm-graph-pane">
      {loading && <div class="scm-progress" role="progressbar" aria-label={t("Loading")} />}
      <div
        class="scm-graph"
        ref={list}
        role="tree"
        aria-label={t("Graph")}
        aria-busy={loading}
        data-vim-keys
        onKeyDown={(e) => moveBetweenRows(e, ".scm-row")}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (pageOnScroll && el.scrollTop + el.clientHeight >= el.scrollHeight - LANE_HEIGHT * 2) loadMore();
        }}
      >
        {data?.views.map((view) => (
          <div key={view.item.id} role="none">
            <CommitRow repository={repository} view={view} open={open.has(view.item.id)} />
            {open.has(view.item.id) && <CommitChanges repository={repository} view={view} />}
          </div>
        ))}
        {data?.more && (
          <div class="scm-row scm-graph-more" role="treeitem" aria-level={1} tabIndex={0} onClick={loadMore} onKeyDown={(e) => e.key === "Enter" && loadMore()}>
            <Codicon name="fold-down" /> {t("Load More...")}
          </div>
        )}
        {data && !data.views.length && !loading && <div class="scm-graph-empty">{t("There are no commits yet.")}</div>}
      </div>
    </div>
  );
}

export function GraphView() {
  const repository = graphRepository.value;
  if (!repository) return null;
  return <Graph key={repository.root} repository={repository} />;
}

/** The title of the Graph view: which repository and branches, and what can be done to them. */
export function GraphActions() {
  const repository = graphRepository.value;
  if (!repository) return null;
  const head = repository.head.value;
  const many = scm.repositories.value.length > 1 && selectionMode.value === "multiple";
  const root = repository.root;
  return (
    <>
      {many && (
        <button class="action-button scm-graph-picker" title={tildify(root)} aria-label={t("Repository Picker")} onClick={() => void executeCommand("workbench.scm.action.graph.pickRepository")}>
          <Codicon name="repo" />
          <span>{pickedRoot.value === "auto" ? t("Auto") : repository.name}</span>
        </button>
      )}
      <button class="action-button scm-graph-picker" title={filterTooltip(repository)} aria-label={t("History Item Reference Picker")} onClick={() => void executeCommand("workbench.scm.action.graph.pickHistoryItemRefs")}>
        <Codicon name="git-branch" />
        <span>{filterLabel(repository)}</span>
      </button>
      {action("target", t("Go to Current History Item"), () => executeCommand("workbench.scm.action.graph.revealCurrentHistoryItem"))}
      {action("repo-fetch", t("Fetch From All Remotes"), () => executeCommand("git.fetchAll", root))}
      {action("repo-pull", t("Pull"), () => executeCommand("git.pull", root))}
      {head.upstream || !head.branch ? action("repo-push", t("Push"), () => executeCommand("git.push", root)) : action("cloud-upload", t("Publish Branch"), () => executeCommand("git.publish", root))}
      {action("refresh", t("Refresh"), () => executeCommand("workbench.scm.action.graph.refresh"))}
      {action("ellipsis", t("More Actions..."), () =>
        showContextMenu([
          { label: t("Fetch"), command: "git.fetch", args: [root] },
          { label: t("Pull (Rebase)"), command: "git.pullRebase", args: [root] },
          { label: t("Sync"), command: "git.sync", args: [root] },
          "-",
          { label: t("Show Git Output"), command: "git.showOutput" },
        ]),
      )}
    </>
  );
}
