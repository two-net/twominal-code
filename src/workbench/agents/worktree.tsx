// A worktree for a thread (SRS AP-7): choosing it, bringing its changes back
// to the working copy, and removing it. `agent-host/worktrees.ts` does the work.

import { effect, untracked } from "@preact/signals";
import { message } from "@tauri-apps/plugin-dialog";
import type { AgentSession } from "../../agent-host/session";
import { addWorktree, mergeBack, nameProblem, removeWorktree, unmergedIn, worktreeNames, type Unmerged, type Worktree } from "../../agent-host/worktrees";
import { list, plural, t } from "../../base/l10n";
import { basename, isEqualOrParent } from "../../base/paths";
import { textFiles } from "../../editor-core/textFiles";
import { errorMessage, gitMergeAbort, watch } from "../../platform/ipc";
import { executeCommand } from "../commands";
import { configuration } from "../config/configuration";
import { unsaved as allUnsaved } from "../editor/documents";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { product } from "../product";
import { quickInput } from "../quickinput/quickinput";
import { showGitError } from "../scm/repository";
import { repositoryFor, scheduleRefresh, scm } from "../scm/scmService";
import { createTerminal } from "../terminal/terminalService";
import { Codicon } from "../ui/labels";
import { tildify } from "../ui/paths";
import { agentHost, closeThread, confirm, shownThread } from "./agentsService";
import { isParticipant } from "./participants";

const works = (thread: AgentSession) => ["starting", "busy", "permission"].includes(thread.status.peek());

/** Git and the worktree of a thread; says so if there is none. */
function partsOf(thread: AgentSession): { git: string; worktree: Worktree } | undefined {
  const worktree = thread.worktree.peek();
  const git = scm.git.peek()?.path;
  if (worktree && git) return { git, worktree };
  notifications.info(worktree ? t("Git was not found.") : t("This thread works in the working copy itself."));
  return undefined;
}

/** One at a time: Git locks the repository. */
let working = false;
async function doing<T>(what: string, work: () => Promise<T>): Promise<T | undefined> {
  if (working) return undefined;
  working = true;
  const done = notifications.status(what);
  try {
    return await work();
  } catch (error) {
    showGitError(error);
    return undefined;
  } finally {
    working = false;
    done();
    scheduleRefresh(0);
  }
}

// ---- Choosing ----

export async function useNewWorktree(thread: AgentSession): Promise<void> {
  const repository = repositoryFor(thread.home);
  if (!repository || thread.worktree.peek()) return;
  if (isParticipant(thread.agentId)) return void notifications.info(t("{0} belongs to an extension, which works in the folders of this window. It cannot have a worktree.", thread.agentName));
  const { git, root } = repository;
  const names = await doing(t("Looking for a free name…"), () => worktreeNames(git, root));
  if (!names) return;
  const name = await quickInput.input({
    prompt: t("Name of the worktree and its branch. It begins as the last commit, without changes that are not committed"),
    value: names.free,
    validate: (value) => nameProblem(value.trim(), names.taken),
  });
  if (name === undefined) return;
  const worktree = await doing(t("Making the worktree…"), () => addWorktree(git, root, name.trim()));
  if (worktree) await thread.moveTo(worktree);
}

/** Back to the working copy, before anything was done in the worktree. */
async function leaveUnused(thread: AgentSession): Promise<void> {
  const parts = partsOf(thread);
  if (!parts) return;
  await thread.rest();
  const removed = await doing(t("Removing the worktree…"), async () => {
    const left = await unmergedIn(parts.git, parts.worktree);
    if (left.files || left.commits) throw new Error(t("The worktree is not empty: {0}.", lossText(left)));
    await removeWorktree(parts.git, parts.worktree);
    return true;
  });
  await (removed ? thread.moveTo(undefined) : thread.start());
}

/** Where a new thread is to work. Once something is said, it stays there. */
export function PlaceChoice({ thread }: { thread: AgentSession }) {
  void scm.repositories.value;
  const worktree = thread.worktree.value;
  const repository = repositoryFor(thread.home);
  if ((!repository && !worktree) || isParticipant(thread.agentId)) return null;
  const choice = (chosen: boolean, icon: string, label: string, description: string, choose: () => void) => (
    <button class={`agent-place${chosen ? " checked" : ""}`} aria-pressed={chosen} onClick={() => !chosen && choose()}>
      <Codicon name={chosen ? "pass-filled" : "circle-large-outline"} />
      <span>
        <span class="agent-place-name">
          <Codicon name={icon} /> {label}
        </span>
        <span class="agent-place-description">{description}</span>
      </span>
    </button>
  );
  return (
    <div class="agent-places" role="group" aria-label={t("Where this thread works")}>
      {choice(!worktree, "folder", t("Working copy"), t("Changes the files you have open here."), () => void leaveUnused(thread))}
      {choice(
        !!worktree,
        "git-branch",
        worktree ? t("Worktree {0}", worktree.branch) : t("New worktree…"),
        worktree ? tildify(worktree.path) : t("A copy and a branch of its own, from the last commit. What is not committed is not in it. You merge it back, or discard it."),
        () => void useNewWorktree(thread),
      )}
    </div>
  );
}

