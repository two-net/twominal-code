// Settings and keybindings: the Settings and Keyboard Shortcuts editors,
// their JSON files (watched, with schemas for completion and checks), the
// notice for settings that need a restart, and the keys menu items show.

import { effect } from "@preact/signals";
import { h } from "preact";
import { findNodeAtLocation, parseTree } from "jsonc-parser";
import { t } from "../../base/l10n";
import { isEqualOrParent, join } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { writeFileThroughEditor } from "../../editor-core/workspaceEdit";
import { textFiles } from "../../editor-core/textFiles";
import { errorMessage, menuSetAccelerators, mkdir, readTextFile, watch, writeTextFile, type FileChange } from "../../platform/ipc";
import { executeCommand, registerCommand } from "../commands";
import { configuration, type ConfigTarget } from "../config/configuration";
import { createContextKey } from "../context";
import { setJsonSchema } from "../jsonSchemas";
import { allSettings, onDidRegisterSettings, registerSettings, settingSchema, typesOf } from "../config/schema";
import { settingValue } from "../config/settingValue";
import { editors, registerCustomEditor, type CustomInput } from "../editor/editors";
import { KeybindingsEditor, registerKeybindingsEditorCommands, searchKeybindings } from "../keybindings/KeybindingsEditor";
import { commandTitles } from "../keybindings/keybindingsEditorModel";
import { EMPTY_KEYBINDINGS_FILE } from "../keybindings/keybindingsFile";
import { keybindingsFilePath, loadUserKeybindings, userKeybindingsText, applyUserKeybindings } from "../keybindings/userKeybindings";
import { notifications } from "../notifications/notifications";
import { mainLog } from "../output/output";
import { product } from "../product";
import { keybindingService } from "../services";
import { workbenchState, workspaceFolders } from "../workspace";
import { pickWorkspaceFolder } from "../workspacePicker";
import { focusSettingsSearch, SettingsEditor, settingsFolder, settingsQuery, settingsTarget, registerSettingCommands } from "./SettingsEditor";

const SETTINGS_EDITOR_ID = "workbench.editor.settings2";
const KEYBINDINGS_EDITOR_ID = "workbench.editor.keybindings";

const userSettingsPath = () => join(product.paths.userDir, "settings.json");

registerSettings([
  {
    key: "workbench.settings.editor",
    type: "string",
    enum: ["ui", "json"],
    enumDescriptions: [t("Use the settings UI editor."), t("Use the JSON file editor.")],
    default: "ui",
    description: t("Which settings editor opens by default: `ui` or `json`. Open Settings (UI) and Open Settings (JSON) always open the one they name."),
    category: t("Workbench › Settings Editor"),
  },
]);

const settingsInput = (): CustomInput => ({ kind: "custom", id: SETTINGS_EDITOR_ID, title: t("Settings"), icon: "settings", render: () => h(SettingsEditor, {}) });
const keybindingsInput = (): CustomInput => ({
  kind: "custom",
  id: KEYBINDINGS_EDITOR_ID,
  title: t("Keyboard Shortcuts"),
  icon: "keyboard",
  render: () => h(KeybindingsEditor, {}),
});
registerCustomEditor(SETTINGS_EDITOR_ID, settingsInput);
registerCustomEditor(KEYBINDINGS_EDITOR_ID, keybindingsInput);

function openSettingsEditor(options: { query?: string; target?: ConfigTarget; folder?: string } = {}): void {
  if (options.folder) settingsFolder.value = options.folder;
  if (options.target) settingsTarget.value = options.target;
  if (options.query !== undefined) settingsQuery.value = options.query;
  editors.openInput(settingsInput(), { preview: false });
  focusSettingsSearch();
}

function openKeybindingsEditor(query?: string): void {
  editors.openInput(keybindingsInput(), { preview: false });
  searchKeybindings(query);
}

/**
 * Opens a settings file at `key`: the user's, the workspace's (a folder's
 * `.vscode/settings.json`, or the `.code-workspace` file at its "settings"),
 * or one workspace folder's.
 */
