// Ignore files (SRS §4.5): "Add to .gitignore", and an Explorer without the
// files that Git ignores. What is ignored is what Git says, so all of its
// rules count: nested files, the user's own, and that tracked files never are.

import { effect, untracked } from "@preact/signals";
import { plural, t } from "../../base/l10n";
import { textFiles } from "../../editor-core/textFiles";
import { currentText, replaceFileText } from "../../editor-core/workspaceEdit";
import { monaco } from "../../editor-core/monaco";
import { errorMessage, stat } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { createContextKey } from "../context";
import { editors } from "../editor/editors";
import { explorer } from "../explorer/explorer";
import { registerMenuItems } from "../menus";
import { notifications } from "../notifications/notifications";
import { withIgnored, isIgnored } from "./gitModel";
import type { Repository } from "./repository";
import { repositoryFor, scm } from "./scmService";

const EXCLUDE = "explorer.excludeGitIgnore";

/** Adds files and folders to the `.gitignore` at the root of their repository, and opens it. */
export async function addToGitignore(paths: readonly string[]): Promise<void> {
  const wanted = new Map<Repository, string[]>();
  for (const path of new Set(paths)) {
    const repository = repositoryFor(path);
    const rel = repository?.rel(path);
    if (repository && rel) wanted.set(repository, [...(wanted.get(repository) ?? []), rel]);
  }
  if (!wanted.size) return void notifications.info(t("Choose files that are in a Git repository."), { source: "Git" });
  for (const [repository, rels] of wanted) {
    const added = rels.filter((rel) => !isIgnored(rel, repository.ignored.peek()));
    const file = repository.abs(".gitignore");
    try {
      if (added.length) {
        // What an editor has unsaved counts, as in VS Code.
        const there = textFiles.get(file) || (await stat(file).catch(() => undefined));
        await replaceFileText(file, withIgnored(there ? await currentText(file) : "", added));
      } else notifications.info(plural(rels.length, "Git ignores '{1}' already.", "Git ignores these files already.", rels[0]), { source: "Git" });
      if (added.length) await editors.openFile(file, { preview: false });
    } catch (err) {
      notifications.error(t("Cannot change .gitignore: {0}", errorMessage(err)));
    }
  }
}

/** `targets` has the files that the command is about if it is given none. */
export function startIgnoreFiles(targets: (args: unknown[]) => readonly string[]): void {
  registerSettings([
    {
      key: EXCLUDE,
      type: "boolean",
      default: false,
      description: t("Controls whether files that Git ignores, such as those in `.gitignore`, are left out of the Explorer. Similar to `files.exclude`. Files that Git tracks are always shown."),
      category: t("Features › Explorer"),
      scope: "resource",
    },
  ]);
  registerCommand({
    id: "git.ignore",
    title: t("Add to .gitignore"),
    category: "Git",
    precondition: "gitOpenRepositoryCount != 0",
    run: (...args: unknown[]) => {
      // The Explorer's menu gives the file, and then all that are selected.
      const given = args.flat().filter((arg) => monaco.Uri.isUri(arg)).map(({ fsPath }) => fsPath);
      return addToGitignore(given.length ? given : targets(args));
    },
  });
  registerMenuItems("explorer/context", [{ command: "git.ignore", when: "gitOpenRepositoryCount != 0 && resourceScheme == file && !explorerResourceIsRoot", group: "7_modification", order: 100 }]);

  const count = createContextKey("gitOpenRepositoryCount", 0);
  effect(() => count.set(scm.repositories.value.length));

  explorer.leaveOut((path) => {
    if (!settingValue(EXCLUDE, false, { resource: path })) return false;
    const repository = repositoryFor(path);
    const rel = repository?.rel(path);
    return !!repository && !!rel && isIgnored(rel, repository.ignored.peek());
  });
  let before = "";
  const refresh = () => void explorer.model?.refreshAll();
  effect(() => {
    // Git says it again after every change to a file.
    const now = scm.repositories.value.map(({ root, ignored }) => [root, ...ignored.value].join("\n")).join("\n\n");
    if (now === before) return;
    before = now;
    if (untracked(() => [undefined, ...scm.repositories.value.map(({ root }) => root)].some((resource) => settingValue(EXCLUDE, false, { resource })))) refresh();
  });
  configuration.onDidChange((e) => e.affects(EXCLUDE) && refresh());
}
