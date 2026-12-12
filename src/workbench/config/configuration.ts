// The configuration service: default, user, workspace and folder layers,
// resolved per resource and language, with change events. Writes go through
// jsonc-parser edits, so comments and formatting in settings files survive.

import { applyEdits, findNodeAtLocation, modify, parseTree, type FormattingOptions } from "jsonc-parser";
import { signal } from "@preact/signals";
import { Emitter } from "../../base/event";
import { isEqualOrParent } from "../../base/paths";
import { readTextFile, writeTextFile } from "../../platform/ipc";
import {
  affects,
  changedKeys,
  getFromTree,
  parseSettings,
  resolve,
  type SettingsContents,
} from "./model";
import { allSettings, defaultsText, onDidRegisterSettings, type SettingSchema } from "./schema";

/** "folder": one folder's `.vscode/settings.json` in a multi-root workspace. */
export type ConfigTarget = "user" | "workspace" | "folder";

/** Writes a settings file; the workbench sends it through an open editor. */
export type SettingsFileWriter = (path: string, text: string) => Promise<void>;

export interface ConfigurationChangeEvent {
  affects(section: string): boolean;
  readonly keys: readonly string[];
}

export interface ConfigScope {
  /** A file path; folder settings apply to files inside the folder. */
  resource?: string;
  language?: string;
}

interface FolderLayer {
  folder: string;
  contents: SettingsContents;
}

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

const empty = (): SettingsContents => parseSettings("");

class Configuration {
  private defaults = empty();
  private user = empty();
  private workspace = empty();
  private folders: FolderLayer[] = [];
  private files: Partial<Record<"user" | "workspace", SettingsFile>> = {};
  private folderFiles = new Map<string, SettingsFile>();
  private readonly changeEmitter = new Emitter<ConfigurationChangeEvent>();
  readonly onDidChange = this.changeEmitter.event;
  /** Bumped on every change, for components that read settings while rendering. */
  readonly version = signal(0);

  /** Set while the workspace is not trusted: settings that only the user may set, besides those whose schema says so. */
  private restricted: ReadonlySet<string> | undefined;

  constructor() {
    this.defaults = parseSettings(defaultsText());
    onDidRegisterSettings(() =>
      this.replace(() => {
        this.defaults = parseSettings(defaultsText());
        // Newly known settings may be ones a layer cannot set.
        this.parseLayers();
      }),
    );
  }

  private parseLayers(): void {
    const workspace = this.files.workspace;
    if (workspace) this.workspace = parseSettings(settingsText(workspace.text, workspace.section), this.forbidden("workspace"));
    this.folders = this.folders.map((f) => ({ folder: f.folder, contents: parseSettings(this.folderFiles.get(f.folder)?.text ?? "", this.forbidden("folder")) }));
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
    const allowed = ({ scope = "window" }: SettingSchema) => (target === "workspace" ? scope !== "application" : scope === "resource" || scope === "language-overridable");
    return [...allSettings().filter((schema) => !allowed(schema) || (restricted && schema.restricted)).map(({ key }) => key), ...(restricted ?? [])];
  }

  /** Ignores what the workspace says about restricted settings, and about `keys`; with undefined, no longer. */
  restrict(keys: ReadonlySet<string> | undefined): void {
    if (!keys && !this.restricted) return;
    this.restricted = keys;
    this.replace(() => this.parseLayers());
  }

  get<T>(key: string, scope: ConfigScope = {}): T {
    return getFromTree(resolve(this.layersFor(scope.resource), scope.language), key) as T;
  }

  /**
   * The value in each layer, for the settings editor; with `language`, the
   * values in that language's sections too.
   */
  inspect(key: string, language?: string, folder?: string) {
    const inLanguage = (c: SettingsContents | undefined) => (language && c ? getFromTree(c.overrides.get(language) ?? {}, key) : undefined);
    const folderLayer = folder ? this.folders.find((f) => f.folder === folder)?.contents : undefined;
    return {
      default: getFromTree(this.defaults.values, key),
      user: getFromTree(this.user.values, key),
      workspace: getFromTree(this.workspace.values, key),
      folder: folderLayer ? getFromTree(folderLayer.values, key) : undefined,
      userLanguage: inLanguage(this.user),
      workspaceLanguage: inLanguage(this.workspace),
      folderLanguage: inLanguage(folderLayer),
      value: this.get(key, { language, resource: folder }),
    };
  }

