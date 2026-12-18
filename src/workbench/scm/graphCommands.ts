// The commands of the Graph view and of its commits, with VS Code's ids. A
// command of a commit that is given none acts on the row with the focus.

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { t } from "../../base/l10n";
import { registerCommand } from "../commands";
import { notifications } from "../notifications/notifications";
import { graphFocusedCommit, isCommitArgument, pickGraphBranches, pickGraphRepository, refreshGraph, revealCurrentCommit, type CommitArgument } from "./GraphView";
import { scm } from "./scmService";

export { isCommitArgument };

function commitOf(arg: unknown): CommitArgument | undefined {
  const commit = isCommitArgument(arg) ? arg : graphFocusedCommit();
  if (!commit) notifications.info(t("Choose a commit in the Graph view first."));
  return commit;
}

export function registerGraphCommands(): void {
  const category = t("Source Control Graph");
  registerCommand({ id: "workbench.scm.action.graph.pickRepository", title: t("Repository Picker"), category, run: () => pickGraphRepository() });
  registerCommand({ id: "workbench.scm.action.graph.pickHistoryItemRefs", title: t("History Item Reference Picker"), category, run: () => pickGraphBranches() });
  registerCommand({ id: "workbench.scm.action.graph.revealCurrentHistoryItem", title: t("Go to Current History Item"), category, run: () => revealCurrentCommit() });
  registerCommand({ id: "workbench.scm.action.graph.refresh", title: t("Refresh"), category, run: () => refreshGraph() });
  registerCommand({
    id: "git.graph.checkoutDetached",
    title: t("Checkout (Detached)"),
    category: "Git",
    run: async (arg?: unknown) => {
      const commit = commitOf(arg);
      const repository = commit && scm.repositories.peek().find((r) => r.root === commit.root);
      if (repository) await repository.checkout(commit.hash, { detach: true });
    },
  });
  registerCommand({
    id: "git.copyCommitId",
    title: t("Copy Commit ID"),
    category: "Git",
    run: async (arg?: unknown) => {
      const commit = commitOf(arg);
      if (commit) await writeText(commit.hash);
    },
  });
  registerCommand({
    id: "git.copyCommitMessage",
    title: t("Copy Commit Message"),
    category: "Git",
    run: async (arg?: unknown) => {
      const commit = commitOf(arg);
      if (commit) await writeText(commit.message);
    },
  });
}
