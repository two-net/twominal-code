// Window commands: new and close window, open a folder (in this window) or
// files (in its editors), Open Recent, Close Folder; and the bridges from
// the native menu and the launcher to this window.

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { t } from "../../base/l10n";
import { isMac, os } from "../../base/os";
import { basename, dirname } from "../../base/paths";
import {
  appQuit,
  closeWindow,
  newWindow,
  openPaths,
  pickOpenPaths,
  recentClear,
  recentList,
  recentRemove,
  setWindowFolder,
  shellCommandInstall,
  shellCommandUninstall,
  stat,
  type Recent,
} from "../../platform/ipc";
import { executeCommand, registerCommand } from "../commands";
import { registerSettings } from "../config/schema";
import { dialogFolder } from "../editor/editorActions";
import { editors } from "../editor/editors";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { ask } from "../ui/ask";
import { tildify } from "../ui/paths";
import { confirmLeaveWorkspace, flushSession } from "../session/session";
import { recentName, startActions } from "../welcome/Welcome";
import { isWorkspaceFile } from "../workspaceFile";
import { registerWorkspaceCommands } from "./workspaceCommands";

registerSettings([
  {
    // Rust reads it before there is a window: see src-tauri/src/splash.rs.
    key: "twominal.splash.enabled",
    type: "boolean",
    default: true,
    description: t("Show a splash screen while Twominal Code starts. If the start fails or takes long, what went wrong is shown either way."),
    scope: "application",
    category: t("Window"),
  },
]);

/** Switches this window to a folder or workspace file (or to none), after asking about unsaved files. */
export async function openTargetHere(path: string | null): Promise<void> {
  if (path && path === product.target?.path) return;
  if (!(await confirmLeaveWorkspace())) return;
  const result = await setWindowFolder(path);
  if (result === "reload") location.reload();
}

async function showAbout(): Promise<void> {
  const facts = t("Version: {0}\nOS: {1}\nWeb view: {2}", product.version, os(), navigator.userAgent);
  if ((await ask(`${product.name}\n\n${facts}`, "info", ["Copy", "OK"])) === 0) await writeText(facts);
}

async function openFiles(paths: readonly string[], allowMissing = false): Promise<void> {
  for (const path of paths) {
    try {
      await editors.openFile(path, { preview: false, allowMissing });
    } catch (err) {
      notifications.error(t("Cannot open '{0}': {1}", basename(path), err instanceof Error ? err.message : String(err)));
    }
  }
}

/** Folders open here (the first) or in new windows (the rest); files in this window's editors. */
async function openChosen(paths: readonly string[], newWindowForFolders = false): Promise<void> {
  const folders: string[] = [];
  const files: string[] = [];
  for (const path of paths) {
    const info = await stat(path).catch(() => undefined);
    // A workspace file opens as a workspace, as a folder would.
    if (info?.kind === "directory" || (info?.kind === "file" && isWorkspaceFile(path))) folders.push(path);
    else files.push(path);
  }
  await openFiles(files);
  if (folders.length === 0) return;
  if (newWindowForFolders) {
    await openPaths(folders);
    return;
  }
  if (folders.length > 1) await openPaths(folders.slice(1));
  await openTargetHere(folders[0]);
}

async function openRecent(): Promise<void> {
  type Item = QuickPickItem & { recent: Recent };
  const recents = (await recentList()).filter((r) => r.path !== product.target?.path);
  const item = (recent: Recent): Item => ({
    label: recentName(recent),
    description: tildify(dirname(recent.path)),
    icon: recent.kind === "folder" ? "folder" : recent.kind === "workspace" ? "folder-library" : "file",
    recent,
  });
  const folders = recents.filter((r) => r.kind !== "file").map(item);
  const files = recents.filter((r) => r.kind === "file").map(item);
  if (folders[0]) folders[0] = { ...folders[0], separator: t("folders & workspaces") };
  if (files[0]) files[0] = { ...files[0], separator: t("files") };
  const chosen = await quickInput.pick<Item>([...folders, ...files], {
    placeholder: t("Select to open (hold {0}-key to force new window or Alt-key for same window)", isMac() ? "Cmd" : "Ctrl"),
    matchOnDescription: true,
    keepOrder: true,
  });
  if (chosen) await openRecentEntry(chosen.recent);
}

async function openRecentEntry(recent: Recent): Promise<void> {
  const info = await stat(recent.path).catch(() => undefined);
  if (!info) {
    await recentRemove(recent.path).catch(() => undefined);
    notifications.error(t("Unable to open '{0}': it no longer exists. It was removed from the recently opened list.", basename(recent.path)));
    return;
  }
  if (info.kind === "directory" || recent.kind === "workspace" || isWorkspaceFile(recent.path)) await openTargetHere(recent.path);
  else await openFiles([recent.path]);
}