export function WorktreeBadge({ thread }: { thread: AgentSession }) {
  const worktree = thread.worktree.value;
  if (!worktree) return null;
  return (
    <span class="agent-worktree-badge" title={t("Works in the worktree {0}", tildify(worktree.path))}>
      {" · "}
      <Codicon name="git-branch" /> {worktree.branch}
    </span>
  );
}

// ---- Bringing back ----

const unsavedIn = (folder: string) => allUnsaved.peek().filter((file) => file.path !== undefined && isEqualOrParent(file.path, folder));

export async function mergeWorktree(thread: AgentSession): Promise<void> {
  const parts = partsOf(thread);
  if (!parts) return;
  const { git, worktree } = parts;
  if (works(thread)) return void notifications.info(t("{0} is still working. Wait until it is done, or stop it, before you merge.", thread.agentName));
  const unsaved = unsavedIn(worktree.path);
  if (unsaved.length) return void notifications.info(unsaved.length === 1 ? t("Save {0} in the worktree first.", basename(unsaved[0].path!)) : t("Save your files in the worktree first."));
  const left = await doing(t("Looking at the worktree…"), () => unmergedIn(git, worktree));
  if (!left) return;
  if (!left.files && !left.commits) return void notifications.info(t("There is nothing to merge from “{0}”.", worktree.branch));

  const repository = repositoryFor(worktree.repository);
  const target = repository?.head.peek().branch;
  const title = thread.title.peek() || t("Changes by {0}", thread.agentName);
  const first = left.files ? `${plural(left.files, "Commits 1 file in the worktree as “{1}” first.", "Commits {0} files in the worktree as “{1}” first.", title)} ` : "";
  const picked = await quickInput.pick(
    [
      { label: target ? t("Merge Into {0}", target) : t("Merge Into the Working Copy"), detail: `${first}${t("Keeps the commits of “{0}”.", worktree.branch)}`, icon: "git-merge", squash: false },
      { label: t("Bring Over Without a Commit"), detail: `${first}${t("Stages all changes in the working copy, for you to commit.")}`, icon: "git-stash-apply", squash: true },
    ],
    { placeholder: target ? t("Bring {0} from “{1}” back into “{2}”", lossText(left), worktree.branch, target) : t("Bring {0} from “{1}” back into the working copy", lossText(left), worktree.branch), keepOrder: true },
  );
  if (!picked) return;
  const result = await doing(t("Merging…"), () => mergeBack(git, worktree, title, picked.squash));
  if (!result) return;
  const { conflicts, merged } = result;
  if (conflicts.length) {
    const answer = await message(
      `${plural(conflicts.length, "1 file has changes in the same lines here and in “{1}”:", "{0} files have changes in the same lines here and in “{1}”:", worktree.branch)}\n\n${conflicts.slice(0, 10).join("\n")}${conflicts.length > 10 ? "\n…" : ""}\n\n${t("Resolve the conflicts in the working copy, or abort the merge to have everything as it was.")}`,
      { title: product.name, kind: "warning", buttons: { ok: t("Resolve Conflicts"), cancel: t("Abort the Merge") } },
    );
    if (answer === t("Resolve Conflicts") || answer === "Ok") return void executeCommand("workbench.view.scm");
    return void (await doing(t("Going back…"), () => gitMergeAbort(git, worktree.repository)));
  }
  thread.mergedBack(merged);
  notifications.info(picked.squash ? t("The changes of “{0}” are staged in the working copy.", worktree.branch) : target ? t("“{0}” was merged into “{1}”.", worktree.branch, target) : t("“{0}” was merged into the working copy.", worktree.branch), {
    actions: [{ label: t("Remove Worktree"), run: () => discardWorktree(thread) }],
  });
}

// ---- Removing ----

function lossText({ files, commits }: Unmerged): string {
  return list([...(files ? [plural(files, "1 file with changes that are not committed", "{0} files with changes that are not committed")] : []), ...(commits ? [plural(commits, "1 commit", "{0} commits")] : [])]);
}

