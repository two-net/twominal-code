// Updates of the app itself (SRS UPD-1), as in VS Code: `update.mode` says
// when to look, the Rust side downloads and verifies the new version, and
// Restart to Update installs it. The status is the app's: every window shows
// it under the gear of the Manage menu, and tells when it changes.

import { signal } from "@preact/signals";
import type { IContextKey } from "monaco-editor/platform/contextkey/common/contextkey";
import { openUrl } from "@tauri-apps/plugin-opener";
import { t } from "../../base/l10n";
import { errorMessage, onUpdateState, updateCheck, updateRestart, updateState, type UpdateStatus } from "../../platform/ipc";
import { createContextKey } from "../context";
import { executeCommand, registerCommand } from "../commands";
import { registerSettings } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { product } from "../product";
import type { ContextMenuItem } from "../ui/contextMenu";

export const MODE_SETTING = "update.mode";
const MODES = ["none", "manual", "start", "default"] as const;
type Mode = (typeof MODES)[number];
/** As in VS Code: the first look waits until the start is done (PERF-1). */
const AFTER_START = 30_000;
/** Then each window asks every hour. The app asks GitHub at most once a day. */
const HOURLY = 60 * 60 * 1000;
const RELEASES = "https://github.com/two-net/twominal-code/releases";

/** As the last event said. Only events change it: one may come before or after the answer to the same call. */
export const updateStatus = signal<UpdateStatus>({ kind: "disabled" });
/** `updateState` in `when` clauses, as in VS Code. */
let state: IContextKey<string> | undefined;
/** Whether an event came, after which what the window asked at its start is old. */
let heard = false;

/** The user chose Check for Updates, and wants to hear how it ends. */
let asked = false;
/** The notification that shows the download the user asked for. */
let progress: number | undefined;
/** The versions this window told of by itself, so that it does not again. */
const told = new Set<string>();

export function updateMode(): Mode {
  const value = settingValue<unknown>(MODE_SETTING, "default");
  return MODES.find((mode) => mode === value) ?? "default";
}

const releaseNotes = (page: string) => ({ label: t("Release Notes"), run: () => openUrl(page) });

function announce(status: UpdateStatus): void {
  if (status.kind === "ready") {
    notifications.info(t("Restart {0} to update to version {1}.", product.name, status.version), {
      actions: [{ label: t("Update Now"), run: () => executeCommand("update.restart") }, { label: t("Later"), run: () => undefined }, releaseNotes(status.page)],
    });
  } else if (status.kind === "available") {
    notifications.info(t("Version {0} of {1} is available. Install it as you installed this one.", status.version, product.name), {
      actions: [{ label: t("Download Update"), run: () => openUrl(status.page) }, { label: t("Later"), run: () => undefined }, releaseNotes(status.page)],
    });
  }
}

function changed(status: UpdateStatus | undefined): void {
  if (!status) return;
  const before = updateStatus.peek();
  updateStatus.value = status;
  state?.set(status.kind);
  if (progress !== undefined) {
    if (status.kind === "downloading") notifications.update(progress, { progress: status.percent ?? "running" });
    // A late event of the check, or the end of the download.
    else if (status.kind !== "checking") {
      notifications.close(progress);
      progress = undefined;
    }
  }
  if (before.kind === status.kind) return;
  const version = "version" in status ? status.version : undefined;
  if ((status.kind === "ready" || status.kind === "available") && version && (asked || !told.has(version))) {
    told.add(version);
    asked = false;
    announce(status);
  } else if (status.kind === "idle" && asked) {
    asked = false;
    if (!status.error) notifications.info(t("There are currently no updates available."));
    else if (before.kind === "downloading") notifications.error(t("Cannot download the update: {0}", status.error));
    else notifications.error(t("Cannot check for updates: {0}", status.error));
  }
}

