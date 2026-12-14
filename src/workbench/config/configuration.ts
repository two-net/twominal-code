// The configuration service: default, user, workspace and folder layers,
// resolved per resource and language, with change events. Writes go through
// jsonc-parser edits, so comments and formatting in settings files survive.

import { applyEdits, findNodeAtLocation, modify, parseTree, type FormattingOptions } from "jsonc-parser";
import { signal } from "@preact/signals";
import { Emitter } from "../../base/event";
import { t } from "../../base/l10n";
import { readTextFile, writeTextFile } from "../../platform/ipc";
import { isObject, parseSettings, Settings, type ConfigScope, type ConfigurationChangeEvent, type SettingsContents, type SettingsLayers, type ValueTree } from "../../base/settingsModel";
import { allSettings, defaultSettings, isForFolders, isUserOnly, onDidRegisterSettings } from "./schema";

/** "folder": one folder's `.vscode/settings.json` in a multi-root workspace. */
export type ConfigTarget = "user" | "workspace" | "folder";

/** Writes a settings file; the workbench sends it through an open editor. */
export type SettingsFileWriter = (path: string, text: string) => Promise<void>;

export type { ConfigScope, ConfigurationChangeEvent };

interface SettingsFile {
  path: string;
  text: string;
  /** Settings sit under this key: "settings" in a `.code-workspace` file. */
  section?: string;
}

/** The settings in a file's text: all of it, or one key's object. */
function settingsText(text: string, section: string | undefined): string {
  if (!section) return text;
  const tree = parseTree(text, [], { allowTrailingComma: true });
  const node = tree ? findNodeAtLocation(tree, [section]) : undefined;
  return node?.type === "object" ? text.slice(node.offset, node.offset + node.length) : "";
}

/** A copy of a section with another value at `path`. */
function previewedIn(section: ValueTree, [name, ...rest]: string[], value: unknown): ValueTree {
  const inner = section[name!];
  return { ...section, [name!]: rest.length ? previewedIn(isObject(inner) ? inner : {}, rest, value) : value };
}

class Configuration {
  private readonly settings = new Settings();
  private files: Partial<Record<"user" | "workspace", SettingsFile>> = {};
  private folderFiles = new Map<string, SettingsFile>();
  private readonly changeEmitter = new Emitter<ConfigurationChangeEvent>();
  readonly onDidChange = this.changeEmitter.event;
  private readonly layersEmitter = new Emitter<void>();
  /** A layer is another one, even if another layer hides what is different about it. */
  readonly onDidChangeLayers = this.layersEmitter.event;
  /** Bumped on every change, for components that read settings while rendering. */
  readonly version = signal(0);

  /** Set while the workspace is not trusted: settings that only the user may set, besides those whose schema says so. */
  private restricted: ReadonlySet<string> | undefined;

  constructor() {
    this.settings.replace({ defaults: defaultSettings() });
    // Newly known settings may be ones a layer cannot set.
    onDidRegisterSettings(() => this.replace({ defaults: defaultSettings(), ...this.parseLayers() }));
  }

  /** Every layer as it is now, for the extension host. */
  get layers(): SettingsLayers {
    return this.settings.layers;
  }

  /** The workspace's layers again, from the texts of their files. */
  private parseLayers(): Partial<SettingsLayers> {
    const { workspace } = this.files;
    return {
      ...(workspace && { workspace: parseSettings(settingsText(workspace.text, workspace.section), this.forbidden("workspace")) }),
      folders: this.layers.folders.map(({ folder }) => ({ folder, contents: parseSettings(this.folderFiles.get(folder)?.text ?? "", this.forbidden("folder")) })),
    };
  }

  /**
   * The settings a layer may not set, as in VS Code: application settings
   * belong in the user's settings only, and in a workspace folder's own
   * settings (multi-root) only those that apply to resources have an effect.
   * While the workspace is not trusted, restricted ones are the user's alone.
   */
  private forbidden(target: ConfigTarget): string[] {
    if (target === "user") return [];
    const { restricted } = this;
    return [...allSettings().filter((schema) => (target === "workspace" ? isUserOnly(schema) : !isForFolders(schema)) || (restricted && schema.restricted)).map(({ key }) => key), ...(restricted ?? [])];
  }

  /** Ignores what the workspace says about restricted settings, and about `keys`; with undefined, no longer. */
  restrict(keys: ReadonlySet<string> | undefined): void {
    if (!keys && !this.restricted) return;
    this.restricted = keys;
    this.replace(this.parseLayers());
  }

  get<T>(key: string, scope: ConfigScope = {}): T {
    const value = this.settings.get(key, scope);
    const { previewed } = this;
    if (previewed?.key === key) return previewed.value as T;
    // Editors ask for all of "editor" at once.
    return (previewed?.key.startsWith(`${key}.`) ? previewedIn((value ?? {}) as ValueTree, previewed.key.slice(key.length + 1).split("."), previewed.value) : value) as T;
  }

  private previewed: { key: string; value: unknown } | undefined;