async function openSettingsFile(target: ConfigTarget, key?: string, folder?: string): Promise<void> {
  const path = target === "user" ? userSettingsPath() : configuration.settingsPath(target, folder);
  if (!path) {
    notifications.info(t("Open a folder or workspace to have workspace settings."));
    return;
  }
  // Settings inside a .code-workspace file are under "settings".
  const section = target === "workspace" && workbenchState() === "workspace" ? ["settings"] : [];
  try {
    if (target === "user" && (await readTextFile(path).catch(() => undefined)) === undefined) {
      await writeTextFile(path, "{\n}\n", { mkdirp: true });
    }
    let selection: monaco.IRange | undefined;
    if (key || section.length) {
      const find = (text: string) => findNodeAtLocation(parseTree(text) ?? { type: "null", offset: 0, length: 0 }, [...section, ...(key ? [key] : [])]);
      const before = textFiles.get(path)?.model.getValue() ?? (await readTextFile(path).catch(() => undefined)) ?? "";
      if (key && !find(before)) await configuration.update(key, configuration.get(key, { resource: folder }), target, undefined, folder);
      const file = await textFiles.open(path, { allowMissing: true });
      const node = find(file.model.getValue());
      if (node) selection = monaco.Range.fromPositions(file.model.getPositionAt(node.offset), file.model.getPositionAt(node.offset + (key ? node.length : 0)));
    }
    await editors.openFile(path, { preview: false, allowMissing: true, selection });
  } catch (err) {
    notifications.error(t("Cannot open {0}: {1}", path, errorMessage(err)));
  }
}

async function openKeybindingsFile(): Promise<void> {
  const path = keybindingsFilePath();
  try {
    if ((await readTextFile(path).catch(() => undefined)) === undefined) await writeTextFile(path, EMPTY_KEYBINDINGS_FILE, { mkdirp: true });
    await editors.openFile(path, { preview: false });
  } catch (err) {
    notifications.error(t("Cannot open {0}: {1}", path, errorMessage(err)));
  }
}

type SettingsArgs = string | { query?: string; target?: ConfigTarget; folder?: string; key?: string; revealSetting?: { key: string } } | undefined;
const queryOf = (args: SettingsArgs) => (typeof args === "string" ? args : args?.query);

