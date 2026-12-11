// Source Control (SRS WB-9): the view, Git's commands with VS Code's ids,
// its settings, and the branch in the status bar.

import { effect } from "@preact/signals";
import { message } from "@tauri-apps/plugin-dialog";
import { basename } from "../../base/paths";
import { textFiles } from "../../editor-core/textFiles";
import { deletePath, type GitRef } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { saveAll } from "../editor/editorActions";
import { editors, inputPath } from "../editor/editors";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { setStatusbarItem, removeStatusbarItem } from "../statusbar/statusbar";
import { registerViewContainer } from "../views/views";
import { branchLabel, type GitResource } from "./gitModel";
import { startQuickDiff } from "./quickDiff";
import type { Repository } from "./repository";
import { showGitError, showGitLog } from "./repository";
import { ScmActions, ScmView } from "./ScmView";
import { initRepository, openChange, openRepository, scm, startScmService } from "./scmService";

export const SCM_ID = "workbench.view.scm";
const SECTION = "Extensions › Git";

function registerScmSettings(): void {
  registerSettings([
    { key: "git.enabled", type: "boolean", default: true, description: "Whether Git is enabled.", category: SECTION },
    {
      key: "git.path",
      type: "string",
      default: null,
      description: "Path and filename of the git executable, e.g. `C:\\Program Files\\Git\\bin\\git.exe` (Windows). This can also be an array of string values containing multiple paths to look up.",
      category: SECTION,
    },
    { key: "git.autorefresh", type: "boolean", default: true, description: "Whether auto refreshing is enabled.", category: SECTION },
    { key: "git.decorations.enabled", type: "boolean", default: true, description: "Controls whether Git contributes colors and badges to the Explorer and the Open Editors view.", category: SECTION },
    {
      key: "git.countBadge",
      type: "string",
      enum: ["all", "tracked", "off"],
      enumDescriptions: ["Count all changes.", "Count only tracked changes.", "Turn off counter."],
      default: "all",
      description: "Controls the Git count badge.",
      category: SECTION,
    },
    {
      key: "git.untrackedChanges",
      type: "string",
      enum: ["mixed", "separate", "hidden"],
      enumDescriptions: [
        "All changes, tracked and untracked, appear together and behave equally.",
        "Untracked changes appear separately in the Source Control view. They are also excluded from several actions.",
        "Untracked changes are hidden and excluded from several actions.",
      ],
      default: "mixed",
      description: "Controls how untracked changes behave.",
      category: SECTION,
    },
    { key: "git.openDiffOnClick", type: "boolean", default: true, description: "Controls whether the diff editor should be opened when clicking a change. Otherwise the regular editor will be opened.", category: SECTION },
    { key: "git.enableSmartCommit", type: "boolean", default: false, description: "Commit all changes when there are no staged changes.", category: SECTION },
    { key: "git.suggestSmartCommit", type: "boolean", default: true, description: "Suggests to enable smart commit (commit all changes when there are no staged changes).", category: SECTION },
    {
      key: "git.smartCommitChanges",
      type: "string",
      enum: ["all", "tracked"],
      enumDescriptions: ["Automatically stage all changes.", "Automatically stage tracked changes only."],
      default: "all",
      description: "Control which changes are automatically staged by Smart Commit.",
      category: SECTION,
    },
    {
      key: "git.promptToSaveFilesBeforeCommit",
      type: "string",
      enum: ["always", "staged", "never"],
      enumDescriptions: ["Check for any unsaved files.", "Check only for unsaved staged files.", "Disable this check."],
      default: "always",
      description: "Controls whether Git should check for unsaved files before committing.",
      category: SECTION,
    },
    { key: "git.confirmEmptyCommits", type: "boolean", default: true, description: "Always confirm the creation of empty commits for the 'Git: Commit Empty' command.", category: SECTION },
    {
      key: "git.branchWhitespaceChar",
      type: "string",
      default: "-",
      description: "The character to replace whitespace in new branch names, and to separate segments of a randomly generated branch name.",
      category: SECTION,
    },
    {
      key: "scm.diffDecorations",
      type: "string",
      enum: ["all", "gutter", "overview", "minimap", "none"],
      enumDescriptions: ["Show the diff decorations in all available locations.", "Show the diff decorations only in the editor gutter.", "Show the diff decorations only in the overview ruler.", "Show the diff decorations only in the minimap.", "Do not show the diff decorations."],
      default: "all",
      description: "Controls diff decorations in the editor.",
      category: "Features › SCM",
    },
    {
      key: "scm.diffDecorationsGutterWidth",
      type: "number",
      enum: [1, 2, 3, 4, 5],
      default: 3,
      description: "Controls the width(px) of diff decorations in gutter (added & modified).",
      category: "Features › SCM",
    },
    {
      key: "scm.diffDecorationsGutterVisibility",
      type: "string",
      enum: ["always", "hover"],
      enumDescriptions: ["Show the diff decorator in the gutter at all times.", "Show the diff decorator in the gutter only on hover."],
      default: "always",
      description: "Controls the visibility of the Source Control diff decorator in the gutter.",
      category: "Features › SCM",
    },
  ]);
}

