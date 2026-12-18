// Fetch, Pull, Push, Publish Branch and Sync (SRS WB-9), with VS Code's
// questions before them and its words for what they will do.

import { message } from "@tauri-apps/plugin-dialog";
import { plural, t } from "../../base/l10n";
import type { GitHead } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { quickInput } from "../quickinput/quickinput";
import { showGitError, type Repository } from "./repository";

/** What Sync will do, as its button and the status bar say. */
export function syncTooltip(head: GitHead): string {
  const upstream = head.upstream ?? "";
  if (!head.branch || !head.commit || !head.upstream || !(head.ahead || head.behind)) return t("Synchronize Changes");
  if (!head.ahead) return plural(head.behind, "Pull 1 commit from {1}", "Pull {0} commits from {1}", upstream);
  if (!head.behind) return plural(head.ahead, "Push 1 commit to {1}", "Push {0} commits to {1}", upstream);
  return t("Pull {0} and push {1} commits between {2}", head.behind, head.ahead, upstream);
}

function noRemotes(text: string, repository: Repository): boolean {
  if (repository.remotes.peek().length) return false;
  notifications.warn(text);
  return true;
}

export async function fetchChanges(repository: Repository, all: boolean): Promise<void> {
  if (noRemotes(t("This repository has no remotes configured to fetch from."), repository)) return;
  await repository.fetchRemotes(all);
}

export async function pull(repository: Repository, rebase: boolean): Promise<void> {
  if (noRemotes(t("Your repository has no remotes configured to pull from."), repository)) return;
  const head = repository.head.peek();
  if (!head.branch) return void notifications.warn(t("Please check out a branch to pull from a remote."));
  if (!head.upstream) return void notifications.warn(t("The branch '{0}' has no upstream branch to pull from.", head.branch));
  await repository.pull(rebase);
}

export async function publish(repository: Repository): Promise<void> {
  const head = repository.head.peek();
  if (!head.branch) return void notifications.warn(t("Please check out a branch to publish it."));
  const remotes = repository.remotes.peek();
  if (!remotes.length) return void notifications.warn(t("Your repository has no remotes configured to publish to."));
  let remote = remotes[0]!.name;
  if (remotes.length > 1) {
    const picked = await quickInput.pick(
      remotes.map((r) => ({ label: r.name, description: r.pushUrl ?? r.fetchUrl ?? undefined, icon: "cloud" })),
      { placeholder: t('Pick a remote to publish the branch "{0}" to:', head.branch) },
    );
    if (!picked) return;
    remote = picked.label;
  }
  await repository.publish(remote);
}

export async function push(repository: Repository): Promise<void> {
  if (noRemotes(t("Your repository has no remotes configured to push to."), repository)) return;
  const head = repository.head.peek();
  if (!head.branch) return void notifications.warn(t("Please check out a branch to push to a remote."));
  if (!head.upstream) {
    const ok = t("OK");
    const answer = await message(t('The branch "{0}" has no remote branch. Would you like to publish this branch?', head.branch), { title: product.name, kind: "warning", buttons: { ok, cancel: t("Cancel") } });
    if (answer === ok || answer === "Ok") await publish(repository);
    return;
  }
  await repository.push();
}

export async function sync(repository: Repository, rebase: boolean): Promise<void> {
  const head = repository.head.peek();
  if (!head.branch) return void notifications.warn(t("Please check out a branch to push to a remote."));
  if (!head.upstream) return push(repository);
  if (settingValue("git.confirmSync", true, { resource: repository.root })) {
    const [ok, never] = [t("OK"), t("OK, Don't Show Again")];
    const answer = await message(t('This action will pull and push commits from and to "{0}".', head.upstream), {
      title: product.name,
      kind: "warning",
      buttons: { yes: ok, no: never, cancel: t("Cancel") },
    });
    if (answer === never || answer === "No") await configuration.update("git.confirmSync", false, "user").catch(showGitError);
    else if (answer !== ok && answer !== "Yes") return;
  }
  await repository.sync(rebase);
}
