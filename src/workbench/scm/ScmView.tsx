// The Source Control view: the commit message box and button, then the
// Merge, Staged and Changes groups, each change with its inline actions.
// With several repositories (a multi-root workspace), or source control of
// extensions, each has a section.

import { signal } from "@preact/signals";
import { isMac } from "../../base/os";
import { t } from "../../base/l10n";
import { basename, dirname, join } from "../../base/paths";
import { executeCommand } from "../commands";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { keybindingLabel } from "../keybindings/defaults";
import { monaco } from "../../editor-core/monaco";
import { Reference } from "../../extension-host/client/sharedTypes";
import { GIT } from "../../extension-host/protocol/scm";
import { contextMenu, type MenuContext } from "../menus";
import { resourceContext } from "../resourceContext";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { MenuActions } from "../ui/MenuActions";
import { Panes, Welcomes } from "../views/Panes";
import { FileIcon } from "../ui/FileIcon";
import { Codicon } from "../ui/labels";
import { moveBetweenRows } from "../ui/rowKeys";
import { branchLabel, statusColor, statusLetter, statusText, type GitResource, type GroupId } from "./gitModel";
import { changeRows } from "./changeRows";
import type { Repository } from "./repository";
import { action, GroupHeader, isCollapsed, MessageBox, SectionHeader } from "./parts";
import { gitColorVar, openChange, openFile, scm } from "./scmService";
import { activeSource, sources } from "./sources";
import { SourceActions, SourceSection } from "./SourceView";

const GROUP_TITLES: Record<GroupId, string> = {
  merge: t("Merge Changes"),
  index: t("Staged Changes"),
  workingTree: t("Changes"),
  untracked: t("Untracked Changes"),
};
const GROUP_ORDER: GroupId[] = ["merge", "index", "workingTree", "untracked"];

export function ScmView() {
  return <Panes container="workbench.view.scm" own={[{ id: "workbench.scm", title: t("Changes"), expanded: changesExpanded, body: () => <ChangesView /> }]} />;
}

const changesExpanded = signal(true);

function ChangesView() {
  const state = scm.state.value;
  const repositories = scm.repositories.value;
  const others = sources.value;
  const git = state === "ready" && repositories.length > 0;
  if (!git && !others.length) return state === "loading" ? <div class="scm-view" /> : <EmptyState />;
  const busy = git && repositories.some((r) => r.operations.value > 0);
  const alone = (git ? repositories.length : 0) + others.length === 1;
  return (
    <div class="scm-view">
      {busy && <div class="scm-progress" role="progressbar" aria-label={t("Running git")} />}
      {git &&
        repositories.map((repository) =>
          alone ? (
            <>
              <CommitBox repository={repository} />
              <Groups repository={repository} />
            </>
          ) : (
            <RepositorySection key={repository.root} repository={repository} />
          ),
        )}
      {others.map((source) => (
        <SourceSection key={source.key} source={source} alone={alone} />
      ))}
    </div>
  );
}

function RepositorySection({ repository }: { repository: Repository }) {
  const { root, name } = repository;
  const head = repository.head.value;
  const label = branchLabel(head, repository.groups.value);
  const context = repositoryContext(repository);
  const args = [sourceControl(repository)];
  return (
    <div class="scm-repository">
      <SectionHeader
        id={root}
        title={root}
        name={name}
        detail={
          label && (
            <>
              <Codicon name={head.branch ? "git-branch" : "git-commit"} /> {label}
            </>
          )
        }
        active={!activeSource.value && scm.repository.value === repository}
        count={repository.count.value}
        actions={
          <>
            {action("check", t("Commit"), () => executeCommand("git.commit", root))}
            {action("refresh", t("Refresh"), () => executeCommand("git.refresh", root))}
            <MenuActions menu="scm/title" context={context} args={args} hideMore />
            {action("ellipsis", t("More Actions..."), () => showContextMenu(repositoryMenu(repository)))}
          </>
        }
        onMenu={() => showContextMenu([...contextMenu("scm/sourceControl", [], { context, args, without: "inline" }), ...contextMenu("scm/repository", [], { context, args, without: "inline" })])}
      />
      {!isCollapsed(root) && (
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
          <p>{t("Git was not found. Install it or configure it using the 'git.path' setting.")}</p>
          <button class="button" onClick={() => void executeCommand("workbench.action.openSettings", "git.path")}>
            {t("Open Settings")}
          </button>
        </>
      )}
      {state === "noFolder" && (
        <>
          <p>{t("In order to use Git features, you can open a folder containing a Git repository.")}</p>
          <button class="button" onClick={() => void executeCommand("workbench.action.files.openFolder")}>
            {t("Open Folder")}
          </button>
        </>
      )}
      {state === "noRepo" && (
        <>
          <p>{t("The folder currently open doesn't have a Git repository. You can initialize a repository which will enable source control features powered by Git.")}</p>
          <button class="button" onClick={() => void executeCommand("git.init")}>
            {t("Initialize Repository")}
          </button>
        </>
      )}
      {state === "untrusted" && (
        <>
          <p>{t("Source control is off in Restricted Mode, because a repository can have Git run programs.")}</p>
          <button class="button" onClick={() => void executeCommand("workbench.trust.manage")}>
            {t("Manage Workspace Trust")}
          </button>
        </>
      )}
      {state === "disabled" && <p>{t('Git is disabled ("git.enabled": false).')}</p>}
      <Welcomes view="scm" />
    </div>
  );
}

