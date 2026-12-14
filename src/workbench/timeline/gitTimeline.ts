// Git in the Timeline view: the commits that changed a file, also under its
// earlier names, with what is not committed yet above them.

import { effect } from "@preact/signals";
import { t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { stat, type GitFileCommit } from "../../platform/ipc";
import { settingValue } from "../config/settingValue";
import { editors } from "../editor/editors";
import { openDiff } from "../editor/openCommands";
import { gitUri, NOTHING } from "../scm/gitTexts";
import type { Repository } from "../scm/repository";
import { repositoryFor, scm } from "../scm/scmService";
import { addTimelineSource, sourceChanged, target, type SourceItem, type TimelineSource } from "./timeline";

/** The name that VS Code's Git has, as extensions ask for it. */
export const GIT_SOURCE = "git-history";

const timeOf = (commit: GitFileCommit) => (settingValue<string>("git.timeline.date", "committed") === "authored" ? commit.authored : commit.committed);

/** A commit in a folder changes several files, and here each item is about one. */
const isFolder = (path: string): Promise<boolean> => stat(path).then(({ kind }) => kind === "directory", () => false);

const source: TimelineSource = {
  id: GIT_SOURCE,
  label: t("Git History"),
  schemes: ["file"],
  read: async (uri, { cursor, limit }) => {
    const repository = uri && repositoryFor(uri.fsPath);
    const rel = repository?.rel(uri!.fsPath);
    if (!repository || !rel || (await isFolder(uri!.fsPath))) return undefined;
    const start = Number(cursor ?? 0);
    const end = start + limit;
    // One more than is shown tells whether there are older ones.
    const commits = await repository.history(rel, end + 1);
    const groups = repository.groups.peek();
    const changes = !start && settingValue<boolean>("git.timeline.showUncommitted", true) ? [...groups.merge, ...groups.workingTree, ...groups.untracked, ...groups.index].filter((one) => one.rel === rel) : [];
    return {
      items: [
        ...changes.map((change): SourceItem => ({ id: `change:${change.group}`, kind: "change", time: Infinity, repository, change })),
        ...commits.slice(start, end).map((commit): SourceItem => ({ id: commit.hash, kind: "commit", time: timeOf(commit), repository, commit })),
      ],
      cursor: commits.length > end ? String(end) : undefined,
    };
  },
};

export const hashOf = ({ hash }: GitFileCommit): string => hash.slice(0, 7);
export const titleOf = ({ message }: GitFileCommit): string => message.split("\n")[0] || t("(no message)");

export interface OpenWhere {
  preview?: boolean;
  preserveFocus?: boolean;
}

/** The file as it is after a commit. */
export const textAt = (repository: Repository, commit: GitFileCommit): monaco.Uri => gitUri(repository.abs(commit.path), commit.deleted ? NOTHING : commit.hash);

/** What a commit changed in the file. */
export async function openCommit(repository: Repository, commit: GitFileCommit, where: OpenWhere = {}): Promise<void> {
  const { parent, before, path, deleted } = commit;
  const left = parent && before !== null ? gitUri(repository.abs(before), parent) : gitUri(repository.abs(path), NOTHING);
  await openDiff(left, textAt(repository, commit), `${basename(path)} (${hashOf(commit)}${deleted ? ", deleted" : before === null ? ", added" : ""})`, where);
}

/** What has changed in a file since a commit. */
export async function compareWithFile(repository: Repository, commit: GitFileCommit, file: monaco.Uri): Promise<void> {
  const name = basename(file.path);
  await openDiff(textAt(repository, commit), file, `${name} (${hashOf(commit)}) ↔ ${name}`);
}

export async function openAt(repository: Repository, commit: GitFileCommit): Promise<void> {
  await editors.openResource(gitUri(repository.abs(commit.path), commit.hash), { preview: false });
}

export function startGitTimeline(): void {
  let registered: { dispose(): void } | undefined;
  let subscriptions: { dispose(): void }[] = [];
  effect(() => {
    const repositories = scm.repositories.value;
    // Without one there is nothing that it could know.
    if (repositories.length) registered ??= addTimelineSource(source);
    else {
      registered?.dispose();
      registered = undefined;
    }
    for (const one of subscriptions) one.dispose();
    subscriptions = repositories.map((repository) => {
      let last = "";
      return repository.onDidRefresh(() => {
        const uri = target.peek();
        const rel = uri && repository.rel(uri.fsPath);
        if (!rel) return;
        // Most changes of the status are about other files.
        const key = `${uri.fsPath}|${repository.statusKey(rel)}`;
        if (key === last) return;
        last = key;
        sourceChanged(source);
      });
    });
    if (registered) sourceChanged(source);
  });
}
