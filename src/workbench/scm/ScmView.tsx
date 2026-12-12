// The Source Control view: the commit message box and button, then the
// Merge, Staged and Changes groups, each change with its inline actions.
// With several repositories (a multi-root workspace), each has a section.

import { signal } from "@preact/signals";
import { useLayoutEffect, useRef } from "preact/hooks";
import { basename, dirname, join } from "../../base/paths";
import { executeCommand } from "../commands";
import { createContextKey } from "../context";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { keybindingLabel } from "../keybindings/defaults";
import { monaco } from "../../editor-core/monaco";
import { contextMenu, type MenuContext } from "../menus";
import { resourceContext } from "../resourceContext";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { MenuActions } from "../ui/MenuActions";
import { Panes, Welcomes } from "../views/Panes";
import { FileIcon } from "../ui/FileIcon";
import { Codicon } from "../ui/labels";
import { moveBetweenRows } from "../ui/rowKeys";
import { branchLabel, statusColor, statusLetter, statusText, type GitResource, type GroupId } from "./gitModel";
import type { Repository } from "./repository";
import { gitColorVar, openChange, openFile, scm } from "./scmService";

const GROUP_TITLES: Record<GroupId, string> = {
  merge: "Merge Changes",
  index: "Staged Changes",
  workingTree: "Changes",
  untracked: "Untracked Changes",
};
const GROUP_ORDER: GroupId[] = ["merge", "index", "workingTree", "untracked"];

/** Collapsed groups and repository sections, by "root" or "root:group". */
const collapsed = signal<Record<string, boolean>>({});
const toggle = (key: string) => (collapsed.value = { ...collapsed.value, [key]: !collapsed.peek()[key] });

let inputKey: ReturnType<typeof createContextKey<boolean>> | undefined;

export function ScmView() {
  return <Panes container="workbench.view.scm" own={[{ id: "workbench.scm", title: "Changes", expanded: changesExpanded, body: () => <ChangesView /> }]} />;
}

const changesExpanded = signal(true);

function ChangesView() {
  const state = scm.state.value;
  const repositories = scm.repositories.value;
  if (state === "loading") return <div class="scm-view" />;
  if (state !== "ready" || repositories.length === 0) return <EmptyState />;
  const busy = repositories.some((r) => r.operations.value > 0);
  if (repositories.length === 1) {
    const repository = repositories[0]!;
    return (
      <div class="scm-view">
        {busy && <div class="scm-progress" role="progressbar" aria-label="Running git" />}
        <CommitBox repository={repository} />
        <Groups repository={repository} />
      </div>
    );
  }
  return (
    <div class="scm-view">
      {busy && <div class="scm-progress" role="progressbar" aria-label="Running git" />}
      {repositories.map((repository) => (
        <RepositorySection key={repository.root} repository={repository} />
      ))}
    </div>
  );
}

function RepositorySection({ repository }: { repository: Repository }) {
  const isCollapsed = !!collapsed.value[repository.root];
  const head = repository.head.value;
  const label = branchLabel(head, repository.groups.value);
  const active = scm.repository.value === repository;
  return (
    <div class="scm-repository">
      <div
        class={`scm-row scm-repository-header${active ? " active" : ""}`}
        role="treeitem"
        aria-expanded={!isCollapsed}
        tabIndex={0}
        title={repository.root}
        onClick={() => toggle(repository.root)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggle(repository.root);
          }
        }}
      >
        <Codicon name={isCollapsed ? "chevron-right" : "chevron-down"} class="scm-twistie" />
        <Codicon name="repo" class="scm-file-icon" />
        <span class="scm-group-title">{repository.name}</span>
        {label && (
          <span class="scm-folder">
            <Codicon name={head.branch ? "git-branch" : "git-commit"} /> {label}
          </span>
        )}
        <span class="scm-row-actions">
          {action("check", "Commit", () => executeCommand("git.commit", repository.root))}
          {action("refresh", "Refresh", () => executeCommand("git.refresh", repository.root))}
          <MenuActions menu="scm/title" context={repositoryContext(repository)} args={[sourceControl(repository)]} hideMore />
          {action("ellipsis", "More Actions...", () => showContextMenu(repositoryMenu(repository)))}
        </span>
        {repository.count.value > 0 && <span class="scm-count">{repository.count.value}</span>}
      </div>
      {!isCollapsed && (
        <div class="scm-repository-body">
          <CommitBox repository={repository} />
          <Groups repository={repository} />
        </div>
      )}
    </div>
  );
}