function isResource(value: unknown): value is GitResource {
  return !!value && typeof value === "object" && "rel" in value && "group" in value;
}

/** The changes a command acts on: those passed, else the active editor's file. */
function targetResources(repository: Repository, args: unknown[], prefer: GitResource["group"][]): GitResource[] {
  const passed = args.flat().filter(isResource);
  if (passed.length) return passed;
  const input = editors.activeInput;
  const path = input ? inputPath(input) : undefined;
  const rel = path ? repository.rel(path) : undefined;
  if (rel === undefined) return [];
  const groups = repository.groups.peek();
  for (const id of prefer) {
    const found = groups[id].find((r) => r.rel === rel);
    if (found) return [found];
  }
  return [];
}

async function confirm(text: string, ok: string): Promise<boolean> {
  const answer = await message(text, { title: product.name, kind: "warning", buttons: { ok, cancel: "Cancel" } });
  return answer === ok || answer === "Ok";
}

async function discard(repository: Repository, resources: GitResource[], confirmText?: string): Promise<void> {
  const untracked = resources.filter((r) => r.type === "UNTRACKED");
  const tracked = resources.filter((r) => r.type !== "UNTRACKED" && r.group !== "index");
  if (untracked.length + tracked.length === 0) return;
  let text = confirmText;
  let button = "Discard Changes";
  if (!text) {
    if (resources.length === 1 && untracked.length === 1) {
      text = `Are you sure you want to delete '${basename(untracked[0]!.rel)}'? You can restore it from the Trash.`;
      button = "Move to Trash";
    } else if (resources.length === 1) {
      text = `Are you sure you want to discard changes in '${basename(tracked[0]!.rel)}'?`;
      button = "Discard File";
    } else {
      text = `Are you sure you want to discard changes in ${resources.length} files?${untracked.length ? ` ${untracked.length} untracked file${untracked.length === 1 ? "" : "s"} will be moved to the Trash.` : ""}`;
      button = `Discard ${resources.length} Files`;
    }
  }
  if (!(await confirm(text, button))) return;
  await repository.run(async () => {
    for (const r of untracked) await deletePath(repository.abs(r.rel), true);
    if (tracked.length) await repository.discardTracked(tracked.map((r) => r.rel));
  });
}

