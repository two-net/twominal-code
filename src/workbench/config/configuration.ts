// The configuration service: default, user, workspace and folder layers,
// resolved per resource and language, with change events. Writes go through
// jsonc-parser edits, so comments and formatting in settings files survive.

import { applyEdits, modify } from "jsonc-parser";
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
import { defaultsText, onDidRegisterSettings } from "./schema";

export type ConfigTarget = "user" | "workspace";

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

const empty = (): SettingsContents => parseSettings("");

class Configuration {
  private defaults = empty();
  private user = empty();
  private workspace = empty();
  private folders: FolderLayer[] = [];
  private files: Partial<Record<ConfigTarget, { path: string; text: string }>> = {};
  private readonly changeEmitter = new Emitter<ConfigurationChangeEvent>();
  readonly onDidChange = this.changeEmitter.event;
  /** Bumped on every change, for components that read settings while rendering. */
  readonly version = signal(0);

  constructor() {
    this.defaults = parseSettings(defaultsText());
    onDidRegisterSettings(() => this.replace(() => (this.defaults = parseSettings(defaultsText()))));
  }

  get<T>(key: string, scope: ConfigScope = {}): T {
    return getFromTree(resolve(this.layersFor(scope.resource), scope.language), key) as T;
  }

  /**
   * The value in each layer, for the settings editor; with `language`, the
   * values in that language's sections too.
   */
  inspect(key: string, language?: string) {
    const inLanguage = (c: SettingsContents) => (language ? getFromTree(c.overrides.get(language) ?? {}, key) : undefined);
    return {
      default: getFromTree(this.defaults.values, key),
      user: getFromTree(this.user.values, key),
      workspace: getFromTree(this.workspace.values, key),
      userLanguage: inLanguage(this.user),
      workspaceLanguage: inLanguage(this.workspace),
      value: this.get(key, { language }),
    };
  }

  /** Errors of the user or workspace settings file, if it does not parse. */
  hasErrors(target: ConfigTarget): boolean {
    return (target === "user" ? this.user : this.workspace).errors.length > 0;
  }

  async loadUser(path: string): Promise<void> {
    const text = (await readTextFile(path)) ?? "";
    this.files.user = { path, text };
    this.replace(() => (this.user = parseSettings(text)));
  }

  /** Workspace settings: a folder's `.vscode/settings.json` (or none). */
  async loadWorkspace(path: string | undefined): Promise<void> {
    const text = path ? ((await readTextFile(path)) ?? "") : "";
    this.files.workspace = path ? { path, text } : undefined;
    this.replace(() => (this.workspace = parseSettings(text)));
  }

  setFolders(folders: { folder: string; text: string }[]): void {
    this.replace(() => {
      this.folders = folders.map((f) => ({ folder: f.folder, contents: parseSettings(f.text) }));
    });
  }

  private writer: SettingsFileWriter | undefined;

  setWriter(writer: SettingsFileWriter): void {
    this.writer = writer;
  }

  /** Reads the user or workspace file again, after a change on disk. */
  async reload(target: ConfigTarget): Promise<void> {
    const path = this.files[target]?.path;
    if (!path) return;
    if (target === "user") await this.loadUser(path);
    else await this.loadWorkspace(path);
  }

  settingsPath(target: ConfigTarget): string | undefined {
    return this.files[target]?.path;
  }

  /**
   * Writes a value to the user or workspace settings file, keeping its
   * comments and formatting. `undefined` removes the key. With `language`,
   * it goes in that language's section ("[python]").
   */
  async update(key: string, value: unknown, target: ConfigTarget = "user", language?: string): Promise<void> {
    const file = this.files[target];
    if (!file) throw new Error(`There are no ${target} settings to change.`);
    const path = language ? [`[${language}]`, key] : [key];
    const edits = modify(file.text || "{}", path, value, {
      formattingOptions: { insertSpaces: true, tabSize: 4, eol: "\n" },
    });
    const text = applyEdits(file.text || "{}", edits);
    await (this.writer ?? ((path, t) => writeTextFile(path, t, { mkdirp: true })))(file.path, text);
    file.text = text;
    const contents = parseSettings(text);
    this.replace(() => {
      if (target === "user") this.user = contents;
      else this.workspace = contents;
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