function registerCommands(): void {
  registerCommand({
    id: "workbench.action.openSettings",
    title: t("Open Settings"),
    category: t("Preferences"),
    run: (args?: SettingsArgs) =>
      settingValue<string>("workbench.settings.editor", "ui") === "json" && !queryOf(args) ? openSettingsFile("user") : openSettingsEditor({ query: queryOf(args) }),
  });
  registerCommand({ id: "workbench.action.openSettings2", title: t("Open Settings (UI)"), category: t("Preferences"), run: (args?: SettingsArgs) => openSettingsEditor({ query: queryOf(args) }) });
  registerCommand({
    id: "workbench.action.openSettingsJson",
    title: t("Open User Settings (JSON)"),
    category: t("Preferences"),
    run: (args?: SettingsArgs) => {
      const options = typeof args === "object" ? args : {};
      return openSettingsFile(options.target ?? "user", options.key ?? options.revealSetting?.key, options.folder);
    },
  });
  registerCommand({ id: "workbench.action.openGlobalSettings", title: t("Open User Settings"), category: t("Preferences"), run: () => openSettingsEditor({ target: "user" }) });
  registerCommand({
    id: "workbench.action.openWorkspaceSettings",
    title: t("Open Workspace Settings"),
    category: t("Preferences"),
    run: () => (configuration.settingsPath("workspace") ? openSettingsEditor({ target: "workspace" }) : notifications.info(t("Open a folder or workspace to have workspace settings."))),
  });
  registerCommand({ id: "workbench.action.openWorkspaceSettingsFile", title: t("Open Workspace Settings (JSON)"), category: t("Preferences"), run: () => openSettingsFile("workspace") });
  // A workspace folder's own settings, in a multi-root workspace.
  registerCommand({
    id: "workbench.action.openFolderSettings",
    title: t("Open Folder Settings"),
    category: t("Preferences"),
    precondition: "workbenchState == 'workspace'",
    run: async () => {
      const folder = await pickWorkspaceFolder(t("Select workspace folder"));
      if (folder) openSettingsEditor({ target: "folder", folder: folder.path });
    },
  });
  registerCommand({
    id: "workbench.action.openFolderSettingsFile",
    title: t("Open Folder Settings (JSON)"),
    category: t("Preferences"),
    precondition: "workbenchState == 'workspace'",
    run: async () => {
      const folder = await pickWorkspaceFolder(t("Select workspace folder"));
      if (folder) await openSettingsFile("folder", undefined, folder.path);
    },
  });
  registerCommand({ id: "workbench.action.openGlobalKeybindings", title: t("Open Keyboard Shortcuts"), category: t("Preferences"), run: (query?: string) => openKeybindingsEditor(typeof query === "string" ? query : undefined) });
  registerCommand({ id: "workbench.action.openGlobalKeybindingsFile", title: t("Open Keyboard Shortcuts (JSON)"), category: t("Preferences"), run: () => openKeybindingsFile() });
  registerKeybindingsEditorCommands();
  registerSettingCommands();
  const inKeybindings = createContextKey("inKeybindings", false);
  effect(() => {
    const input = editors.activeEntry.value?.input;
    inKeybindings.set(input?.kind === "custom" && input.id === KEYBINDINGS_EDITOR_ID);
  });
}

// ---- JSON schemas for settings.json and keybindings.json ----

function settingsJsonSchema(): object {
  const properties: Record<string, object> = {};
  const languageProperties: Record<string, object> = {};
  for (const s of allSettings()) {
    const property: Record<string, unknown> = { ...s.json, default: s.default, markdownDescription: s.description };
    if (typesOf(s).length) property.type = s.type;
    if (s.deprecated) property.deprecationMessage = s.deprecated;
    if (s.enum) property.enum = s.enum;
    if (s.enumDescriptions) property.markdownEnumDescriptions = s.enumDescriptions;
    if (s.minimum !== undefined) property.minimum = s.minimum;
    if (s.maximum !== undefined) property.maximum = s.maximum;
    properties[s.key] = property;
    if (s.scope === "language-overridable") languageProperties[s.key] = property;
  }
  return {
    type: "object",
    properties,
    patternProperties: { "^\\[.+\\]$": { type: "object", description: t("Settings for one language."), properties: languageProperties } },
  };
}

function keybindingsJsonSchema(): object {
  const commands = [...commandTitles()];
  return {
    type: "array",
    items: {
      type: "object",
      required: ["command"],
      defaultSnippets: [{ body: { key: "$1", command: "$2", when: "$3" } }],
      properties: {
        key: { type: "string", description: t("Key or key sequence (chords separated by a space), e.g. `cmd+k cmd+s`.") },
        command: {
          description: t("The command to run. A leading `-` removes a default keybinding of the command."),
          anyOf: [{ type: "string", enum: commands.map(([id]) => id), markdownEnumDescriptions: commands.map(([, title]) => title) }, { type: "string" }],
        },
        when: { type: "string", description: t("When the key is active, e.g. `editorTextFocus && !editorReadonly`.") },
        args: { description: t("Arguments for the command.") },
      },
    },
  };
}

function setJsonSchemas(): void {
  // The JSON worker matches patterns against unencoded URIs ("Application Support", not "%20").
  const uri = (path: string) => monaco.Uri.file(path).toString(true);
  setJsonSchema("vscode://schemas/settings", [uri(userSettingsPath()), ".vscode/settings.json"], settingsJsonSchema);
  setJsonSchema("vscode://schemas/keybindings", [uri(keybindingsFilePath())], keybindingsJsonSchema);
}