export async function discardWorktree(thread: AgentSession): Promise<void> {
  const parts = partsOf(thread);
  if (!parts) return;
  const { git, worktree } = parts;
  const left = await doing(t("Looking at the worktree…"), () => unmergedIn(git, worktree));
  if (!left) return;
  const loss = lossText(left);
  const text = loss ? t("It has {0} that were not merged back. They will be lost.", loss) : t("Nothing in it is missing in the working copy.");
  const busy = works(thread) ? ` ${t("{0} is still working and will be stopped.", thread.agentName)}` : "";
  if (!(await confirm(`${t("Remove the worktree and the branch “{0}”?", worktree.branch)}\n\n${text}${busy}\n\n${t("This cannot be undone. The thread stays.")}`, "Remove", loss ? "warning" : "info"))) return;
  await remove(thread, git, worktree);
}

async function remove(thread: AgentSession, git: string, worktree: Worktree): Promise<boolean> {
  await thread.rest();
  const removed = await doing(t("Removing the worktree…"), () => removeWorktree(git, worktree).then(() => true));
  if (removed) await thread.worktreeRemoved();
  return !!removed;
}

/** Nothing was said in it, and it has no worktree, so there is nothing to lose. */
export const isEmpty = (thread: AgentSession) => thread.loaded.peek() && !thread.imported && !thread.worktree.peek() && !thread.transcript.items.some((item) => item.entry.peek().type === "user");

export async function deleteThread(thread: AgentSession): Promise<void> {
  const text = `${t("Delete the thread “{0}”?", thread.title.peek() || t("New Thread"))}${works(thread) ? ` ${t("{0} is still working and will be stopped.", thread.agentName)}` : ""}\n\n${t("Its transcript is deleted from this computer. What the agent itself keeps is not.")}`;
  if (!isEmpty(thread) && !(await mayDelete(thread, text))) return;
  closeThread(thread);
  await agentHost().delete(thread).catch((error) => notifications.error(t("Cannot delete the thread: {0}", errorMessage(error))));
}

/** Asks, also what is to happen to its worktree. False if the thread is to stay. */
async function mayDelete(thread: AgentSession, text: string): Promise<boolean> {
  const worktree = thread.worktree.peek();
  const git = scm.git.peek()?.path;
  if (!worktree || !git) return confirm(text, "Delete");
  const left = await doing(t("Looking at the worktree…"), () => unmergedIn(git, worktree));
  if (!left) return false;
  const loss = lossText(left);
  const answer = await message(`${text}\n\n${loss ? t("Its worktree “{0}” has {1} that were not merged back, which would be lost with it.", worktree.branch, loss) : t("Its worktree “{0}” has nothing that is missing in the working copy.", worktree.branch)}`, {
    title: product.name,
    kind: "warning",
    buttons: { yes: t("Delete Both"), no: t("Keep the Worktree"), cancel: t("Cancel") },
  });
  if (answer === t("Keep the Worktree") || answer === "No") return true;
  if (answer !== t("Delete Both") && answer !== "Yes") return false;
  return remove(thread, git, worktree);
}

export function openWorktreeTerminal(thread: AgentSession): void {
  const worktree = thread.worktree.peek();
  if (worktree) void createTerminal({ folder: thread.folder }).catch((error) => notifications.error(errorMessage(error)));
}

// ---- Changes on disk ----

/** Watches the worktrees that matter now: they are not in the workspace's folders. */
export function watchWorktrees(): void {
  const watched = new Map<string, () => void>();
  effect(() => {
    const wanted = new Set<string>();
    const { threads, harness } = agentHost();
    for (const thread of threads.value) {
      const worktree = thread.worktree.value;
      const matters = worktree && (thread === shownThread.value || harness.lanes.value.some((lane) => lane.thread === thread) || !["stopped", "error"].includes(thread.status.value) || thread.transcript.changes.files.value.length > 0);
      if (matters) wanted.add(worktree.path);
    }
    untracked(() => {
      for (const [path, stop] of watched) {
        if (wanted.has(path)) continue;
        watched.delete(path);
        stop();
      }
      for (const path of wanted) {
        if (watched.has(path)) continue;
        let stopped = false;
        let stop: (() => void) | undefined;
        watched.set(path, () => {
          stopped = true;
          stop?.();
        });
        const excluded = Object.entries(configuration.get<Record<string, boolean>>("files.watcherExclude") ?? {}).flatMap(([glob, on]) => (on ? [glob] : []));
        watch(path, excluded, (changes) => {
          textFiles.diskChanged(changes);
          agentHost().filesChanged(changes.map((change) => change.path));
        }).then(
          (end) => (stopped ? end() : (stop = end)),
          (error) => mainLog.error(`Cannot watch ${path}: ${errorMessage(error)}`),
        );
      }
    });
  });
}
