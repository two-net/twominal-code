// The timeline of a file: the commits that changed it, newest first, with
// what is not committed yet above them.

import { effect, signal, untracked } from "@preact/signals";
import { basename } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { errorMessage, type GitFileCommit } from "../../platform/ipc";
import { settingValue } from "../config/settingValue";
import { configuration } from "../config/configuration";
import { editors, inputPath } from "../editor/editors";
import { openDiff } from "../editor/openCommands";
import { mainLog } from "../output/output";
import type { GitResource } from "../scm/gitModel";
import { gitUri, NOTHING } from "../scm/gitTexts";
import type { Repository } from "../scm/repository";
import { openChange, repositoryFor, scm } from "../scm/scmService";
import { TreeModel } from "../ui/treeModel";
import { shownPanes } from "../views/paneRegistry";

export const VIEW = "timeline";

export type TimelineItem =
  | { id: string; kind: "commit"; commit: GitFileCommit }
  | { id: string; kind: "change"; change: GitResource }
  /** Reads older ones. */
  | { id: string; kind: "more" };

interface Timeline {
  path: string;
  repository: Repository;
  items: readonly TimelineItem[];
}

/** What the view shows, or why it shows nothing. */
export const timeline = signal<Timeline | undefined>(undefined);
export const reading = signal(0);
/** Whether another file in the editor gets its timeline shown, or the one that is there stays. */
export const following = signal(true);
/** The file that it is for. */
export const target = signal<string | undefined>(undefined);

const pageSize = () => Math.max(1, settingValue<number>("timeline.pageSize", 50));
let limit = 0;

export const model = new TreeModel<TimelineItem>({ children: async (parent) => (parent ? [] : (timeline.peek()?.items ?? [])), idOf: ({ id }) => id, stateOf: () => "leaf" });

/** Counts the readings, as only the last one's answer is used. */
let turn = 0;
async function read(): Promise<void> {
  const path = target.peek();
  const own = ++turn;
  const repository = path === undefined ? undefined : repositoryFor(path);
  const rel = path === undefined ? undefined : repository?.rel(path);
  let next: Timeline | undefined;
  if (path !== undefined && repository && rel) {
    reading.value++;
    try {
      // One more than is shown tells whether there are older ones.
      const commits = await repository.history(rel, limit + 1);
      const groups = repository.groups.peek();
      const changes = settingValue<boolean>("git.timeline.showUncommitted", true) ? [...groups.merge, ...groups.workingTree, ...groups.untracked, ...groups.index].filter((one) => one.rel === rel) : [];
      const items: TimelineItem[] = changes.map((change) => ({ id: `change:${change.group}`, kind: "change", change }));
      items.push(...commits.slice(0, limit).map((commit): TimelineItem => ({ id: commit.hash, kind: "commit", commit })));
      if (commits.length > limit) items.push({ id: "more", kind: "more" });
      next = { path, repository, items };
    } catch (error) {
      mainLog.warn(`Cannot read the history of ${path}: ${errorMessage(error)}`);
    } finally {
      reading.value--;
    }
  }
  if (own !== turn) return;
  timeline.value = next;
  await model.refresh();
}

export const refresh = (): Promise<void> => read();

/** Reads older commits, and goes to the first of them. */
async function readMore(): Promise<void> {
  const shown = timeline.peek()?.items.length ?? 0;
  limit += pageSize();
  await read();
  model.focus(model.rows()[shown - 1]);
}

/** Shows the timeline of a file, also while another one is in the editor. */
export function showTimeline(path: string): void {
  following.value = path === activePath();
  target.value = path;
}

const activePath = (): string | undefined => {
  const input = editors.activeEntry.value?.input;
  return input && inputPath(input);
};

export const hashOf = ({ hash }: GitFileCommit): string => hash.slice(0, 7);
export const titleOf = ({ message }: GitFileCommit): string => message.split("\n")[0] || "(no message)";

export interface OpenWhere {
  preview?: boolean;
  preserveFocus?: boolean;
}

/** What a commit changed in the file. */
export async function openCommit({ repository }: Timeline, commit: GitFileCommit, where: OpenWhere = {}): Promise<void> {
  const { parent, before, path, hash, deleted } = commit;
  const left = parent && before !== null ? gitUri(repository.abs(before), parent) : gitUri(repository.abs(path), NOTHING);
  const right = gitUri(repository.abs(path), deleted ? NOTHING : hash);
  await openDiff(left, right, `${basename(path)} (${hashOf(commit)}${deleted ? ", deleted" : before === null ? ", added" : ""})`, where);
}

/** What has changed since a commit. */
export async function compareWithFile({ repository, path }: Timeline, commit: GitFileCommit): Promise<void> {
  await openDiff(gitUri(repository.abs(commit.path), commit.deleted ? NOTHING : commit.hash), monaco.Uri.file(path), `${basename(path)} (${hashOf(commit)}) ↔ ${basename(path)}`);
}

export async function openAt({ repository }: Timeline, commit: GitFileCommit): Promise<void> {
  await editors.openResource(gitUri(repository.abs(commit.path), commit.hash), { preview: false });
}

export async function openItem(item: TimelineItem, where: OpenWhere): Promise<void> {
  const now = timeline.peek();
  if (!now) return;
  if (item.kind === "more") await readMore();
  else if (item.kind === "change") await openChange(now.repository, item.change, where);
  else await openCommit(now, item.commit, where);
}

export function followTimeline(): void {
  effect(() => {
    const path = activePath();
    // A page that is no file leaves what is there.
    if (following.value && path !== undefined) target.value = path;
  });
  // Only what is on the screen is read.
  effect(() => {
    void [target.value, configuration.version.value];
    if (!shownPanes.value.has(VIEW)) return;
    limit = untracked(pageSize);
    void untracked(read);
  });
  let subscriptions: { dispose(): void }[] = [];
  effect(() => {
    for (const one of subscriptions) one.dispose();
    subscriptions = scm.repositories.value.map((repository) => {
      let last = "";
      return repository.onDidRefresh(() => {
        const path = target.peek();
        const rel = path === undefined ? undefined : repository.rel(path);
        if (!rel || !shownPanes.peek().has(VIEW)) return;
        // Most changes of the status are about other files.
        const key = `${path}|${repository.statusKey(rel)}`;
        if (key === last) return;
        last = key;
        void read();
      });
    });
    if (untracked(() => shownPanes.value.has(VIEW))) void untracked(read);
  });
}