async function commit(options: { amend?: boolean; all?: boolean | "tracked"; stagedOnly?: boolean } = {}): Promise<void> {
  const repository = scm.repository.peek();
  if (!repository) return;
  await repository.refresh().catch(() => undefined);
  const groups = repository.groups.peek();
  if (groups.merge.length && !options.amend) {
    notifications.warn("Resolve the merge conflicts and stage the files before committing.");
    return;
  }
  // Unsaved files would not be in the commit.
  const promptSave = settingValue<string>("git.promptToSaveFilesBeforeCommit", "always");
  const dirty = textFiles.dirtyFiles.peek().filter((f) => f.path && repository.rel(f.path) !== undefined);
  const relevant = promptSave === "staged" ? dirty.filter((f) => groups.index.some((r) => r.rel === repository.rel(f.path!))) : dirty;
  if (promptSave !== "never" && relevant.length) {
    const names = relevant.length === 1 ? `'${basename(relevant[0]!.path!)}'` : `${relevant.length} files`;
    const answer = await message(`The following file has unsaved changes which won't be included in the commit if you proceed: ${names}.\n\nWould you like to save it before committing?`, {
      title: product.name,
      kind: "warning",
      buttons: { yes: "Save All & Commit Changes", no: "Commit Changes", cancel: "Cancel" },
    });
    if (answer === "Cancel") return;
    if (answer === "Save All & Commit Changes" || answer === "Yes") {
      await saveAll();
      await repository.refresh().catch(() => undefined);
    }
  }
  let all: boolean | "tracked" = options.all ?? false;
  const staged = repository.groups.peek().index.length > 0;
  if (!staged && !all && !options.amend) {
    if (options.stagedOnly) {
      notifications.info("There are no staged changes to commit.");
      return;
    }
    const changes = repository.groups.peek().workingTree.length + repository.groups.peek().untracked.length;
    if (changes === 0) {
      notifications.info("There are no changes to commit.");
      return;
    }
    if (settingValue("git.enableSmartCommit", false)) {
      all = settingValue<string>("git.smartCommitChanges", "all") === "tracked" ? "tracked" : true;
    } else if (settingValue("git.suggestSmartCommit", true)) {
      const answer = await message("There are no staged changes to commit.\n\nWould you like to stage all your changes and commit them directly?", {
        title: product.name,
        kind: "warning",
        buttons: { yes: "Yes", no: "Always", cancel: "Cancel" },
      });
      if (answer === "Cancel") return;
      if (answer === "Always" || answer === "No") await configuration.update("git.enableSmartCommit", true, "user").catch(showGitError);
      all = settingValue<string>("git.smartCommitChanges", "all") === "tracked" ? "tracked" : true;
    } else {
      notifications.info("There are no staged changes to commit.");
      return;
    }
  }
  let text = scm.input.peek();
  if (!text.trim() && !options.amend) {
    const entered = await quickInput.input({ placeholder: "Message", prompt: "Please provide a commit message" });
    if (entered === undefined || !entered.trim()) return;
    text = entered;
  }
  if (all === true) {
    // "all" includes new files, which `git commit --all` leaves out.
    const untracked = [...repository.groups.peek().workingTree, ...repository.groups.peek().untracked].filter((r) => r.type === "UNTRACKED");
    if (untracked.length) await repository.stage(untracked.map((r) => r.rel));
  }
  const ok = await repository.commit(text, { amend: options.amend, all: !!all });
  if (ok) scm.input.value = "";
}

async function pickRef(placeholder: string, options: { actions?: boolean } = {}): Promise<(QuickPickItem & { ref?: GitRef; action?: string }) | undefined> {
  const repository = scm.repository.peek();
  if (!repository) return undefined;
  const refs = repository.refs().catch((err) => {
    showGitError(err);
    return [] as GitRef[];
  });
  const items = refs.then((list) => {
    const result: (QuickPickItem & { ref?: GitRef; action?: string })[] = [];
    if (options.actions) {
      result.push({ label: "Create new branch...", icon: "plus", action: "create" });
      result.push({ label: "Create new branch from...", icon: "plus", action: "createFrom" });
      result.push({ label: "Checkout detached...", icon: "debug-disconnect", action: "detached" });
    }
    const add = (kind: GitRef["kind"], title: string, icon: string, describe: (r: GitRef) => string) => {
      const refsOfKind = list.filter((r) => r.kind === kind);
      refsOfKind.forEach((ref, i) => result.push({ label: ref.name, icon, description: describe(ref), ref, separator: i === 0 ? title : undefined }));
    };
    add("head", "branches", "git-branch", (r) => (r.current ? `${r.commit} (current)` : r.commit));
    add("remote", "remote branches", "cloud", (r) => `Remote branch at ${r.commit}`);
    add("tag", "tags", "tag", (r) => `Tag at ${r.commit}`);
    return result;
  });
  return quickInput.pick(items, { placeholder, matchOnDescription: true, keepOrder: true });
}