function EmptyState() {
  const state = scm.state.value;
  return (
    <div class="scm-view scm-empty">
      {state === "noGit" && (
        <>
          <p>Git was not found. Install it or configure it using the 'git.path' setting.</p>
          <button class="button" onClick={() => void executeCommand("workbench.action.openSettings", "git.path")}>
            Open Settings
          </button>
        </>
      )}
      {state === "noFolder" && (
        <>
          <p>In order to use Git features, you can open a folder containing a Git repository.</p>
          <button class="button" onClick={() => void executeCommand("workbench.action.files.openFolder")}>
            Open Folder
          </button>
        </>
      )}
      {state === "noRepo" && (
        <>
          <p>The folder currently open doesn't have a Git repository. You can initialize a repository which will enable source control features powered by Git.</p>
          <button class="button" onClick={() => void executeCommand("git.init")}>
            Initialize Repository
          </button>
        </>
      )}
      {state === "untrusted" && (
        <>
          <p>Source control is off in Restricted Mode, because a repository can have Git run programs.</p>
          <button class="button" onClick={() => void executeCommand("workbench.trust.manage")}>
            Manage Workspace Trust
          </button>
        </>
      )}
      {state === "disabled" && <p>Git is disabled ("git.enabled": false).</p>}
      <Welcomes view="scm" />
    </div>
  );
}

