// Workspace commands (SRS WB-3), with VS Code's ids: open a `.code-workspace`
// file, add and remove folders (a folder window becomes an untitled
// workspace), Save Workspace As, and open its configuration file.

import { message, open, save } from "@tauri-apps/plugin-dialog";
import { t } from "../../base/l10n";
import { basename, dirname, join } from "../../base/paths";
import { deletePath, openPaths, readTextFile, recentAdd, setWindowFolder, writeTextFile } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { dialogFolder } from "../editor/editorActions";
import { editors } from "../editor/editors";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { flushSession, registerLeaveParticipant, type LeaveParticipant } from "../session/session";
import { isUntitledWorkspace, updateWorkspaceFile, workbenchState, workspaceFile, workspaceFolders } from "../workspace";
import { pickWorkspaceFolder } from "../workspacePicker";
import { addFolders, newWorkspaceText, removeFolders, rewriteForNewLocation, WORKSPACE_EXTENSION } from "../workspaceFile";

const FILTERS = [{ name: t("Code Workspace"), extensions: [WORKSPACE_EXTENSION] }];

/** The folder in the app's data folder by which the Rust side knows an untitled workspace. It is a name on the disk, the same in every language. */
const UNTITLED_WORKSPACES = "Workspaces";

/** A new file for an untitled workspace, in the app's data folder. */
function untitledWorkspacePath(): string {
  const id = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  return join(product.paths.dataDir, UNTITLED_WORKSPACES, id, `workspace.${WORKSPACE_EXTENSION}`);
}

/** Switches this window to `file`, keeping its editors, layout and unsaved changes. */
async function enterWorkspace(file: string): Promise<boolean> {
  await flushSession();
  const result = await setWindowFolder(file, true);
  if (result === "reload") location.reload();
  return result === "reload";
}

export async function addFoldersToWorkspace(paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return;
  if (workbenchState() === "workspace") {
    await updateWorkspaceFile((text, file) => addFolders(text, file, paths, isUntitledWorkspace()));
    return;
  }
  // A folder (or empty) window becomes an untitled workspace with its folder first.
  const folders = [...workspaceFolders.peek().map((f) => f.path), ...paths.filter((p) => !workspaceFolders.peek().some((f) => f.path === p))];
  const file = untitledWorkspacePath();
  await writeTextFile(file, newWorkspaceText(folders, file, true), { mkdirp: true });
  await enterWorkspace(file);
}

export async function removeFoldersFromWorkspace(paths: readonly string[]): Promise<void> {
  if (workbenchState() !== "workspace" || paths.length === 0) return;
  await updateWorkspaceFile((text, file) => removeFolders(text, file, paths));
}

export async function saveWorkspaceAs(target: string): Promise<void> {
  const current = workspaceFile();
  if (target === current) return;
  let text: string;
  if (current) {
    text = rewriteForNewLocation((await readTextFile(current).catch(() => null)) ?? "", current, target);
  } else {
    text = newWorkspaceText(
      workspaceFolders.peek().map((f) => f.path),
      target,
      false,
    );
  }
  try {
    await writeTextFile(target, text, { mkdirp: true });
  } catch (err) {
    notifications.error(t("Unable to save workspace '{0}': {1}", basename(target), err instanceof Error ? err.message : String(err)));
    return;
  }
  const untitled = isUntitledWorkspace() ? current : undefined;
  if ((await enterWorkspace(target)) && untitled) {
    // The untitled workspace was the window's own; the saved one replaces it.
    await deletePath(dirname(untitled), false).catch(() => undefined);
  }
}

/** Where to save the workspace, from the save dialog. */
async function pickSaveTarget(): Promise<string | undefined> {
  const current = workspaceFile();
  const name = current && !isUntitledWorkspace() ? basename(current) : `${t("{0} (workspace)", workspaceFolders.peek()[0]?.name ?? t("workspace"))}.${WORKSPACE_EXTENSION}`;
  const folder = current && !isUntitledWorkspace() ? dirname(current) : (dialogFolder() ?? product.paths.homeDir ?? "");
  const target = await save({ title: t("Save Workspace"), defaultPath: join(folder, name), filters: FILTERS });
  if (!target) return undefined;
  return target.endsWith(`.${WORKSPACE_EXTENSION}`) ? target : `${target}.${WORKSPACE_EXTENSION}`;
}

