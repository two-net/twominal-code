// What can be done with an extension (SRS EXT-2, WB-12): the one whose id a
// menu or a button gives, that of the focused row, or one that the user
// chooses.

import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { ExtensionEntry } from "../../extension-host/client/catalog";
import { registerCommand } from "../commands";
import { notifications } from "../notifications/notifications";
import { quickInput } from "../quickinput/quickinput";
import { rowKind } from "../ui/rowKind";
import { workspaceFolders } from "../workspace";
import { openExtensionPage } from "./extensionPages";
import { extensionCatalog, installAnotherVersion, installExtension, removeExtension, setEnabled, switchPreRelease, updateExtension } from "./extensionsService";

/** Rows of extensions, by the extension's id. */
export const extensionRows = rowKind<string>("extensionFocused");

const usable = ({ off }: ExtensionEntry) => !off || off.kind === "everywhere" || off.kind === "workspace" || off.kind === "dependency" || off.kind === "untrusted";
const isOn = ({ off }: ExtensionEntry) => !off || off.kind === "dependency" || off.kind === "untrusted";
const fromRegistry = ({ installed }: ExtensionEntry) => installed.source.kind === "registry";
const inWorkspace = () => workspaceFolders.peek().length > 0;

interface ExtensionAction {
  id: string;
  title: string;
  /** Whether it can be done with this one. */
  fits(entry: ExtensionEntry): boolean;
  run(entry: ExtensionEntry): unknown;
}

const ACTIONS = {
  update: { id: "extensions.update", title: "Update", fits: (entry) => !!entry.update, run: updateExtension },
  enable: { id: "extensions.enableGlobally", title: "Enable", fits: (entry) => usable(entry) && (!isOn(entry) || entry.off?.kind === "dependency"), run: (entry) => setEnabled(entry, true, "everywhere") },
  enableHere: { id: "extensions.enableForWorkspace", title: "Enable (Workspace)", fits: (entry) => usable(entry) && !isOn(entry) && inWorkspace(), run: (entry) => setEnabled(entry, true, "workspace") },
  disable: { id: "extensions.disableGlobally", title: "Disable", fits: (entry) => usable(entry) && isOn(entry), run: (entry) => setEnabled(entry, false, "everywhere") },
  disableHere: { id: "extensions.disableForWorkspace", title: "Disable (Workspace)", fits: (entry) => usable(entry) && isOn(entry) && inWorkspace(), run: (entry) => setEnabled(entry, false, "workspace") },
  anotherVersion: { id: "workbench.extensions.action.install.anotherVersion", title: "Install Another Version…", fits: fromRegistry, run: (entry) => installAnotherVersion(entry.id) },
  preRelease: { id: "workbench.extensions.action.togglePreRlease", title: "Switch to Pre-Release or Release Version", fits: fromRegistry, run: (entry) => switchPreRelease(entry, !entry.installed.preRelease) },
  copyId: { id: "workbench.extensions.action.copyExtensionId", title: "Copy Extension ID", fits: () => true, run: (entry) => writeText(entry.id) },
  uninstall: { id: "workbench.extensions.uninstallExtension", title: "Uninstall", fits: (entry) => !entry.builtin, run: removeExtension },
} satisfies Record<string, ExtensionAction>;

/** An entry of an extension's menu. */
export const extensionAction = (name: keyof typeof ACTIONS, entry: ExtensionEntry, label: string = ACTIONS[name].title) => ({ label, enabled: ACTIONS[name].fits(entry), command: ACTIONS[name].id, args: [entry.id] });

async function choose({ title, fits }: ExtensionAction): Promise<ExtensionEntry | undefined> {
  const items = extensionCatalog.entries
    .peek()
    .filter(fits)
    .map((entry) => ({ label: entry.name, description: entry.id, icon: "extensions", entry }));
  if (!items.length) return void notifications.info(`There is no extension for '${title}'.`, { source: "Extensions" });
  return (await quickInput.pick(items, { title, placeholder: "Choose an extension" }))?.entry;
}

export function registerExtensionActions(): void {
  for (const action of Object.values<ExtensionAction>(ACTIONS)) {
    registerCommand({
      id: action.id,
      title: action.title,
      category: "Extensions",
      run: async (given: unknown) => {
        // Extensions and settings give ids, too. What is not installed cannot be meant.
        if (typeof given === "string" && !extensionCatalog.entry(given)) throw new Error(`The extension ${given} is not installed.`);
        const id = typeof given === "string" ? given : extensionRows.focused();
        const entry = id ? extensionCatalog.entry(id) : undefined;
        const one = entry && (typeof given === "string" || action.fits(entry)) ? entry : await choose(action);
        if (one) await action.run(one);
      },
    });
  }
  registerCommand({
    id: "workbench.extensions.installExtension",
    title: "Install Extension by ID...",
    category: "Extensions",
    run: async (given: unknown) => {
      const focused = extensionRows.focused();
      const id = typeof given === "string" ? given : focused && !extensionCatalog.entry(focused) ? focused : (await quickInput.input({ prompt: "The id of the extension, as in 'publisher.name'" }))?.trim();
      if (id) await installExtension(id);
    },
  });
  registerCommand({
    id: "extension.open",
    title: "Open Extension...",
    category: "Extensions",
    run: async (given: unknown) => {
      const id = typeof given === "string" ? given : (extensionRows.focused() ?? (await choose({ id: "", title: "Open Extension", fits: () => true, run: () => undefined }))?.id);
      if (id) openExtensionPage(id, false);
    },
  });
}