// ---- Watching the user folder ----

const userFileListeners = new Set<(changes: FileChange[]) => void>();

/** Changes in the user folder (settings, keybindings, snippets). */
export function onUserFilesChange(listener: (changes: FileChange[]) => void): () => void {
  userFileListeners.add(listener);
  return () => userFileListeners.delete(listener);
}

async function watchUserFolder(): Promise<void> {
  const dir = product.paths.userDir;
  await mkdir(dir, true).catch(() => undefined);
  try {
    await watch(dir, [], (changes) => {
      for (const listener of [...userFileListeners]) listener(changes);
      // The workspace's watchers already tell open editors about files inside its folders.
      if (!workspaceFolders.peek().some((f) => isEqualOrParent(dir, f.path))) textFiles.diskChanged(changes);
      if (changes.some((c) => c.path === userSettingsPath())) {
        void configuration.reload("user").catch((err) => mainLog.error(`Cannot read your settings: ${errorMessage(err)}`));
      }
      if (changes.some((c) => c.path === keybindingsFilePath())) {
        void readTextFile(keybindingsFilePath())
          .catch(() => undefined)
          .then((text = "") => {
            if (text !== userKeybindingsText.peek()) applyUserKeybindings(text);
          });
      }
    });
  } catch (err) {
    mainLog.error(`Cannot watch ${dir}: ${errorMessage(err)}`);
  }
}

// ---- Menu accelerators ----

/** Keys the app menu owns on macOS; a binding of one is not shown as an accelerator. */
const MENU_KEYS = new Set(["cmd+x", "cmd+c", "cmd+v", "cmd+a", "cmd+h", "alt+cmd+h", "cmd+q", "cmd+m"]);

/**
 * The key each command's menu item shows: its primary keybinding, as in
 * VS Code's menu bar, when that is a single chord the menu can show. WebKit
 * offers a key to the page first and to the menu only if the page leaves it,
 * so a binding whose `when` does not hold (F5 while stopped is Continue)
 * still goes where the page sends it.
 */
export function menuAccelerators(): Record<string, string> {
  const service = keybindingService();
  const result: Record<string, string> = {};
  for (const command of new Set(service.getKeybindings().map((item) => item.command))) {
    if (!command || command.startsWith("-")) continue;
    const binding = service.lookupKeybinding(command);
    if (!binding || binding.hasMultipleChords()) continue;
    const key = binding.getUserSettingsLabel();
    const accelerator = binding.getElectronAccelerator();
    if (key && accelerator && !MENU_KEYS.has(key)) result[command] = accelerator;
  }
  return result;
}

let acceleratorTimer: ReturnType<typeof setTimeout> | undefined;
function syncMenuAccelerators(): void {
  clearTimeout(acceleratorTimer);
  acceleratorTimer = setTimeout(() => {
    void menuSetAccelerators(menuAccelerators()).catch((err) => mainLog.error(`Cannot set menu keys: ${errorMessage(err)}`));
  }, 100);
}

// ---- Start ----

/** Registers the commands; before the default keybindings, which need them. */
export function startPreferences(): void {
  registerCommands();
  configuration.setWriter(writeFileThroughEditor);
  configuration.onDidChange((e) => {
    const restart = e.keys.filter((key) => settingSchema(key)?.requiresRestart);
    if (restart.length === 0) return;
    notifications.info(t("A setting has changed that requires a restart to take effect: {0}.", restart.join(", ")), {
      actions: [{ label: t("Reload Window"), run: () => executeCommand("workbench.action.reloadWindow") }],
    });
  });
}

/** The user's keybindings, the file watcher, schemas and menu keys; after the default keybindings. */
export async function startUserPreferences(): Promise<void> {
  await loadUserKeybindings();
  setJsonSchemas();
  onDidRegisterSettings(setJsonSchemas);
  keybindingService().onDidUpdateKeybindings(syncMenuAccelerators);
  syncMenuAccelerators();
  await watchUserFolder();
}