  /** Shows in this window what a value would do, while the user chooses one. Nothing is saved. Without a value it is over. */
  preview(key: string, value: unknown): void {
    if (this.previewed?.key === key ? this.previewed.value === value : value === undefined) return;
    this.previewed = value === undefined ? undefined : { key, value };
    this.version.value++;
    this.changeEmitter.fire({ keys: [key], affects: (section) => section === key || key.startsWith(`${section}.`) });
  }

  /**
   * The value in each layer, for the settings editor; with `language`, the
   * values in that language's sections too.
   */
  inspect(key: string, language?: string, folder?: string) {
    return this.settings.inspect(key, language, folder);
  }

  /** Errors of a settings file, if it does not parse. */
  hasErrors(target: ConfigTarget, folder?: string): boolean {
    const contents = target === "folder" ? this.layers.folders.find((f) => f.folder === folder)?.contents : this.layers[target];
    return (contents?.errors.length ?? 0) > 0;
  }

  async loadUser(path: string): Promise<void> {
    const text = (await readTextFile(path)) ?? "";
    this.files.user = { path, text };
    this.replace({ user: parseSettings(text) });
  }

  /**
   * Workspace settings: a folder's `.vscode/settings.json`, the `settings`
   * of a `.code-workspace` file (`section` "settings"), or none.
   */
  async loadWorkspace(path: string | undefined, section?: string): Promise<void> {
    const text = path ? ((await readTextFile(path)) ?? "") : "";
    this.files.workspace = path ? { path, text, section } : undefined;
    this.replace({ workspace: parseSettings(settingsText(text, section), this.forbidden("workspace")) });
  }

  /** Each folder's own settings in a multi-root workspace; they apply to files inside it. */
  async loadFolders(folders: readonly { folder: string; path: string }[]): Promise<void> {
    const loaded = await Promise.all(folders.map(async (f) => ({ ...f, text: (await readTextFile(f.path).catch(() => null)) ?? "" })));
    this.folderFiles = new Map(loaded.map((f) => [f.folder, { path: f.path, text: f.text }]));
    this.replace({ folders: loaded.map((f) => ({ folder: f.folder, contents: parseSettings(f.text, this.forbidden("folder")) })) });
  }

  private writer: SettingsFileWriter | undefined;

  setWriter(writer: SettingsFileWriter): void {
    this.writer = writer;
  }

  /** Reads a settings file again, after a change on disk. */
  async reload(target: ConfigTarget, folder?: string): Promise<void> {
    if (target === "folder") {
      const file = folder ? this.folderFiles.get(folder) : undefined;
      if (!file || !folder) return;
      const text = (await readTextFile(file.path).catch(() => null)) ?? "";
      file.text = text;
      this.replaceFolder(folder, parseSettings(text, this.forbidden("folder")));
      return;
    }
    const file = this.files[target];
    if (!file) return;
    if (target === "user") await this.loadUser(file.path);
    else await this.loadWorkspace(file.path, file.section);
  }

  settingsPath(target: ConfigTarget, folder?: string): string | undefined {
    return target === "folder" ? (folder ? this.folderFiles.get(folder)?.path : undefined) : this.files[target]?.path;
  }

  /** The folders that have their own settings layer (multi-root workspaces). */
  settingsFolders(): string[] {
    return [...this.folderFiles.keys()];
  }

  /**
   * Writes a value to the user or workspace settings file, keeping its
   * comments and formatting. `undefined` removes the key. With `language`,
   * it goes in that language's section ("[python]"). A path, such as
   * `["twominal.font.features", "Fira Code", "ss01"]`, changes one entry
   * inside an object setting and leaves the rest of it as it is written.
   */
  async update(key: string | readonly string[], value: unknown, target: ConfigTarget = "user", language?: string, folder?: string): Promise<void> {
    const file = target === "folder" ? (folder ? this.folderFiles.get(folder) : undefined) : this.files[target];
    if (!file) throw new Error(t("There are no {0} settings to change.", target));
    const path = [...(file.section ? [file.section] : []), ...(language ? [`[${language}]`] : []), ...(typeof key === "string" ? [key] : key)];
    // Workspace files use tabs, as VS Code writes them.
    const formattingOptions: FormattingOptions = file.section ? { insertSpaces: false, tabSize: 4, eol: "\n" } : { insertSpaces: true, tabSize: 4, eol: "\n" };
    const edits = modify(file.text || "{}", path, value, { formattingOptions });
    const text = applyEdits(file.text || "{}", edits);
    await (this.writer ?? ((path, t) => writeTextFile(path, t, { mkdirp: true })))(file.path, text);
    file.text = text;
    const contents = parseSettings(settingsText(text, file.section), this.forbidden(target));
    if (target === "folder") this.replaceFolder(folder!, contents);
    else this.replace({ [target]: contents });
  }

  private replaceFolder(folder: string, contents: SettingsContents): void {
    this.replace({ folders: this.layers.folders.map((f) => (f.folder === folder ? { folder, contents } : f)) });
  }

  private replace(change: Partial<SettingsLayers>): void {
    const changed = this.settings.replace(change);
    this.layersEmitter.fire();
    if (!changed) return;
    this.version.value++;
    this.changeEmitter.fire(changed);
  }
}

export const configuration = new Configuration();
