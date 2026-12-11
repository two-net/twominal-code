// The Source Control view: the commit message box and button, then the
// Merge, Staged and Changes groups, each change with its inline actions.

import { signal } from "@preact/signals";
import { useLayoutEffect, useRef } from "preact/hooks";
import { basename, dirname } from "../../base/paths";
import { executeCommand } from "../commands";
import { createContextKey } from "../context";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { keybindingLabel } from "../keybindings/defaults";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { fileIcon } from "../ui/fileIcons";
import { Codicon } from "../ui/labels";
import { statusColor, statusLetter, statusText, type GitResource, type GroupId } from "./gitModel";
import type { Repository } from "./repository";
import { gitColorVar, openChange, openFile, scm } from "./scmService";

const GROUP_TITLES: Record<GroupId, string> = {
  merge: "Merge Changes",
  index: "Staged Changes",
  workingTree: "Changes",
  untracked: "Untracked Changes",
};
const GROUP_ORDER: GroupId[] = ["merge", "index", "workingTree", "untracked"];

const collapsed = signal<Partial<Record<GroupId, boolean>>>({});

let inputKey: ReturnType<typeof createContextKey<boolean>> | undefined;

export function ScmView() {
  const state = scm.state.value;
  const repository = scm.repository.value;
  if (state === "loading") return <div class="scm-view" />;
  if (state !== "ready" || !repository) return <EmptyState />;
  return (
    <div class="scm-view">
      {repository.operations.value > 0 && <div class="scm-progress" role="progressbar" aria-label="Running git" />}
      <CommitBox repository={repository} />
      <Groups repository={repository} />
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
      {state === "disabled" && <p>Git is disabled ("git.enabled": false).</p>}
    </div>
  );
}

function CommitBox({ repository }: { repository: Repository }) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const head = repository.head.value;
  const branch = head.branch ?? head.commit?.slice(0, 8) ?? "";
  const key = keybindingLabel("scm.acceptInput") ?? "⌘Enter";
  const value = scm.input.value;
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
        onInput={(e) => (scm.input.value = (e.target as HTMLTextAreaElement).value)}
        onFocus={() => {
          inputKey ??= createContextKey("scmRepository", false);
          inputKey.set(true);
        }}
        onBlur={() => inputKey?.set(false)}
      />
      <div class="scm-commit-row">
        <button class="button scm-commit" disabled={!hasChanges} title="Commit" onClick={() => void executeCommand("git.commit")}>
          <Codicon name="check" /> Commit
        </button>
        <button
          class="button scm-commit-more"
          disabled={!hasChanges && !head.commit}
          title="More Actions..."
          aria-label="More commit actions"
          onClick={() =>
            void showContextMenu([
              { label: "Commit", command: "git.commit" },
              { label: "Commit Staged", command: "git.commitStaged" },
              { label: "Commit All", command: "git.commitAll" },
              "-",
              { label: "Commit (Amend)", command: "git.commitAmend", enabled: !!head.commit },
              { label: "Undo Last Commit", command: "git.undoCommit", enabled: !!head.commit },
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
    <div class="scm-groups" role="tree" aria-label="Changes" onKeyDown={onListKey}>
      {shown.map((id) => {
        const resources = groups[id];
        const isCollapsed = !!collapsed.value[id];
        return (
          <div key={id} class="scm-group" role="group">
            <div
              class="scm-row scm-group-header"
              role="treeitem"
              aria-expanded={!isCollapsed}
              tabIndex={0}
              onClick={() => (collapsed.value = { ...collapsed.value, [id]: !isCollapsed })}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  collapsed.value = { ...collapsed.value, [id]: !isCollapsed };
                }
              }}
            >
              <Codicon name={isCollapsed ? "chevron-right" : "chevron-down"} class="scm-twistie" />
              <span class="scm-group-title">{GROUP_TITLES[id]}</span>
              <span class="scm-row-actions">
                <GroupActions id={id} />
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

function GroupActions({ id }: { id: GroupId }) {
  switch (id) {
    case "merge":
      return action("add", "Stage All Merge Changes", () => executeCommand("git.stageAllMerge"));
    case "index":
      return action("remove", "Unstage All Changes", () => executeCommand("git.unstageAll"));
    case "workingTree":
      return (
        <>
          {action("discard", "Discard All Changes", () => executeCommand("git.cleanAll"))}
          {action("add", "Stage All Changes", () => executeCommand("git.stageAll"))}
        </>
      );
    case "untracked":
      return (
        <>
          {action("discard", "Discard All Untracked Changes", () => executeCommand("git.cleanAllUntracked"))}
          {action("add", "Stage All Untracked Changes", () => executeCommand("git.stageAllUntracked"))}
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
    if (settingValue("git.openDiffOnClick", true)) void openChange(repository, resource, { preview, preserveFocus: preview });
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
      <Codicon name={fileIcon(name)} class="scm-file-icon" />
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

function resourceMenu(repository: Repository, resource: GitResource): ContextMenuItem[] {
  const staged = resource.group === "index";
  const deleted = resource.type === "DELETED" || resource.type === "INDEX_DELETED";
  return [
    { label: "Open Changes", run: () => openChange(repository, resource, { preview: false }) },
    { label: "Open File", run: () => openFile(repository, resource, { preview: false }), enabled: !deleted },
    "-",
    staged ? { label: "Unstage Changes", command: "git.unstage", args: [resource] } : { label: "Stage Changes", command: "git.stage", args: [resource] },
    ...(staged ? [] : [{ label: "Discard Changes", command: "git.clean", args: [resource] }]),
    "-",
    { label: "Reveal in Explorer View", command: "workbench.files.action.showActiveFileInExplorer", args: [repository.abs(resource.rel)], enabled: !deleted },
  ];
}

/** Up and Down move between rows. */
function onListKey(e: KeyboardEvent): void {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const rows = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>(".scm-row")];
  const index = rows.indexOf(document.activeElement as HTMLElement);
  const next = rows[e.key === "ArrowDown" ? index + 1 : Math.max(0, index - 1)];
  if (next) {
    e.preventDefault();
    next.focus();
  }
}

/** The view's title actions: commit, refresh, and the rest in a menu. */
export function ScmActions() {
  if (scm.state.value !== "ready") return null;
  return (
    <>
      <button class="action-button" title="Commit" aria-label="Commit" onClick={() => void executeCommand("git.commit")}>
        <Codicon name="check" />
      </button>
      <button class="action-button" title="Refresh" aria-label="Refresh" onClick={() => void executeCommand("git.refresh")}>
        <Codicon name="refresh" />
      </button>
      <button
        class="action-button"
        title="More Actions..."
        aria-label="More Actions"
        onClick={() =>
          void showContextMenu([
            { label: "Checkout to...", command: "git.checkout" },
            { label: "Create Branch...", command: "git.branch" },
            { label: "Create Branch From...", command: "git.branchFrom" },
            "-",
            { label: "Commit", command: "git.commit" },
            { label: "Commit Staged", command: "git.commitStaged" },
            { label: "Commit All", command: "git.commitAll" },
            { label: "Commit (Amend)", command: "git.commitAmend" },
            { label: "Undo Last Commit", command: "git.undoCommit" },
            "-",
            { label: "Stage All Changes", command: "git.stageAll" },
            { label: "Unstage All Changes", command: "git.unstageAll" },
            { label: "Discard All Changes", command: "git.cleanAll" },
            "-",
            { label: "Show Git Output", command: "git.showOutput" },
          ])
        }
      >
        <Codicon name="ellipsis" />
      </button>
    </>
  );
}
