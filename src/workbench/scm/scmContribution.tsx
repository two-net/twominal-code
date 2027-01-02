// Source Control (SRS WB-9): the view, Git's commands with VS Code's ids,
// its settings, and the branch in the status bar.

import { effect } from "@preact/signals";
import { message } from "@tauri-apps/plugin-dialog";
import { isWindows } from "../../base/os";
import { canRestore, moveToTrash } from "../ui/systemWords";
import { plural, t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { deletePath, type GitRef } from "../../platform/ipc";
import { announce } from "../accessibility/announce";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { unsaved } from "../editor/documents";
import { saveAll } from "../editor/editorActions";
import { activateGiven } from "../editor/editorArgs";
import { editors, inputPath } from "../editor/editors";
import { registerMenuItems } from "../menus";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { setStatusbarItem, removeStatusbarItem } from "../statusbar/statusbar";
import { registerViewContainer } from "../views/views";
import { branchLabel, type GitResource } from "./gitModel";
import { registerChangeCommands } from "./goToChange";
import { startQuickDiff } from "./quickDiff";
import type { Repository } from "./repository";
import { showGitError, showGitLog } from "./repository";
import { isCommitArgument, registerGraphCommands } from "./graphCommands";
import { fetchChanges, publish, pull, push, sync, syncTooltip } from "./remote";
import { registerScmPanes, ScmActions, ScmView, titledPanes } from "./ScmView";
import { activeSource, RUN_STATUS, sources, sourcesCount, startSourceStatus } from "./sources";
import { addFocusedPaths, focusedPaths } from "../ui/focusedPaths";
import { changeRows } from "./changeRows";
import { readGitUri } from "./gitUris";
import { startIgnoreFiles } from "./ignoreFiles";
import { initRepository, openChange, openRepositories, pickRepository, repositoryFor, scm, startScmService } from "./scmService";

export const SCM_ID = "workbench.view.scm";
const SECTION = `${t("Extensions")} › Git`;

function registerScmSettings(): void {
  registerSettings([
    { key: "git.enabled", type: "boolean", default: true, description: t("Whether Git is enabled."), scope: "resource", category: SECTION },
    {
      key: "git.path",
      type: "string",
      default: null,
      description: t("Path and filename of the git executable, e.g. `C:\\Program Files\\Git\\bin\\git.exe` (Windows). This can also be an array of string values containing multiple paths to look up."),
      scope: "application",
      category: SECTION,
    },
    {
      key: "git.autoRepositoryDetection",
      type: ["boolean", "string"],
      enum: [true, false, "subFolders", "openEditors"],
      enumDescriptions: [
        t("Scan for both subfolders of the current opened folder and parent folders of open files."),
        t("Disable automatic repository scanning."),
        t("Scan for subfolders of the currently opened folder."),
        t("Scan for parent folders of open files."),
      ],
      default: true,
      description: t("Configures when repositories should be automatically detected."),
      scope: "resource",
      category: SECTION,
    },
    {
      key: "git.repositoryScanMaxDepth",
      type: "number",
      default: 1,
      minimum: -1,
      description: t("Controls the depth used when scanning workspace folders for Git repositories when `git.autoRepositoryDetection` is set to `true` or `subFolders`. Can be set to `-1` for no limit."),
      scope: "resource",
      category: SECTION,
    },
    {
      key: "git.repositoryScanIgnoredFolders",
      type: "array",
      default: ["node_modules"],
      json: { items: { type: "string" } },
      description: t("List of folders that are ignored while scanning for Git repositories when `git.autoRepositoryDetection` is set to `true` or `subFolders`."),
      scope: "resource",
      category: SECTION,
    },
    { key: "git.autorefresh", type: "boolean", default: true, description: t("Whether auto refreshing is enabled."), category: SECTION },
    { key: "git.decorations.enabled", type: "boolean", default: true, description: t("Controls whether Git contributes colors and badges to the Explorer and the Open Editors view."), category: SECTION },
    {
      key: "git.countBadge",
      type: "string",
      enum: ["all", "tracked", "off"],
      enumDescriptions: [t("Count all changes."), t("Count only tracked changes."), t("Turn off counter.")],
      default: "all",
      description: t("Controls the Git count badge."),
      category: SECTION,
    },
    {
      key: "git.untrackedChanges",
      type: "string",
      enum: ["mixed", "separate", "hidden"],
      enumDescriptions: [
        t("All changes, tracked and untracked, appear together and behave equally."),
        t("Untracked changes appear separately in the Source Control view. They are also excluded from several actions."),
        t("Untracked changes are hidden and excluded from several actions."),
      ],
      default: "mixed",
      description: t("Controls how untracked changes behave."),
      scope: "resource",
      category: SECTION,
    },
    { key: "git.openDiffOnClick", type: "boolean", default: true, description: t("Controls whether the diff editor should be opened when clicking a change. Otherwise the regular editor will be opened."), scope: "resource", category: SECTION },
    { key: "git.enableSmartCommit", type: "boolean", default: false, description: t("Commit all changes when there are no staged changes."), scope: "resource", category: SECTION },
    { key: "git.suggestSmartCommit", type: "boolean", default: true, description: t("Suggests to enable smart commit (commit all changes when there are no staged changes)."), scope: "resource", category: SECTION },
    {
      key: "git.smartCommitChanges",
      type: "string",
      enum: ["all", "tracked"],
      enumDescriptions: [t("Automatically stage all changes."), t("Automatically stage tracked changes only.")],
      default: "all",
      description: t("Control which changes are automatically staged by Smart Commit."),
      scope: "resource",
      category: SECTION,
    },
    {
      key: "git.promptToSaveFilesBeforeCommit",
      type: "string",
      enum: ["always", "staged", "never"],
      enumDescriptions: [t("Check for any unsaved files."), t("Check only for unsaved staged files."), t("Disable this check.")],
      default: "always",
      description: t("Controls whether Git should check for unsaved files before committing."),
      scope: "resource",
      category: SECTION,
    },
    { key: "git.confirmEmptyCommits", type: "boolean", default: true, description: t("Always confirm the creation of empty commits for the 'Git: Commit Empty' command."), scope: "resource", category: SECTION },
    {
      key: "git.branchWhitespaceChar",
      type: "string",
      default: "-",
      description: t("The character to replace whitespace in new branch names, and to separate segments of a randomly generated branch name."),
      category: SECTION,
    },
    { key: "git.confirmSync", type: "boolean", default: true, description: t("Confirm before synchronizing Git repositories."), category: SECTION },
    { key: "git.rebaseWhenSync", type: "boolean", default: false, description: t("Force Git to use rebase when running the sync command."), scope: "resource", category: SECTION },
    { key: "scm.inputFontSize", type: "number", default: 13, minimum: 6, maximum: 100, description: t("Controls the font size for the input message in pixels."), category: SECTION },
    { key: "scm.showActionButton", type: "boolean", default: true, description: t("Controls whether an action button can be shown in the Source Control view."), category: t("Features › SCM") },
    { key: "scm.repositories.visible", type: "number", default: 10, description: t("Controls how many repositories are visible in the Source Control Repositories section. Set to 0, to be able to manually resize the view."), category: t("Features › SCM") },
    {
      key: "scm.repositories.selectionMode",
      type: "string",
      enum: ["multiple", "single"],
      enumDescriptions: [t("Multiple repositories can be selected at the same time."), t("Only one repository can be selected at a time.")],
      default: "multiple",
      description: t("Controls the selection mode of the repositories in the Source Control Repositories view."),
      category: t("Features › SCM"),
    },
    {
      key: "scm.graph.pageSize",
      type: "number",
      default: 50,
      minimum: 1,
      maximum: 1000,
      description: t("The number of items to show in the Source Control Graph view by default and when loading more items."),
      category: t("Features › SCM"),
    },
    {
      key: "scm.graph.pageOnScroll",
      type: "boolean",
      default: true,
      description: t("Controls whether the Source Control Graph view will load the next page of items when you scroll to the end of the list."),
      category: t("Features › SCM"),
    },
    {
      key: "scm.graph.badges",
      type: "string",
      enum: ["all", "filter"],
      enumDescriptions: [t("Show badges of all history item groups in the Source Control Graph view."), t("Show only the badges of history item groups used as a filter in the Source Control Graph view.")],
      default: "filter",
      description: t("Controls which badges are shown in the Source Control Graph view. The badges are shown on the right side of the graph indicating the names of history item groups."),
      category: t("Features › SCM"),
    },
    { key: "scm.graph.showIncomingChanges", type: "boolean", default: true, description: t("Controls whether to show incoming changes in the Source Control Graph view."), category: t("Features › SCM") },
    { key: "scm.graph.showOutgoingChanges", type: "boolean", default: true, description: t("Controls whether to show outgoing changes in the Source Control Graph view."), category: t("Features › SCM") },
    {
      key: "scm.diffDecorations",
      type: "string",
      enum: ["all", "gutter", "overview", "minimap", "none"],
      enumDescriptions: [t("Show the diff decorations in all available locations."), t("Show the diff decorations only in the editor gutter."), t("Show the diff decorations only in the overview ruler."), t("Show the diff decorations only in the minimap."), t("Do not show the diff decorations.")],
      default: "all",
      description: t("Controls diff decorations in the editor."),
      category: t("Features › SCM"),
    },
    {
      key: "scm.diffDecorationsGutterWidth",
      type: "number",
      enum: [1, 2, 3, 4, 5],
      default: 3,
      description: t("Controls the width(px) of diff decorations in gutter (added & modified)."),
      category: t("Features › SCM"),
    },
    {
      key: "scm.diffDecorationsGutterVisibility",
      type: "string",
      enum: ["always", "hover"],
      enumDescriptions: [t("Show the diff decorator in the gutter at all times."), t("Show the diff decorator in the gutter only on hover.")],
      default: "always",
      description: t("Controls the visibility of the Source Control diff decorator in the gutter."),
      category: t("Features › SCM"),
    },
    {
      key: "scm.diffDecorationsGutterPattern",
      type: "object",
      default: { added: false, modified: true },
      json: {
        properties: {
          added: { type: "boolean", description: t("Use pattern for the diff decorations in gutter for added lines.") },
          modified: { type: "boolean", description: t("Use pattern for the diff decorations in gutter for modified lines.") },
        },
        additionalProperties: false,
      },
      description: t("Controls whether a pattern is used for the diff decorations in gutter. It tells added lines from modified ones without their colours."),
      category: t("Features › SCM"),
    },
  ]);
}

function isResource(value: unknown): value is GitResource {
  return !!value && typeof value === "object" && "rel" in value && "group" in value;
}

/** The files whose addresses a command is given, each once: the Explorer's menu gives one, and then all that are selected. */
function givenPaths(args: readonly unknown[]): readonly string[] | undefined {
  const given = args.flat().filter((arg) => monaco.Uri.isUri(arg));
  if (!given.length) return undefined;
  return [...new Set(given.flatMap((uri) => (uri.scheme === "file" ? uri.fsPath : uri.scheme === "git" ? readGitUri(uri).path : [])))];
}

/** The files a command acts on: those that it is given and no others, else those of the focused rows, else the active editor's. */
function targetPaths(args: readonly unknown[]): readonly string[] {
  const given = givenPaths(args);
  if (given) return given;
  const focused = focusedPaths();
  if (focused.length) return focused;
  const input = editors.activeInput;
  return [(input && inputPath(input)) ?? []].flat();
}

/** The changes a command acts on: those passed, else those of the files that it is about. */
function targetResources(repository: Repository, args: unknown[], prefer: GitResource["group"][]): GitResource[] {
  const passed = args.flat().filter(isResource);
  if (passed.length) return passed;
  const groups = repository.groups.peek();
  return targetPaths(args).flatMap((path) => {
    const rel = repository.rel(path);
    if (rel === undefined) return [];
    for (const id of prefer) {
      const found = groups[id].find((r) => r.rel === rel);
      if (found) return [found];
    }
    return [];
  });
}

async function confirm(text: string, ok: string): Promise<boolean> {
  const answer = await message(text, { title: product.name, kind: "warning", buttons: { ok, cancel: t("Cancel") } });
  return answer === ok || answer === "Ok";
}

/** New files are in no commit, so they go to the Trash. */
function trashed(count: number): string {
  if (!count) return "";
  const text = isWindows()
    ? plural(count, "1 untracked file will be moved to the Recycle Bin.", "{0} untracked files will be moved to the Recycle Bin.")
    : plural(count, "1 untracked file will be moved to the Trash.", "{0} untracked files will be moved to the Trash.");
  return ` ${text}`;
}

async function discard(repository: Repository, resources: GitResource[], confirmText?: string): Promise<void> {
  const untracked = resources.filter((r) => r.type === "UNTRACKED");
  const tracked = resources.filter((r) => r.type !== "UNTRACKED" && r.group !== "index");
  if (untracked.length + tracked.length === 0) return;
  let text = confirmText;
  let button = t("Discard Changes");
  if (!text) {
    if (resources.length === 1 && untracked.length === 1) {
      text = `${t("Are you sure you want to delete '{0}'?", basename(untracked[0]!.rel))} ${canRestore(1)}`;
      button = moveToTrash();
    } else if (resources.length === 1) {
      text = t("Are you sure you want to discard changes in '{0}'?", basename(tracked[0]!.rel));
      button = t("Discard File");
    } else {
      text = t("Are you sure you want to discard changes in {0} files?", resources.length) + trashed(untracked.length);
      button = t("Discard {0} Files", resources.length);
    }
  }
  if (!(await confirm(text, button))) return;
  await repository.run(async () => {
    for (const r of untracked) await deletePath(repository.abs(r.rel), true);
    if (tracked.length) await repository.discardTracked(tracked.map((r) => r.rel));
  });
}

async function commit(repository: Repository, options: { amend?: boolean; all?: boolean | "tracked"; stagedOnly?: boolean } = {}): Promise<void> {
  await repository.refresh().catch(() => undefined);
  const groups = repository.groups.peek();
  if (groups.merge.length && !options.amend) {
    notifications.warn(t("Resolve the merge conflicts and stage the files before committing."));
    return;
  }
  // Unsaved files would not be in the commit.
  const promptSave = settingValue<string>("git.promptToSaveFilesBeforeCommit", "always", { resource: repository.root });
  const dirty = unsaved.peek().filter((f) => f.path && repository.rel(f.path) !== undefined);
  const relevant = promptSave === "staged" ? dirty.filter((f) => groups.index.some((r) => r.rel === repository.rel(f.path!))) : dirty;
  if (promptSave !== "never" && relevant.length) {
    const text =
      relevant.length === 1
        ? `${t("The following file has unsaved changes which won't be included in the commit if you proceed: '{0}'.", basename(relevant[0]!.path!))}\n\n${t("Would you like to save it before committing?")}`
        : `${t("There are {0} files with unsaved changes which won't be included in the commit if you proceed.", relevant.length)}\n\n${t("Would you like to save them before committing?")}`;
    const answer = await message(text, {
      title: product.name,
      kind: "warning",
      buttons: { yes: t("Save All & Commit Changes"), no: t("Commit Changes"), cancel: t("Cancel") },
    });
    if (answer === t("Cancel") || answer === "Cancel") return;
    if (answer === t("Save All & Commit Changes") || answer === "Yes") {
      await saveAll();
      await repository.refresh().catch(() => undefined);
    }
  }
  let all: boolean | "tracked" = options.all ?? false;
  const staged = repository.groups.peek().index.length > 0;
  if (!staged && !all && !options.amend) {
    if (options.stagedOnly) {
      notifications.info(t("There are no staged changes to commit."));
      return;
    }
    const changes = repository.groups.peek().workingTree.length + repository.groups.peek().untracked.length;
    if (changes === 0) {
      notifications.info(t("There are no changes to commit."));
      return;
    }
    if (settingValue("git.enableSmartCommit", false, { resource: repository.root })) {
      all = settingValue<string>("git.smartCommitChanges", "all", { resource: repository.root }) === "tracked" ? "tracked" : true;
    } else if (settingValue("git.suggestSmartCommit", true, { resource: repository.root })) {
      const answer = await message(`${t("There are no staged changes to commit.")}\n\n${t("Would you like to stage all your changes and commit them directly?")}`, {
        title: product.name,
        kind: "warning",
        buttons: { yes: t("Yes"), no: t("Always"), cancel: t("Cancel") },
      });
      if (answer === t("Cancel") || answer === "Cancel") return;
      if (answer === t("Always") || answer === "No") await configuration.update("git.enableSmartCommit", true, "user").catch(showGitError);
      all = settingValue<string>("git.smartCommitChanges", "all", { resource: repository.root }) === "tracked" ? "tracked" : true;
    } else {
      notifications.info(t("There are no staged changes to commit."));
      return;
    }
  }
  let text = repository.input.peek();
  if (!text.trim() && !options.amend) {
    const entered = await quickInput.input({ placeholder: t("Message"), prompt: t("Please provide a commit message") });
    if (entered === undefined || !entered.trim()) return;
    text = entered;
  }
  if (all === true) {
    // "all" includes new files, which `git commit --all` leaves out.
    const untracked = [...repository.groups.peek().workingTree, ...repository.groups.peek().untracked].filter((r) => r.type === "UNTRACKED");
    if (untracked.length) await repository.stage(untracked.map((r) => r.rel));
  }
  const ok = await repository.commit(text, { amend: options.amend, all: !!all });
  if (!ok) return;
  repository.input.value = "";
  announce(text.trim() ? t("Committed: {0}", text.trim().split("\n", 1)[0]!) : t("Committed the last commit once more"));
}

async function pickRef(repository: Repository, placeholder: string, options: { actions?: boolean } = {}): Promise<(QuickPickItem & { ref?: GitRef; action?: string }) | undefined> {
  const refs = repository.refs().catch((err) => {
    showGitError(err);
    return [] as GitRef[];
  });
  const items = refs.then((list) => {
    const result: (QuickPickItem & { ref?: GitRef; action?: string })[] = [];
    if (options.actions) {
      result.push({ label: t("Create new branch..."), icon: "plus", action: "create" });
      result.push({ label: t("Create new branch from..."), icon: "plus", action: "createFrom" });
      result.push({ label: t("Checkout detached..."), icon: "debug-disconnect", action: "detached" });
    }
    const add = (kind: GitRef["kind"], title: string, icon: string, describe: (r: GitRef) => string) => {
      const refsOfKind = list.filter((r) => r.kind === kind);
      refsOfKind.forEach((ref, i) => result.push({ label: ref.name, icon, description: describe(ref), ref, separator: i === 0 ? title : undefined }));
    };
    add("head", t("branches"), "git-branch", (r) => (r.current ? t("{0} (current)", r.commit) : r.commit));
    add("remote", t("remote branches"), "cloud", (r) => t("Remote branch at {0}", r.commit));
    add("tag", t("tags"), "tag", (r) => t("Tag at {0}", r.commit));
    return result;
  });
  return quickInput.pick(items, { placeholder, matchOnDescription: true, keepOrder: true });
}

function branchNameRules(value: string): string | undefined {
  const name = value.trim();
  if (!name) return t("Please provide a new branch name");
  if (/[~^:?*[\\\s]|\.\.|@\{|\/\/|^[/.-]|[/.]$|\.lock$/.test(name)) return t("'{0}' is not a valid branch name", name);
  return undefined;
}

/** A new branch, from what is checked out, from a ref to pick (`from`), or from a commit. */
async function createBranch(repository: Repository, from: boolean | string): Promise<void> {
  let base = typeof from === "string" ? from : undefined;
  if (from === true) {
    const picked = await pickRef(repository, t("Select a ref to create the branch from"));
    if (!picked?.ref) return;
    base = picked.ref.name;
  }
  const whitespace = settingValue("git.branchWhitespaceChar", "-");
  const entered = await quickInput.input({
    placeholder: t("Branch name"),
    prompt: t("Please provide a new branch name"),
    validate: (value) => branchNameRules(value.trim().replace(/\s+/g, whitespace)),
  });
  if (entered === undefined) return;
  const name = entered.trim().replace(/\s+/g, whitespace);
  if (branchNameRules(name)) return;
  await repository.createBranch(name, base);
}

async function checkout(repository: Repository, detachedOnly = false): Promise<void> {
  const picked = await pickRef(repository, detachedOnly ? t("Select a ref to checkout in detached mode") : t("Select a branch or tag to checkout"), { actions: !detachedOnly });
  if (!picked) return;
  if (picked.action === "create") return createBranch(repository, false);
  if (picked.action === "createFrom") return createBranch(repository, true);
  if (picked.action === "detached") return checkout(repository, true);
  const ref = picked.ref!;
  if (detachedOnly || ref.kind === "tag") {
    await repository.checkout(ref.name, { detach: true });
  } else if (ref.kind === "remote") {
    // A remote branch: switch to its local branch, making one that tracks it if needed.
    const local = ref.name.slice(ref.name.indexOf("/") + 1);
    const refs = await repository.refs().catch(() => [] as GitRef[]);
    if (refs.some((r) => r.kind === "head" && r.name === local)) await repository.checkout(local);
    else await repository.checkout(ref.name, { track: true });
  } else {
    await repository.checkout(ref.name);
  }
}

/**
 * The repository a command was given: a change's, or one named by its root
 * (the status bar, the view's sections pass these).
 */
function givenRepository(args: unknown[]): Repository | undefined {
  for (const arg of args.flat()) {
    if ((isResource(arg) || isCommitArgument(arg)) && arg.root) return scm.repositories.peek().find((r) => r.root === arg.root);
    if (typeof arg === "string") return scm.repositories.peek().find((r) => r.root === arg);
  }
  return undefined;
}

function registerScmCommands(): void {
  addFocusedPaths(() => {
    const change = changeRows.focused();
    const repository = change && givenRepository([change]);
    return repository ? [repository.abs(change.rel)] : [];
  });
  /**
   * A Git command. Without a repository given, one acting on a file uses that
   * of the given file, the focused row or the active editor; others use the only repository, or ask which.
   */
  const git = (id: string, title: string, run: (repository: Repository, ...args: unknown[]) => unknown, options: { file?: boolean; icon?: string } = {}) =>
    registerCommand({
      id,
      title,
      icon: options.icon,
      category: "Git",
      run: async (...args: unknown[]) => {
        if (options.file) activateGiven(args);
        const change = options.file && !args.length ? changeRows.focused() : undefined;
        if (change) args = [change];
        let repository = givenRepository(args);
        if (!repository && options.file) {
          const [path] = targetPaths(args);
          repository = path ? repositoryFor(path) : undefined;
        }
        repository ??= await pickRepository();
        if (!repository) {
          if (scm.state.peek() === "noRepo") notifications.info(t("There is no Git repository in this workspace."));
          return;
        }
        return run(repository, ...args);
      },
    });
  registerCommand({
    id: "git.refresh",
    title: t("Refresh"),
    category: "Git",
    run: (...args: unknown[]) => {
      const repositories = givenRepository(args) ? [givenRepository(args)!] : scm.repositories.peek();
      if (repositories.length === 0) return openRepositories();
      return Promise.all(repositories.map((r) => r.refresh().catch(showGitError)));
    },
  });
  registerCommand({ id: "git.init", title: t("Initialize Repository"), category: "Git", run: (folder?: unknown) => initRepository(typeof folder === "string" ? folder : undefined) });
  registerCommand({ id: "git.showOutput", title: t("Show Git Output"), category: "Git", run: () => showGitLog() });
  git("git.openChange", t("Open Changes"), async (repository, ...args) => {
    const [resource] = targetResources(repository, args, ["workingTree", "untracked", "index", "merge"]);
    if (resource) await openChange(repository, resource, { preview: false });
    else notifications.info(t("The file has no changes."));
  }, { file: true });
  git("git.openFile", t("Open File"), async (repository, ...args) => {
    const [resource] = targetResources(repository, args, ["workingTree", "untracked", "index", "merge"]);
    const path = resource ? repository.abs(resource.rel) : targetPaths(args)[0];
    if (path) await editors.openFile(path, { preview: false });
  }, { file: true, icon: "go-to-file" });
  registerMenuItems("editor/title", [{ command: "git.openFile", when: "gitOpenRepositoryCount != 0 && isInDiffEditor && resourceScheme == file", group: "navigation" }]);
  git("git.stage", t("Stage Changes"), (repository, ...args) => {
    const resources = targetResources(repository, args, ["workingTree", "untracked", "merge"]);
    if (resources.length) return repository.stage(resources.map((r) => r.rel));
  }, { file: true });
  git("git.stageAll", t("Stage All Changes"), (repository) => {
    const g = repository.groups.peek();
    const rels = [...g.workingTree, ...g.untracked, ...g.merge].map((r) => r.rel);
    if (rels.length) return repository.stage(rels);
  });
  git("git.stageAllTracked", t("Stage All Tracked Changes"), (repository) => {
    const rels = repository.groups.peek().workingTree.filter((r) => r.type !== "UNTRACKED").map((r) => r.rel);
    if (rels.length) return repository.stage(rels);
  });
  git("git.stageAllUntracked", t("Stage All Untracked Changes"), (repository) => {
    const g = repository.groups.peek();
    const rels = [...g.workingTree, ...g.untracked].filter((r) => r.type === "UNTRACKED").map((r) => r.rel);
    if (rels.length) return repository.stage(rels);
  });
  git("git.stageAllMerge", t("Stage All Merge Changes"), (repository) => {
    const rels = repository.groups.peek().merge.map((r) => r.rel);
    if (rels.length) return repository.stage(rels);
  });
  git("git.unstage", t("Unstage Changes"), (repository, ...args) => {
    const resources = targetResources(repository, args, ["index"]);
    if (resources.length) return repository.unstage(resources.map((r) => r.rel));
  }, { file: true });
  git("git.unstageAll", t("Unstage All Changes"), (repository) => {
    const rels = repository.groups.peek().index.map((r) => r.rel);
    if (rels.length) return repository.unstage(rels);
  });
  git("git.clean", t("Discard Changes"), (repository, ...args) => discard(repository, targetResources(repository, args, ["workingTree", "untracked"])), { file: true });
  git("git.cleanAll", t("Discard All Changes"), (repository) => {
    const g = repository.groups.peek();
    const resources = [...g.workingTree, ...g.untracked];
    if (!resources.length) return;
    const untracked = resources.filter((r) => r.type === "UNTRACKED").length;
    return discard(
      repository,
      resources,
      `${plural(resources.length, "Are you sure you want to discard ALL changes in 1 file?", "Are you sure you want to discard ALL changes in {0} files?")}${trashed(untracked)}\n\n${t("Tracked changes are lost for good.")}`,
    );
  });
  git("git.cleanAllUntracked", t("Discard All Untracked Changes"), (repository) => {
    const g = repository.groups.peek();
    const resources = [...g.workingTree, ...g.untracked].filter((r) => r.type === "UNTRACKED");
    if (resources.length) return discard(repository, resources);
  });
  git("git.commit", t("Commit"), (repository) => commit(repository));
  git("git.commitStaged", t("Commit Staged"), (repository) => commit(repository, { stagedOnly: true }));
  git("git.commitAll", t("Commit All"), (repository) => commit(repository, { all: true }));
  git("git.commitAmend", t("Commit (Amend)"), (repository) => commit(repository, { amend: true }));
  git("git.commitStagedAmend", t("Commit Staged (Amend)"), (repository) => commit(repository, { amend: true }));
  git("git.undoCommit", t("Undo Last Commit"), async (repository) => {
    if (!repository.head.peek().commit) {
      notifications.info(t("Can't undo because HEAD doesn't point to any commit."));
      return;
    }
    const undone = await repository.undoCommit();
    if (undone !== undefined && !repository.input.peek().trim()) repository.input.value = undone;
  });
  git("git.checkout", t("Checkout to..."), (repository) => checkout(repository));
  git("git.checkoutDetached", t("Checkout to (Detached)..."), (repository) => checkout(repository, true));
  git("git.branch", t("Create Branch..."), (repository, ...args) => createBranch(repository, args.find(isCommitArgument)?.hash ?? false));
  git("git.branchFrom", t("Create Branch From..."), (repository) => createBranch(repository, true));
  git("git.fetch", t("Fetch"), (repository) => fetchChanges(repository, false));
  git("git.fetchAll", t("Fetch From All Remotes"), (repository) => fetchChanges(repository, true));
  git("git.pull", t("Pull"), (repository) => pull(repository, false));
  git("git.pullRebase", t("Pull (Rebase)"), (repository) => pull(repository, true));
  git("git.push", t("Push"), (repository) => push(repository));
  git("git.publish", t("Publish Branch..."), (repository) => publish(repository));
  git("git.sync", t("Sync"), (repository) => sync(repository, settingValue("git.rebaseWhenSync", false, { resource: repository.root })));
  git("git.syncRebase", t("Sync (Rebase)"), (repository) => sync(repository, true));
  registerCommand({
    id: "scm.acceptInput",
    title: t("Commit"),
    category: t("Source Control"),
    precondition: "scmRepository",
    // The message box focused last is the active repository's.
    run: () => {
      const source = activeSource.peek();
      if (source) return source.accept();
      const repository = scm.repository.peek();
      if (repository) return commit(repository);
    },
  });
  registerCommand({ id: RUN_STATUS, title: t("Run Source Control Command"), f1: false, run: (key: unknown, index: unknown) => sources.peek().find((source) => source.key === key)?.runStatus(Number(index)) });
}

function startBranchStatus(): void {
  // Beside the branch, as in VS Code: what Sync would do, or Publish Branch.
  effect(() => {
    const repository = activeSource.value ? undefined : scm.repository.value;
    const head = repository?.head.value;
    const syncing = !!repository && repository.syncing.value > 0;
    if (!repository || !head?.branch) {
      removeStatusbarItem("status.scm.sync");
      return;
    }
    if (head.upstream) {
      setStatusbarItem({
        id: "status.scm.sync",
        text: `$(${syncing ? "sync~spin" : "sync"})${head.ahead || head.behind ? ` ${head.behind}↓ ${head.ahead}↑` : ""}`,
        tooltip: syncing ? t("Synchronizing Changes...") : syncTooltip(head),
        command: "git.sync",
        args: [repository.root],
        alignment: "left",
        priority: 999,
      });
    } else if (repository.remotes.value.length) {
      setStatusbarItem({
        id: "status.scm.sync",
        text: `$(${syncing ? "sync~spin" : "cloud-upload"})`,
        tooltip: syncing ? t("Publishing Branch...") : t("Publish Branch"),
        command: "git.publish",
        args: [repository.root],
        alignment: "left",
        priority: 999,
      });
    } else removeStatusbarItem("status.scm.sync");
  });
  effect(() => {
    const repository = scm.repository.value;
    if (!repository || activeSource.value) {
      removeStatusbarItem("status.scm.branch");
      return;
    }
    const head = repository.head.value;
    const label = branchLabel(head, repository.groups.value);
    if (!label) {
      removeStatusbarItem("status.scm.branch");
      return;
    }
    const icon = head.branch ? "git-branch" : "git-commit";
    setStatusbarItem({
      id: "status.scm.branch",
      text: `$(${icon}) ${label}`,
      tooltip: t("{0} (Git) - {1}, Checkout Branch/Tag...", repository.name, `${head.branch ?? t("detached")}${head.upstream ? ` → ${head.upstream}` : ""}`),
      command: "git.checkout",
      args: [repository.root],
      alignment: "left",
      priority: 1000,
    });
  });
}

export function startScm(): void {
  registerScmSettings();
  // VS Code's ⌃⇧G binding tests the SCM view's key.
  createContextKey("workbench.scm.active", true);
  const provider = createContextKey<string | undefined>("scmProvider", undefined);
  effect(() => provider.set(activeSource.value?.info.value.id ?? (scm.repositories.value.length ? "git" : undefined)));
  registerViewContainer({
    id: SCM_ID,
    title: t("Source Control"),
    icon: "source-control",
    order: 2,
    render: () => <ScmView />,
    // With several views, each has its own.
    actions: () => (titledPanes() ? null : <ScmActions />),
    badge: () => scm.repositories.value.reduce((sum, r) => sum + r.count.value, sourcesCount.value),
  });
  registerScmCommands();
  registerScmPanes();
  registerGraphCommands();
  startScmService();
  startIgnoreFiles((args) => {
    const passed = args.flat().filter(isResource);
    return passed.length ? passed.flatMap((resource) => givenRepository([resource])?.abs(resource.rel) ?? []) : targetPaths(args);
  });
  startQuickDiff();
  registerChangeCommands();
  startBranchStatus();
  startSourceStatus();
}

