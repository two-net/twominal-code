// The Repositories view of Source Control, as in VS Code: with more than one
// repository, each has a row with its branch and what Sync would do, and a
// click picks the one the Changes view shows. ⌘ or Ctrl adds another.

import type { ComponentChildren } from "preact";
import { plural, t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { executeCommand } from "../commands";
import { contextMenu } from "../menus";
import { showContextMenu, type ContextMenuItem } from "../ui/contextMenu";
import { Codicon, IconLabel } from "../ui/labels";
import { moveBetweenRows } from "../ui/rowKeys";
import { tildify } from "../ui/paths";
import { branchLabel } from "./gitModel";
import { action } from "./parts";
import { syncTooltip } from "./remote";
import type { Repository } from "./repository";
import { isVisible, providers, selectionMode, selectProvider, type Provider } from "./selection";
import { changeCount, RUN_STATUS, sourceContext, type ScmSource } from "./sources";

export const REPOSITORIES_ID = "workbench.scm.repositories";

function pick(e: MouseEvent | KeyboardEvent, key: string): void {
  // On macOS a Ctrl click opens the menu, so ⌘ is the one that adds there.
  selectProvider(key, { add: e.metaKey || e.ctrlKey });
}

function Row({ provider, children, label, title, menu }: { provider: Provider; children: ComponentChildren; label: string; title: string; menu: () => void }) {
  const selected = isVisible(provider.key);
  return (
    <div
      class={`scm-row scm-repository-row${selected ? " selected" : ""}`}
      role="option"
      aria-selected={selected}
      aria-label={label}
      tabIndex={0}
      title={title}
      onClick={(e) => pick(e, provider.key)}
      onKeyDown={(e) => {
        if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
          e.preventDefault();
          pick(e, provider.key);
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        menu();
      }}
    >
      {children}
    </div>
  );
}

function SyncButton({ repository }: { repository: Repository }) {
  const head = repository.head.value;
  const syncing = repository.syncing.value > 0;
  if (!head.branch) return null;
  if (!head.upstream) {
    if (!repository.remotes.value.length) return null;
    return (
      <button class="action-button scm-repository-sync" title={t("Publish Branch")} aria-label={t("Publish Branch")} onClick={(e) => (e.stopPropagation(), void executeCommand("git.publish", repository.root))}>
        <Codicon name={syncing ? "sync~spin" : "cloud-upload"} />
      </button>
    );
  }
  const counts = head.ahead || head.behind ? `${head.behind}↓ ${head.ahead}↑` : "";
  return (
    <button class="action-button scm-repository-sync" title={syncTooltip(head)} aria-label={syncTooltip(head)} onClick={(e) => (e.stopPropagation(), void executeCommand("git.sync", repository.root))}>
      <Codicon name={syncing ? "sync~spin" : "sync"} />
      {counts && <span>{counts}</span>}
    </button>
  );
}

/** A repository's menu, as its section in the Changes view has it. */
type MenuOf = (repository: Repository) => ContextMenuItem[];

function RepositoryRow({ provider, repository, menuOf }: { provider: Provider; repository: Repository; menuOf: MenuOf }) {
  const head = repository.head.value;
  const label = branchLabel(head, repository.groups.value);
  const count = repository.count.value;
  const root = repository.root;
  return (
    <Row provider={provider} label={[repository.name, label, count ? plural(count, "1 change", "{0} changes") : ""].filter(Boolean).join(", ")} title={tildify(root)} menu={() => void showContextMenu(menuOf(repository))}>
      <Codicon name="repo" class="scm-file-icon" />
      <span class="scm-group-title">{repository.name}</span>
      {label && (
        <button class="action-button scm-repository-branch" title={t("Checkout to...")} aria-label={t("Checkout to...")} onClick={(e) => (e.stopPropagation(), void executeCommand("git.checkout", root))}>
          <Codicon name={head.branch ? "git-branch" : "git-commit"} />
          <span>{label}</span>
        </button>
      )}
      <SyncButton repository={repository} />
      <span class="scm-row-actions">
        {action("check", t("Commit"), () => executeCommand("git.commit", root))}
        {action("refresh", t("Refresh"), () => executeCommand("git.refresh", root))}
      </span>
      {count > 0 && <span class="scm-count">{count}</span>}
    </Row>
  );
}

function SourceRow({ provider, source }: { provider: Provider; source: ScmSource }) {
  const { label, root, status } = source.info.value;
  const count = changeCount(source);
  const name = root ? basename(root.path) : label;
  return (
    <Row
      provider={provider}
      label={[name, label, count ? plural(count, "1 change", "{0} changes") : ""].filter(Boolean).join(", ")}
      title={root ? `${label}: ${tildify(root.fsPath)}` : label}
      menu={() => void showContextMenu(contextMenu("scm/sourceControl", [], { context: sourceContext(source), args: [source.argument], without: "inline" }))}
    >
      <Codicon name="repo" class="scm-file-icon" />
      <span class="scm-group-title">{name}</span>
      {root && <span class="scm-folder">{label}</span>}
      {status.map((command, i) => (
        <button key={i} class="action-button scm-repository-branch" title={command.tooltip ?? ""} onClick={(e) => (e.stopPropagation(), void executeCommand(RUN_STATUS, source.key, i))}>
          <IconLabel text={command.title} />
        </button>
      ))}
      {count > 0 && <span class="scm-count">{count}</span>}
    </Row>
  );
}

export function RepositoriesView({ menuOf }: { menuOf: MenuOf }) {
  return (
    <div class="scm-repositories" role="listbox" aria-label={t("Repositories")} aria-multiselectable={selectionMode.value === "multiple"} data-vim-keys onKeyDown={(e) => moveBetweenRows(e, ".scm-row")}>
      {providers.value.map((provider) =>
        provider.repository ? <RepositoryRow key={provider.key} provider={provider} repository={provider.repository} menuOf={menuOf} /> : <SourceRow key={provider.key} provider={provider} source={provider.source} />,
      )}
    </div>
  );
}