/** The window's page crashed, or the system ended it, and this is the next one (SRS REL-2). */
export function announceRecovery(): void {
  notifications.warn(t("This window ended unexpectedly and was loaded again. Changes that were not saved are back. What ran in its terminals has ended."), { sticky: true });
}

export function startWindowCommands(): void {
  registerCommand({ id: "workbench.action.newWindow", title: t("New Window"), run: () => newWindow() });
  registerCommand({
    id: "workbench.action.reloadWindow",
    title: t("Reload Window"),
    category: t("Developer"),
    // Unsaved files come back from their backups, as after a quit.
    run: async () => {
      await flushSession();
      location.reload();
    },
  });
  registerCommand({ id: "workbench.action.closeWindow", title: t("Close Window"), run: () => closeWindow() });
  registerCommand({ id: "workbench.action.quit", title: t("Quit"), run: () => appQuit() });
  registerCommand({ id: "workbench.action.showAboutDialog", title: t("About"), category: t("Help"), run: showAbout });
  registerCommand({ id: "workbench.action.installCommandLine", title: t("Install 'twc' Command in PATH"), category: t("Shell Command"), run: () => shellCommandInstall() });
  registerCommand({ id: "workbench.action.uninstallCommandLine", title: t("Uninstall 'twc' Command from PATH"), category: t("Shell Command"), run: () => shellCommandUninstall() });
  registerCommand({
    id: "workbench.action.files.openFolder",
    title: t("Open Folder..."),
    category: t("File"),
    run: async () => {
      const folder = await open({ directory: true, multiple: false, title: t("Open Folder"), defaultPath: dialogFolder() });
      if (typeof folder === "string") await openTargetHere(folder);
    },
  });
  registerCommand({
    id: "workbench.action.files.openFile",
    title: t("Open File..."),
    category: t("File"),
    run: async () => {
      const files = await open({ directory: false, multiple: true, title: t("Open File"), defaultPath: dialogFolder() });
      if (files) await openFiles(Array.isArray(files) ? files : [files]);
    },
  });
  registerCommand({
    id: "workbench.action.files.openFileFolder",
    title: t("Open..."),
    category: t("File"),
    f1: isMac(),
    run: async () => openChosen(await pickOpenPaths()),
  });
  registerCommand({
    id: "workbench.action.files.openFolderInNewWindow",
    title: t("Open Folder in New Window..."),
    category: t("File"),
    run: async () => {
      const folder = await open({ directory: true, multiple: false, title: t("Open Folder") });
      if (typeof folder === "string") await openPaths([folder]);
    },
  });
  registerWorkspaceCommands();
  registerCommand({ id: "workbench.action.openRecent", title: t("Open Recent..."), category: t("File"), run: openRecent });
  registerCommand({
    id: "_workbench.openRecent",
    title: t("Open Recent Entry"),
    f1: false,
    run: (arg: { path: string }) => recentList().then((list) => openRecentEntry(list.find((r) => r.path === arg?.path) ?? { path: arg.path, kind: "file" })),
  });
  registerCommand({ id: "workbench.action.clearRecentFiles", title: t("Clear Recently Opened..."), category: t("File"), run: () => recentClear() });

  startActions.push(
    { label: t("New File..."), icon: "new-file", command: "workbench.action.files.newFile" },
    isMac()
      ? { label: t("Open..."), icon: "folder-opened", command: "workbench.action.files.openFileFolder" }
      : { label: t("Open Folder..."), icon: "folder-opened", command: "workbench.action.files.openFolder" },
  );

  // Closing the window (unsaved files, hot exit) is the session's: see session.ts.
  const window = getCurrentWebviewWindow();
  // Menu items arrive as command ids, with arguments, for this window.
  void window.listen<{ command: string; args: unknown[] }>("menu-command", (event) => {
    void executeCommand(event.payload.command, ...(event.payload.args ?? []));
  });
  // `twc <file>` while this window shows the file's folder.
  void window.listen<string[]>("open-files", (event) => void openFiles(event.payload, true));
}

/**
 * Opens what the launcher asked for as this window started: its file, if it
 * is a file's window (which may not exist yet), and files sent to it.
 */
export async function openStartupFiles(paths: readonly string[]): Promise<void> {
  const target = product.target;
  const files = target?.kind === "file" ? [target.path, ...paths] : paths;
  await openFiles(files, true);
}

export { openRecentEntry };