function CommitBox({ repository }: { repository: Repository }) {
  const head = repository.head.value;
  const branch = head.branch ?? head.commit?.slice(0, 8) ?? "";
  const key = keybindingLabel("scm.acceptInput") ?? (isMac() ? "⌘Enter" : "Ctrl+Enter");
  const value = repository.input.value;
  const groups = repository.groups.value;
  const hasChanges = groups.merge.length + groups.index.length + groups.workingTree.length + groups.untracked.length > 0;
  return (
    <div class="scm-input">
      <MessageBox
        value={value}
        placeholder={branch ? t("Message ({0} to commit on '{1}')", key, branch) : t("Message ({0} to commit)", key)}
        onInput={(text) => (repository.input.value = text)}
        onFocus={() => {
          // ⌘Enter commits this repository.
          scm.repository.value = repository;
          activeSource.value = undefined;
        }}
      />
      <div class="scm-commit-row">
        <button class="button scm-commit" disabled={!hasChanges} title={t("Commit")} onClick={() => void executeCommand("git.commit", repository.root)}>
          <Codicon name="check" /> {t("Commit")}
        </button>
        <button
          class="button scm-commit-more"
          disabled={!hasChanges && !head.commit}
          title={t("More Actions...")}
          aria-label={t("More commit actions")}
          onClick={() =>
            void showContextMenu([
              { label: t("Commit"), command: "git.commit", args: [repository.root] },
              { label: t("Commit Staged"), command: "git.commitStaged", args: [repository.root] },
              { label: t("Commit All"), command: "git.commitAll", args: [repository.root] },
              "-",
              { label: t("Commit (Amend)"), command: "git.commitAmend", args: [repository.root], enabled: !!head.commit },
              { label: t("Undo Last Commit"), command: "git.undoCommit", args: [repository.root], enabled: !!head.commit },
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
    <div class="scm-groups" role="tree" aria-label={t("Changes")} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ".scm-row")}>
      {shown.map((id) => {
        const resources = groups[id];
        const key = `${repository.root}:${id}`;
        const context = groupContext(repository, id);
        const menu = "scm/resourceGroup/context";
        const args = [new Reference(GIT.group, [repository.root, id, GROUP_TITLES[id]])];
        return (
          <div key={id} class="scm-group" role="group">
            <GroupHeader
              id={key}
              label={GROUP_TITLES[id]}
              count={resources.length}
              actions={
                <>
                  <MenuActions menu={menu} shown="inline" context={context} args={args} />
                  <GroupActions id={id} root={repository.root} />
                </>
              }
              onMenu={() => showContextMenu(contextMenu(menu, [], { context, args, without: "inline" }))}
            />
            {!isCollapsed(key) && resources.map((resource) => <ResourceRow key={`${id}:${resource.rel}`} repository={repository} resource={resource} />)}
          </div>
        );
      })}
    </div>
  );
}

function GroupActions({ id, root }: { id: GroupId; root: string }) {
  switch (id) {
    case "merge":
      return action("add", t("Stage All Merge Changes"), () => executeCommand("git.stageAllMerge", root));
    case "index":
      return action("remove", t("Unstage All Changes"), () => executeCommand("git.unstageAll", root));
    case "workingTree":
      return (
        <>
          {action("discard", t("Discard All Changes"), () => executeCommand("git.cleanAll", root))}
          {action("add", t("Stage All Changes"), () => executeCommand("git.stageAll", root))}
        </>
      );
    case "untracked":
      return (
        <>
          {action("discard", t("Discard All Untracked Changes"), () => executeCommand("git.cleanAllUntracked", root))}
          {action("add", t("Stage All Untracked Changes"), () => executeCommand("git.stageAllUntracked", root))}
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
      ref={changeRows.row(resource)}
      class="scm-row scm-resource"
      role="treeitem"
      aria-level={2}
      aria-label={[name, folder, statusText(resource.type)].filter(Boolean).join(", ")}
      tabIndex={0}
      title={`${resource.rel} • ${statusText(resource.type)}`}
      onClick={() => open(true)}
      onDblClick={() => open(false)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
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
        <MenuActions menu="scm/resourceState/context" shown="inline" context={changeContext(repository, resource)} args={[changeArgument(repository, resource)]} />
        {!deleted && action("go-to-file", t("Open File"), () => openFile(repository, resource, { preview: false }))}
        {!staged && action("discard", resource.type === "UNTRACKED" ? t("Delete File") : t("Discard Changes"), () => executeCommand("git.clean", resource))}
        {staged ? action("remove", t("Unstage Changes"), () => executeCommand("git.unstage", resource)) : action("add", t("Stage Changes"), () => executeCommand("git.stage", resource))}
      </span>
      <span class="scm-letter" style={{ color }}>
        {statusLetter(resource.type)}
      </span>
    </div>
  );
}

/** What extensions are told about a repository, as VS Code's `SourceControl`. */
const sourceControl = (repository: Repository) => new Reference(GIT.source, repository.root);
const repositoryContext = (repository: Repository | undefined): MenuContext => ({ scmProvider: "git", scmProviderRootUri: repository ? monaco.Uri.file(repository.root).toString() : "", scmProviderHasRootUri: !!repository });

const groupContext = (repository: Repository, id: GroupId): MenuContext => ({ ...repositoryContext(repository), scmResourceGroup: id, scmResourceGroupState: "" });
const changeContext = (repository: Repository, { group, rel }: GitResource): MenuContext => ({ ...groupContext(repository, group), ...resourceContext(repository.abs(rel)), scmResourceState: "" });
const changeArgument = (repository: Repository, { group, rel }: GitResource) => new Reference(GIT.change, [repository.root, group, repository.abs(rel)]);

function resourceMenu(repository: Repository, resource: GitResource): ContextMenuItem[] {
  const staged = resource.group === "index";
  const deleted = resource.type === "DELETED" || resource.type === "INDEX_DELETED";
  const own: ContextMenuItem[] = [
    { label: t("Open Changes"), command: "git.openChange", args: [resource] },
    { label: t("Open File"), command: "git.openFile", args: [resource], enabled: !deleted },
    { group: "1_modification" },
    staged ? { label: t("Unstage Changes"), command: "git.unstage", args: [resource] } : { label: t("Stage Changes"), command: "git.stage", args: [resource] },
    ...(staged ? [] : [{ label: t("Discard Changes"), command: "git.clean", args: [resource] }]),
    ...(resource.group === "workingTree" || resource.group === "untracked" ? [{ label: t("Add to .gitignore"), command: "git.ignore", args: [resource] }] : []),
    { group: "2_view" },
    { label: t("Reveal in Explorer View"), command: "workbench.files.action.showActiveFileInExplorer", args: [repository.abs(resource.rel)], enabled: !deleted },
  ];
  return contextMenu("scm/resourceState/context", own, { context: changeContext(repository, resource), args: [changeArgument(repository, resource)], without: "inline" });
}

/** A repository's actions; the commands ask which repository when none is given. */
function repositoryMenu(repository?: Repository): ContextMenuItem[] {
  const args = repository ? [repository.root] : undefined;
  const own: ContextMenuItem[] = [
    { group: "1_branch" },
    { label: t("Checkout to..."), command: "git.checkout", args },
    { label: t("Create Branch..."), command: "git.branch", args },
    { label: t("Create Branch From..."), command: "git.branchFrom", args },
    { group: "2_commit" },
    { label: t("Commit"), command: "git.commit", args },
    { label: t("Commit Staged"), command: "git.commitStaged", args },
    { label: t("Commit All"), command: "git.commitAll", args },
    { label: t("Commit (Amend)"), command: "git.commitAmend", args },
    { label: t("Undo Last Commit"), command: "git.undoCommit", args },
    { group: "3_changes" },
    { label: t("Stage All Changes"), command: "git.stageAll", args },
    { label: t("Unstage All Changes"), command: "git.unstageAll", args },
    { label: t("Discard All Changes"), command: "git.cleanAll", args },
    { group: "9_output" },
    { label: t("Show Git Output"), command: "git.showOutput" },
  ];
  return contextMenu("scm/title", own, { context: repositoryContext(repository), args: repository ? [sourceControl(repository)] : [], without: "navigation" });
}

/** The view's title actions: commit, refresh, and the rest in a menu. */
export function ScmActions() {
  const repositories = scm.state.value === "ready" ? scm.repositories.value : [];
  const others = sources.value;
  // With several, each has its own.
  if (!repositories.length) return others.length === 1 ? <SourceActions source={others[0]!} /> : null;
  const only = repositories.length === 1 && !others.length ? repositories[0] : undefined;
  return (
    <>
      <button class="action-button" title={t("Commit")} aria-label={t("Commit")} onClick={() => void executeCommand("git.commit", ...(only ? [only.root] : []))}>
        <Codicon name="check" />
      </button>
      <button class="action-button" title={t("Refresh")} aria-label={t("Refresh")} onClick={() => void executeCommand("git.refresh")}>
        <Codicon name="refresh" />
      </button>
      <MenuActions menu="scm/title" context={repositoryContext(only)} args={only ? [sourceControl(only)] : []} hideMore />
      <button class="action-button" title={t("More Actions...")} aria-label={t("More Actions")} aria-haspopup="menu" onClick={() => void showContextMenu(repositoryMenu(only))}>
        <Codicon name="ellipsis" />
      </button>
    </>
  );
}