/**
 * Leaving an untitled workspace (closing the window, or opening another
 * folder in it) asks to save it to a file; either way the untitled one goes.
 */
const untitledWorkspaceParticipant: LeaveParticipant = {
  async confirm(reason) {
    const current = workspaceFile();
    // Quitting keeps it: it opens again with the app.
    if (reason === "quit" || !current || !isUntitledWorkspace()) return async () => undefined;
    const answer = await message(t("Do you want to save your workspace configuration as a file?\n\nSave it if you plan to open it again."), {
      title: product.name,
      kind: "warning",
      buttons: { yes: t("Save"), no: "Don't Save", cancel: t("Cancel") },
    });
    if (answer === t("Cancel") || answer === "Cancel") return false;
    let target: string | undefined;
    if (answer === t("Save") || answer === "Yes") {
      target = await pickSaveTarget();
      if (!target) return false;
    }
    return async () => {
      if (target) {
        const text = rewriteForNewLocation((await readTextFile(current).catch(() => null)) ?? "", current, target);
        try {
          await writeTextFile(target, text, { mkdirp: true });
        } catch (err) {
          notifications.error(t("Unable to save workspace '{0}': {1}", basename(target), err instanceof Error ? err.message : String(err)));
          return;
        }
        // A closing window becomes the saved workspace's, so it is what reopens; it is recent either way.
        if (reason === "close") await setWindowFolder(target, true).catch(() => undefined);
        else await recentAdd(target, "workspace").catch(() => undefined);
      }
      await deletePath(dirname(current), false).catch(() => undefined);
    };
  },
};

export function registerWorkspaceCommands(): void {
  registerLeaveParticipant(untitledWorkspaceParticipant);
  registerCommand({
    id: "workbench.action.openWorkspace",
    title: t("Open Workspace from File..."),
    category: t("File"),
    run: async () => {
      const file = await open({ multiple: false, directory: false, title: t("Open Workspace from File"), filters: FILTERS, defaultPath: dialogFolder() });
      if (typeof file === "string") {
        const { openTargetHere } = await import("./windowContribution");
        await openTargetHere(file);
      }
    },
  });
  registerCommand({
    id: "workbench.action.addRootFolder",
    title: t("Add Folder to Workspace..."),
    category: t("Workspaces"),
    run: async () => {
      const chosen = await open({ directory: true, multiple: true, title: t("Add Folder to Workspace"), defaultPath: dialogFolder() });
      const paths = chosen === null ? [] : Array.isArray(chosen) ? chosen : [chosen];
      await addFoldersToWorkspace(paths);
    },
  });
  registerCommand({
    id: "workbench.action.removeRootFolder",
    title: t("Remove Folder from Workspace..."),
    category: t("Workspaces"),
    precondition: "workbenchState == 'workspace'",
    run: async (arg?: unknown) => {
      const path = typeof arg === "string" ? arg : (await pickWorkspaceFolder(t("Select workspace folder to remove")))?.path;
      if (path) await removeFoldersFromWorkspace([path]);
    },
  });
  registerCommand({
    id: "workbench.action.saveWorkspaceAs",
    title: t("Save Workspace As..."),
    category: t("Workspaces"),
    run: async () => {
      const target = await pickSaveTarget();
      if (target) await saveWorkspaceAs(target);
    },
  });
  registerCommand({
    id: "workbench.action.duplicateWorkspaceInNewWindow",
    title: t("Duplicate As Workspace in New Window"),
    category: t("Workspaces"),
    precondition: "workbenchState != 'empty'",
    run: async () => {
      const file = untitledWorkspacePath();
      await writeTextFile(file, newWorkspaceText(workspaceFolders.peek().map((f) => f.path), file, true), { mkdirp: true });
      await openPaths([file]);
    },
  });
  registerCommand({
    id: "workbench.action.openWorkspaceConfigFile",
    title: t("Open Workspace Configuration File"),
    category: t("Workspaces"),
    precondition: "workbenchState == 'workspace'",
    run: async () => {
      const file = workspaceFile();
      if (file) await editors.openFile(file, { preview: false });
    },
  });
  registerCommand({
    id: "workbench.action.closeFolder",
    title: workbenchState() === "workspace" ? t("Close Workspace") : t("Close Folder"),
    category: t("Workspaces"),
    precondition: "workbenchState != 'empty'",
    run: async () => {
      const { openTargetHere } = await import("./windowContribution");
      await openTargetHere(null);
    },
  });
}