function CommitBox({ repository }: { repository: Repository }) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const head = repository.head.value;
  const branch = head.branch ?? head.commit?.slice(0, 8) ?? "";
  const key = keybindingLabel("scm.acceptInput") ?? "⌘Enter";
  const value = repository.input.value;
  // Grows with the message, up to ten lines.
  useLayoutEffect(() => {
    const el = textarea.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 10 * 18 + 8)}px`;
  }, [value]);
  const groups = repository.groups.value;
  const hasChanges = groups.merge.length + groups.index.length + groups.workingTree.length + groups.untracked.length > 0;
  return (
    <div class="scm-input">
      <textarea
        ref={textarea}
        class="scm-message"
        rows={1}
        data-autofocus
        aria-label="Source Control Input"
        placeholder={branch ? `Message (${key} to commit on '${branch}')` : `Message (${key} to commit)`}
        value={value}
        onInput={(e) => (repository.input.value = (e.target as HTMLTextAreaElement).value)}
        onFocus={() => {
          inputKey ??= createContextKey("scmRepository", false);
          inputKey.set(true);
          // ⌘Enter commits this repository.
          scm.repository.value = repository;
        }}
        onBlur={() => inputKey?.set(false)}
      />
      <div class="scm-commit-row">
        <button class="button scm-commit" disabled={!hasChanges} title="Commit" onClick={() => void executeCommand("git.commit", repository.root)}>
          <Codicon name="check" /> Commit
        </button>
        <button
          class="button scm-commit-more"
          disabled={!hasChanges && !head.commit}
          title="More Actions..."
          aria-label="More commit actions"
          onClick={() =>
            void showContextMenu([
              { label: "Commit", command: "git.commit", args: [repository.root] },
              { label: "Commit Staged", command: "git.commitStaged", args: [repository.root] },
              { label: "Commit All", command: "git.commitAll", args: [repository.root] },
              "-",
              { label: "Commit (Amend)", command: "git.commitAmend", args: [repository.root], enabled: !!head.commit },
              { label: "Undo Last Commit", command: "git.undoCommit", args: [repository.root], enabled: !!head.commit },
            ])
          }
        >
          <Codicon name="chevron-down" />
        </button>
      </div>
    </div>
  );
}

function Groups({ repository }: { repository: Repository }) {
  const groups = repository.groups.value;
  // Re-render when settings change (git.openDiffOnClick is read on click).
  void configuration.version.value;
  const shown = GROUP_ORDER.filter((id) => groups[id].length > 0 || id === "workingTree");
  return (
    <div class="scm-groups" role="tree" aria-label="Changes" data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ".scm-row")}>
      {shown.map((id) => {
        const resources = groups[id];
        const key = `${repository.root}:${id}`;
        const isCollapsed = !!collapsed.value[key];
        return (
          <div key={id} class="scm-group" role="group">
            <div
              class="scm-row scm-group-header"
              role="treeitem"
              aria-expanded={!isCollapsed}
              tabIndex={0}
              onClick={() => toggle(key)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " " || e.key === (isCollapsed ? "ArrowRight" : "ArrowLeft")) {
                  e.preventDefault();
                  toggle(key);
                }
              }}
            >
              <Codicon name={isCollapsed ? "chevron-right" : "chevron-down"} class="scm-twistie" />
              <span class="scm-group-title">{GROUP_TITLES[id]}</span>
              <span class="scm-row-actions">
                <GroupActions id={id} root={repository.root} />
              </span>
              <span class="scm-count">{resources.length}</span>
            </div>
            {!isCollapsed && resources.map((resource) => <ResourceRow key={`${id}:${resource.rel}`} repository={repository} resource={resource} />)}
          </div>
        );
      })}
    </div>
  );
}

function action(icon: string, title: string, run: () => unknown) {
  return (
    <button
      class="action-button"
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation();
        void run();
      }}
    >
      <Codicon name={icon} />
    </button>
  );
}

function GroupActions({ id, root }: { id: GroupId; root: string }) {
  switch (id) {
    case "merge":
      return action("add", "Stage All Merge Changes", () => executeCommand("git.stageAllMerge", root));
    case "index":
      return action("remove", "Unstage All Changes", () => executeCommand("git.unstageAll", root));
    case "workingTree":
      return (
        <>
          {action("discard", "Discard All Changes", () => executeCommand("git.cleanAll", root))}
          {action("add", "Stage All Changes", () => executeCommand("git.stageAll", root))}
        </>
      );
    case "untracked":
      return (
        <>
          {action("discard", "Discard All Untracked Changes", () => executeCommand("git.cleanAllUntracked", root))}
          {action("add", "Stage All Untracked Changes", () => executeCommand("git.stageAllUntracked", root))}
        </>
      );
  }
}

function ResourceRow({ repository, resource }: { repository: Repository; resource: GitResource }) {
  const name = basename(resource.rel);
  const folder = resource.rel.includes("/") ? dirname(resource.rel) : "";
  const deleted = resource.type === "DELETED" || resource.type === "INDEX_DELETED";
  const color = gitColorVar(statusColor(resource.type));
  const staged = resource.group === "index";
  const open = (preview: boolean) => {
    if (settingValue("git.openDiffOnClick", true, { resource: repository.root })) void openChange(repository, resource, { preview, preserveFocus: preview });
    else void openFile(repository, resource, { preview });
  };
  return (
    <div
      class="scm-row scm-resource"
      role="treeitem"
      tabIndex={0}
      title={`${resource.rel} • ${statusText(resource.type)}`}
      onClick={() => open(true)}
      onDblClick={() => open(false)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          open(false);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        void showContextMenu(resourceMenu(repository, resource));
      }}
    >
      <FileIcon path={join(repository.root, resource.rel)} class="scm-file-icon" />
      <span class={`scm-name${deleted ? " deleted" : ""}`} style={{ color }}>
        {name}
      </span>
      {folder && <span class="scm-folder">{folder}</span>}
      <span class="scm-row-actions">
        {!deleted && action("go-to-file", "Open File", () => openFile(repository, resource, { preview: false }))}
        {!staged && action("discard", resource.type === "UNTRACKED" ? "Delete File" : "Discard Changes", () => executeCommand("git.clean", resource))}
        {staged ? action("remove", "Unstage Changes", () => executeCommand("git.unstage", resource)) : action("add", "Stage Changes", () => executeCommand("git.stage", resource))}
      </span>
      <span class="scm-letter" style={{ color }}>
        {statusLetter(resource.type)}
      </span>
    </div>
  );
}

/** What extensions are told about a repository, as VS Code's `SourceControl`. */
const sourceControl = (repository: Repository) => ({ id: "git", label: "Git", rootUri: monaco.Uri.file(repository.root) });
const repositoryContext = (repository: Repository | undefined): MenuContext => ({ scmProvider: "git", scmProviderRootUri: repository ? monaco.Uri.file(repository.root).toString() : "", scmProviderHasRootUri: !!repository });

function resourceMenu(repository: Repository, resource: GitResource): ContextMenuItem[] {
  const staged = resource.group === "index";
  const deleted = resource.type === "DELETED" || resource.type === "INDEX_DELETED";
  const own: ContextMenuItem[] = [
    { label: "Open Changes", run: () => openChange(repository, resource, { preview: false }) },
    { label: "Open File", run: () => openFile(repository, resource, { preview: false }), enabled: !deleted },
    { group: "1_modification" },
    staged ? { label: "Unstage Changes", command: "git.unstage", args: [resource] } : { label: "Stage Changes", command: "git.stage", args: [resource] },
    ...(staged ? [] : [{ label: "Discard Changes", command: "git.clean", args: [resource] }]),
    { group: "2_view" },
    { label: "Reveal in Explorer View", command: "workbench.files.action.showActiveFileInExplorer", args: [repository.abs(resource.rel)], enabled: !deleted },
  ];
  const resourceUri = monaco.Uri.file(repository.abs(resource.rel));
  return contextMenu("scm/resourceState/context", own, {
    context: { ...repositoryContext(repository), ...resourceContext(resourceUri), scmResourceGroup: resource.group, scmResourceState: "" },
    args: [{ resourceUri }],
    without: "inline",
  });
}

/** A repository's actions; the commands ask which repository when none is given. */
function repositoryMenu(repository?: Repository): ContextMenuItem[] {
  const args = repository ? [repository.root] : undefined;
  const own: ContextMenuItem[] = [
    { group: "1_branch" },
    { label: "Checkout to...", command: "git.checkout", args },
    { label: "Create Branch...", command: "git.branch", args },
    { label: "Create Branch From...", command: "git.branchFrom", args },
    { group: "2_commit" },
    { label: "Commit", command: "git.commit", args },
    { label: "Commit Staged", command: "git.commitStaged", args },
    { label: "Commit All", command: "git.commitAll", args },
    { label: "Commit (Amend)", command: "git.commitAmend", args },
    { label: "Undo Last Commit", command: "git.undoCommit", args },
    { group: "3_changes" },
    { label: "Stage All Changes", command: "git.stageAll", args },
    { label: "Unstage All Changes", command: "git.unstageAll", args },
    { label: "Discard All Changes", command: "git.cleanAll", args },
    { group: "9_output" },
    { label: "Show Git Output", command: "git.showOutput" },
  ];
  return contextMenu("scm/title", own, { context: repositoryContext(repository), args: repository ? [sourceControl(repository)] : [], without: "navigation" });
}

/** The view's title actions: commit, refresh, and the rest in a menu. */
export function ScmActions() {
  if (scm.state.value !== "ready") return null;
  const repositories = scm.repositories.value;
  const only = repositories.length === 1 ? repositories[0] : undefined;
  return (
    <>
      <button class="action-button" title="Commit" aria-label="Commit" onClick={() => void executeCommand("git.commit", ...(only ? [only.root] : []))}>
        <Codicon name="check" />
      </button>
      <button class="action-button" title="Refresh" aria-label="Refresh" onClick={() => void executeCommand("git.refresh")}>
        <Codicon name="refresh" />
      </button>
      <MenuActions menu="scm/title" context={repositoryContext(only)} args={only ? [sourceControl(only)] : []} hideMore />
      <button class="action-button" title="More Actions..." aria-label="More Actions" aria-haspopup="menu" onClick={() => void showContextMenu(repositoryMenu(only))}>
        <Codicon name="ellipsis" />
      </button>
    </>
  );
}
