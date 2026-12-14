// What else extensions learn of the window and can ask of it (SRS EXT-6):
// its theme and focus, trust, the clipboard, links, folders and secrets.

import { effect } from "@preact/signals";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { externalAddress } from "../../../base/address";
import { t } from "../../../base/l10n";
import { join } from "../../../base/paths";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { WindowServices } from "../../../extension-host/protocol/services";
import { errorMessage, isPlatformError, onSecretsChanged, readTextFile, secretGet, secretKeys, secretSet, writeTextFile } from "../../../platform/ipc";
import { mainLog } from "../../output/output";
import { product } from "../../product";
import { activeTheme } from "../../themes/themeService";
import { isFolderTrusted, requestTrust, workspaceTrusted } from "../../trust/trust";
import { addFoldersToWorkspace } from "../../window/workspaceCommands";
import { isUntitledWorkspace, updateWorkspaceFile, workbenchState, workspaceFolders } from "../../workspace";
import { addFolders, removeFolders } from "../../workspaceFile";
import { extensionCatalog } from "../extensionsService";

/** The API's numbers. */
const THEME_KINDS = { light: 1, dark: 2, hcDark: 3, hcLight: 4 } as const;

export function followSurroundings({ host, store }: HostRun): void {
  store.add({ dispose: effect(() => host.window.onTheme(THEME_KINDS[activeTheme.value.type])) });

  const window = getCurrentWindow();
  // Nobody can tell here whether the user looks at a window without touching it.
  const onFocus = (focused: boolean) => host.window.onState({ focused, active: focused });
  const until = (stop: Promise<() => void>) => store.add({ dispose: () => void stop.then((run) => run()).catch(() => undefined) });
  void window.isFocused().then(onFocus, () => undefined);
  until(window.onFocusChanged(({ payload }) => onFocus(payload)));
  until(onSecretsChanged(({ extension, key }) => host.secrets.onChanged(extension, key)));

  // The end of trust starts the host anew.
  let trusted = workspaceTrusted.peek();
  store.add({
    dispose: effect(() => {
      if (workspaceTrusted.value && !trusted) host.workspace.onTrusted();
      trusted = workspaceTrusted.value;
    }),
  });
}

export const envServices: WindowServices["env"] = {
  // It fails if there is something else than text.
  readClipboard: () => readText().catch(() => ""),
  writeClipboard: (text) => writeText(text),
  openExternal: async (uri) => {
    try {
      await openUrl(externalAddress(uri));
      return true;
    } catch (error) {
      mainLog.warn(`Cannot open an address for an extension: ${errorMessage(error)}`);
      return false;
    }
  },
};

export const secretServices: WindowServices["secrets"] = {
  get: async (extension, key) => (await secretGet(extension, key)) ?? undefined,
  store: (extension, key, value) => secretSet(extension, key, value),
  remove: (extension, key) => secretSet(extension, key, null),
  keys: (extension) => secretKeys(extension),
};

export const workspaceServices: WindowServices["workspace"] = {
  requestTrust: (extension, reason) => requestTrust(reason ?? t("The extension {0} needs to run something of this workspace.", extensionCatalog.entry(extension)?.name ?? extension)),
  isTrusted: async (folder) => folder.scheme === "file" && isFolderTrusted(folder.fsPath),
  updateFolders: async (start, remove, add) => {
    const added = add.map(({ uri, name }) => {
      if (uri.scheme !== "file") throw new Error(t("A workspace can only have folders of the disk, and {0} is elsewhere.", uri.toString()));
      return { path: uri.fsPath, name };
    });
    if (workbenchState() !== "workspace") {
      if (remove > 0) throw new Error(t("The folder of this window cannot be taken out of it."));
      return addFoldersToWorkspace(added.map(({ path }) => path));
    }
    const removed = workspaceFolders.peek().slice(start, start + remove).map(({ path }) => path);
    await updateWorkspaceFile((text, file) => addFolders(removeFolders(text, file, removed), file, added, isUntitledWorkspace(), start));
  },
};

let machineId: Promise<string> | undefined;
/** Random, and kept with the app's data, so that an extension can tell installations apart and nothing more. */
export const loadMachineId = (): Promise<string> =>
  (machineId ??= (async () => {
    const path = join(product.paths.dataDir, "machine-id");
    const read = async () => (await readTextFile(path).catch(() => undefined))?.trim();
    const known = await read();
    if (known) return known;
    const id = crypto.randomUUID();
    try {
      await writeTextFile(path, `${id}\n`, { noOverwrite: true });
    } catch (error) {
      // Another window was faster.
      if (isPlatformError(error, "EEXIST")) return (await read()) || id;
      mainLog.warn(`Cannot keep ${path}: ${errorMessage(error)}`);
    }
    return id;
  })());