function branchNameRules(value: string): string | undefined {
  const name = value.trim();
  if (!name) return "Please provide a new branch name";
  if (/[~^:?*[\\\s]|\.\.|@\{|\/\/|^[/.-]|[/.]$|\.lock$/.test(name)) return `'${name}' is not a valid branch name`;
  return undefined;
}

async function createBranch(from: boolean): Promise<void> {
  const repository = scm.repository.peek();
  if (!repository) return;
  let base: string | undefined;
  if (from) {
    const picked = await pickRef("Select a ref to create the branch from");
    if (!picked?.ref) return;
    base = picked.ref.name;
  }
  const whitespace = settingValue("git.branchWhitespaceChar", "-");
  const entered = await quickInput.input({
    placeholder: "Branch name",
    prompt: "Please provide a new branch name",
    validate: (value) => branchNameRules(value.trim().replace(/\s+/g, whitespace)),
  });
  if (entered === undefined) return;
  const name = entered.trim().replace(/\s+/g, whitespace);
  if (branchNameRules(name)) return;
  await repository.createBranch(name, base);
}

async function checkout(detachedOnly = false): Promise<void> {
  const repository = scm.repository.peek();
  if (!repository) return;
  const picked = await pickRef(detachedOnly ? "Select a ref to checkout in detached mode" : "Select a branch or tag to checkout", { actions: !detachedOnly });
  if (!picked) return;
  if (picked.action === "create") return createBranch(false);
  if (picked.action === "createFrom") return createBranch(true);
  if (picked.action === "detached") return checkout(true);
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

function registerScmCommands(): void {
  const git = (id: string, title: string, run: (repository: Repository, ...args: unknown[]) => unknown) =>
    registerCommand({
      id,
      title,
      category: "Git",
      run: (...args: unknown[]) => {
        const repository = scm.repository.peek();
        if (!repository) {
          if (scm.state.peek() === "noRepo") notifications.info("There is no Git repository in this folder.");
          return;
        }
        return run(repository, ...args);
      },
    });
  registerCommand({ id: "git.refresh", title: "Refresh", category: "Git", run: () => (scm.repository.peek() ? scm.repository.peek()!.refresh().catch(showGitError) : openRepository()) });
  registerCommand({ id: "git.init", title: "Initialize Repository", category: "Git", run: () => initRepository() });
  registerCommand({ id: "git.showOutput", title: "Show Git Output", category: "Git", run: () => showGitLog() });
  git("git.openChange", "Open Changes", async (repository, ...args) => {
    const [resource] = targetResources(repository, args, ["workingTree", "untracked", "index", "merge"]);
    if (resource) await openChange(repository, resource, { preview: false });
    else notifications.info("The file has no changes.");
  });
  git("git.openFile", "Open File", async (repository, ...args) => {
    const [resource] = targetResources(repository, args, ["workingTree", "untracked", "index", "merge"]);
    if (resource) await editors.openFile(repository.abs(resource.rel), { preview: false });
  });
  git("git.stage", "Stage Changes", (repository, ...args) => {
    const resources = targetResources(repository, args, ["workingTree", "untracked", "merge"]);
    if (resources.length) return repository.stage(resources.map((r) => r.rel));
  });
  git("git.stageAll", "Stage All Changes", (repository) => {
    const g = repository.groups.peek();
    const rels = [...g.workingTree, ...g.untracked, ...g.merge].map((r) => r.rel);
    if (rels.length) return repository.stage(rels);
  });
  git("git.stageAllTracked", "Stage All Tracked Changes", (repository) => {
    const rels = repository.groups.peek().workingTree.filter((r) => r.type !== "UNTRACKED").map((r) => r.rel);
    if (rels.length) return repository.stage(rels);
  });
  git("git.stageAllUntracked", "Stage All Untracked Changes", (repository) => {
    const g = repository.groups.peek();
    const rels = [...g.workingTree, ...g.untracked].filter((r) => r.type === "UNTRACKED").map((r) => r.rel);
    if (rels.length) return repository.stage(rels);
  });
  git("git.stageAllMerge", "Stage All Merge Changes", (repository) => {
    const rels = repository.groups.peek().merge.map((r) => r.rel);
    if (rels.length) return repository.stage(rels);
  });
  git("git.unstage", "Unstage Changes", (repository, ...args) => {
    const resources = targetResources(repository, args, ["index"]);
    if (resources.length) return repository.unstage(resources.map((r) => r.rel));
  });
  git("git.unstageAll", "Unstage All Changes", (repository) => {
    const rels = repository.groups.peek().index.map((r) => r.rel);
    if (rels.length) return repository.unstage(rels);
  });
  git("git.clean", "Discard Changes", (repository, ...args) => discard(repository, targetResources(repository, args, ["workingTree", "untracked"])));
  git("git.cleanAll", "Discard All Changes", (repository) => {
    const g = repository.groups.peek();
    const resources = [...g.workingTree, ...g.untracked];
    if (!resources.length) return;
    const untracked = resources.filter((r) => r.type === "UNTRACKED").length;
    return discard(
      repository,
      resources,
      `Are you sure you want to discard ALL changes in ${resources.length} file${resources.length === 1 ? "" : "s"}?${untracked ? ` ${untracked} untracked file${untracked === 1 ? "" : "s"} will be moved to the Trash.` : ""}\n\nTracked changes are lost for good.`,
    );
  });
  git("git.cleanAllUntracked", "Discard All Untracked Changes", (repository) => {
    const g = repository.groups.peek();
    const resources = [...g.workingTree, ...g.untracked].filter((r) => r.type === "UNTRACKED");
    if (resources.length) return discard(repository, resources);
  });
  git("git.commit", "Commit", () => commit());
  git("git.commitStaged", "Commit Staged", () => commit({ stagedOnly: true }));
  git("git.commitAll", "Commit All", () => commit({ all: true }));
  git("git.commitAmend", "Commit (Amend)", () => commit({ amend: true }));
  git("git.commitStagedAmend", "Commit Staged (Amend)", () => commit({ amend: true }));
  git("git.undoCommit", "Undo Last Commit", async (repository) => {
    if (!repository.head.peek().commit) {
      notifications.info("Can't undo because HEAD doesn't point to any commit.");
      return;
    }
    const undone = await repository.undoCommit();
    if (undone !== undefined && !scm.input.peek().trim()) scm.input.value = undone;
  });
  git("git.checkout", "Checkout to...", () => checkout());
  git("git.checkoutDetached", "Checkout to (Detached)...", () => checkout(true));
  git("git.branch", "Create Branch...", () => createBranch(false));
  git("git.branchFrom", "Create Branch From...", () => createBranch(true));
  registerCommand({
    id: "scm.acceptInput",
    title: "Commit",
    category: "Source Control",
    f1: false,
    run: () => commit(),
  });
}

function startBranchStatus(): void {
  effect(() => {
    const repository = scm.repository.value;
    if (!repository) {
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
    const sync = head.upstream && (head.ahead || head.behind) ? ` ${head.behind}↓ ${head.ahead}↑` : "";
    setStatusbarItem({
      id: "status.scm.branch",
      text: `$(${icon}) ${label}${sync}`,
      tooltip: `${repository.name} (Git) - ${head.branch ?? "detached"}${head.upstream ? ` → ${head.upstream}` : ""}, Checkout Branch/Tag...`,
      command: "git.checkout",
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
  effect(() => provider.set(scm.repository.value ? "git" : undefined));
  registerViewContainer({
    id: SCM_ID,
    title: "Source Control",
    icon: "source-control",
    order: 2,
    render: () => <ScmView />,
    actions: () => <ScmActions />,
    badge: () => scm.repository.value?.count.value ?? 0,
  });
  registerScmCommands();
  startScmService();
  startQuickDiff();
  startBranchStatus();
}