  /** Errors of a settings file, if it does not parse. */
  hasErrors(target: ConfigTarget, folder?: string): boolean {
    const contents = target === "user" ? this.user : target === "workspace" ? this.workspace : this.folders.find((f) => f.folder === folder)?.contents;
    return (contents?.errors.length ?? 0) > 0;
  }

  async loadUser(path: string): Promise<void> {
    const text = (await readTextFile(path)) ?? "";
    this.files.user = { path, text };
    this.replace(() => (this.user = parseSettings(text)));
  }

  /**
   * Workspace settings: a folder's `.vscode/settings.json`, the `settings`
   * of a `.code-workspace` file (`section` "settings"), or none.
   */
  async loadWorkspace(path: string | undefined, section?: string): Promise<void> {
    const text = path ? ((await readTextFile(path)) ?? "") : "";
    this.files.workspace = path ? { path, text, section } : undefined;
    this.replace(() => (this.workspace = parseSettings(settingsText(text, section), this.forbidden("workspace"))));
  }

  /** Each folder's own settings in a multi-root workspace; they apply to files inside it. */
  async loadFolders(folders: readonly { folder: string; path: string }[]): Promise<void> {
    const loaded = await Promise.all(folders.map(async (f) => ({ ...f, text: (await readTextFile(f.path).catch(() => null)) ?? "" })));
    this.folderFiles = new Map(loaded.map((f) => [f.folder, { path: f.path, text: f.text }]));
    this.replace(() => {
      this.folders = loaded.map((f) => ({ folder: f.folder, contents: parseSettings(f.text, this.forbidden("folder")) }));
    });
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
      this.replace(() => {
        this.folders = this.folders.map((f) => (f.folder === folder ? { folder, contents: parseSettings(text, this.forbidden("folder")) } : f));
      });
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
    if (!file) throw new Error(`There are no ${target} settings to change.`);
    const path = [...(file.section ? [file.section] : []), ...(language ? [`[${language}]`] : []), ...(typeof key === "string" ? [key] : key)];
    // Workspace files use tabs, as VS Code writes them.
    const formattingOptions: FormattingOptions = file.section ? { insertSpaces: false, tabSize: 4, eol: "\n" } : { insertSpaces: true, tabSize: 4, eol: "\n" };
    const edits = modify(file.text || "{}", path, value, { formattingOptions });
    const text = applyEdits(file.text || "{}", edits);
    await (this.writer ?? ((path, t) => writeTextFile(path, t, { mkdirp: true })))(file.path, text);
    file.text = text;
    const contents = parseSettings(settingsText(text, file.section), this.forbidden(target));
    this.replace(() => {
      if (target === "user") this.user = contents;
      else if (target === "workspace") this.workspace = contents;
      else this.folders = this.folders.map((f) => (f.folder === folder ? { folder: f.folder, contents } : f));
    });
  }

  private layersFor(resource: string | undefined): SettingsContents[] {
    const layers = [this.defaults, this.user, this.workspace];
    if (resource) {
      // The innermost folder containing the resource contributes its settings.
      const folder = this.folders
        .filter((f) => isEqualOrParent(resource, f.folder))
        .sort((a, b) => b.folder.length - a.folder.length)[0];
      if (folder) layers.push(folder.contents);
    }
    return layers;
  }

  private replace(change: () => void): void {
    const before = resolve(this.layersFor(undefined));
    const beforeOverrides = this.overrideSnapshot();
    change();
    const after = resolve(this.layersFor(undefined));
    const keys = changedKeys(before, after);
    // A change inside a language section affects that setting, too.
    if (beforeOverrides !== this.overrideSnapshot()) {
      for (const layer of [this.user, this.workspace]) {
        for (const tree of layer.overrides.values()) keys.push(...Object.keys(flatten(tree)));
      }
    }
    if (keys.length === 0) return;
    this.version.value++;
    this.changeEmitter.fire({ keys, affects: (section) => affects(keys, section) });
  }

  private overrideSnapshot(): string {
    const languages = (c: SettingsContents) => JSON.stringify([...c.overrides.entries()]);
    return languages(this.user) + languages(this.workspace) + this.folders.map((f) => languages(f.contents)).join();
  }
}

function flatten(tree: Record<string, unknown>, prefix = "", out: Record<string, unknown> = {}) {
  for (const [key, value] of Object.entries(tree)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "object" && value !== null && !Array.isArray(value)) flatten(value as Record<string, unknown>, full, out);
    else out[full] = value;
  }
  return out;
}

export const configuration = new Configuration();