/** Check for Updates: what comes of it is told, also when it is nothing. */
export async function checkForUpdates(): Promise<void> {
  const status = updateStatus.peek();
  if (status.kind === "disabled") {
    notifications.info(t("This build of {0} does not update itself.", product.name));
    return;
  }
  if (updateMode() === "none") {
    notifications.info(t("Updates are turned off."), { actions: [{ label: t("Open Settings"), run: () => executeCommand("workbench.action.openSettings", MODE_SETTING) }] });
    return;
  }
  if (status.kind === "ready" || status.kind === "available") {
    announce(status);
    return;
  }
  asked = true;
  try {
    // What it gives only decides what to say, if the events have not said it yet.
    const found = await updateCheck("now");
    if (found.kind === "idle" && asked) {
      asked = false;
      notifications.info(t("There are currently no updates available."));
    } else if (found.kind === "downloading" && asked && progress === undefined) {
      // Unless an event said already how the download ended.
      progress = notifications.info(t("Downloading version {0} of {1}...", found.version, product.name), { progress: found.percent ?? "running" });
    }
  } catch (error) {
    if (!asked) return;
    asked = false;
    notifications.error(t("Cannot check for updates: {0}", errorMessage(error)));
  }
}

/** The update's item in the Manage menu, as in VS Code: none while updates are off. */
export function updateMenu(): ContextMenuItem[] {
  const status = updateStatus.value;
  if (status.kind === "disabled" || updateMode() === "none") return [];
  const items: Record<Exclude<UpdateStatus["kind"], "disabled">, ContextMenuItem> = {
    idle: { label: t("Check for Updates..."), command: "update.checkForUpdate" },
    checking: { label: t("Checking for Updates..."), enabled: false },
    downloading: { label: t("Downloading Update..."), enabled: false },
    available: { label: t("Download Update (1)"), command: "update.downloadNow" },
    ready: { label: t("Restart to Update (1)"), command: "update.restart" },
  };
  return ["-", items[status.kind]];
}

/** Whether the gear has a badge: an update waits for the user. */
export const updateWaits = (): boolean => updateStatus.value.kind === "ready" || updateStatus.value.kind === "available";

export function startUpdates(): void {
  registerSettings([
    {
      key: MODE_SETTING,
      type: "string",
      enum: MODES,
      enumDescriptions: [
        t("Never look for updates."),
        t("Look for updates only when you choose Check for Updates."),
        t("Look for updates when the app starts, and not after that."),
        t("Look for updates when the app starts and once a day. A new version is downloaded, and installed when you restart."),
      ],
      default: "default",
      description: t("Whether {0} looks for new versions of itself on its releases page on GitHub. The request says nothing about you or your work.", product.name),
      scope: "application",
      category: t("Application › Update"),
    },
  ]);
  state = createContextKey("updateState", updateStatus.peek().kind);
  registerCommand({ id: "update.checkForUpdate", title: t("Check for Updates..."), run: checkForUpdates });
  registerCommand({
    id: "update.restart",
    title: t("Restart to Update"),
    precondition: "updateState == ready",
    run: () => updateRestart().catch((error) => notifications.error(t("Cannot install the update: {0}", errorMessage(error)))),
  });
  registerCommand({
    id: "update.downloadNow",
    title: t("Download Update"),
    precondition: "updateState == available",
    run: () => {
      const status = updateStatus.peek();
      if (status.kind === "available") return openUrl(status.page);
    },
  });
  registerCommand({ id: "update.showCurrentReleaseNotes", title: t("Show Release Notes"), run: () => openUrl(`${RELEASES}/tag/v${product.version}`) });
  void onUpdateState((status) => {
    heard = true;
    changed(status);
  });
  // A window that opens later shows where it is, and tells nothing that it did not see.
  void updateState()
    .then((status) => {
      if (heard || !status) return;
      if ("version" in status) told.add(status.version);
      changed(status);
    })
    .catch((error) => mainLog.warn(`Cannot tell where an update is: ${errorMessage(error)}`));
}

/** Looks without being asked, as `update.mode` says. Errors only go to the log. */
function look(first: boolean): void {
  const mode = updateMode();
  if (updateStatus.peek().kind === "disabled" || !(mode === "default" || (mode === "start" && first))) return;
  // The app asks GitHub once for all its windows.
  void updateCheck(mode === "start" ? "start" : "daily").catch((error) => mainLog.warn(`Cannot look for an update: ${errorMessage(error)}`));
}

/** Once the window is up: the first look a while later, then the hourly ones. */
export function afterStartUpdates(): () => void {
  let hourly: ReturnType<typeof setInterval> | undefined;
  const first = setTimeout(() => {
    look(true);
    hourly = setInterval(() => look(false), HOURLY);
  }, AFTER_START);
  return () => {
    clearTimeout(first);
    clearInterval(hourly);
  };
}
