// Settings as extensions read and write them (SRS EXT-6). Every layer is
// here as well as in the window, so reading one asks nobody.

import type * as vscode from "vscode";
import { getFromTree, isObject, isOverride, languagesOf, Settings, settingsIn, type ConfigScope, type ConfigurationChangeEvent, type SettingsContents, type SettingsLayers } from "../../../base/settingsModel";
import type { HostServices, SettingsData, SettingsTarget } from "../../protocol/services";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { isUri } from "./basics";
import { ConfigurationTarget } from "./enums";
import { EventEmitter } from "./events";

const contentsOf = ({ values, overrides }: SettingsData): SettingsContents => ({ values, overrides: new Map(Object.entries(overrides)), errors: [] });

/** A file, a document, a folder, or a language with or without a file. */
function scopeOf(scope: vscode.ConfigurationScope | null | undefined): ConfigScope {
  if (!scope) return {};
  const uri = isUri(scope) ? scope : (scope as { uri?: vscode.Uri }).uri;
  return { resource: uri?.scheme === "file" ? uri.fsPath : undefined, language: isUri(scope) ? undefined : (scope as { languageId?: string }).languageId };
}

export class ConfigurationPart {
  private readonly settings = new Settings();
  private readonly changed = new EventEmitter<ConfigurationChangeEvent>();
  /** Settings whose value can be an object. */
  private objects: ReadonlySet<string> = new Set();

  constructor(private readonly host: Host) {}

  readonly service: HostServices["configuration"] = {
    onChanged: ({ defaults, user, workspace, folders, objects }) => {
      if (objects) this.objects = new Set(objects);
      const change: Partial<SettingsLayers> = {
        ...(defaults && { defaults: contentsOf(defaults) }),
        ...(user && { user: contentsOf(user) }),
        ...(workspace && { workspace: contentsOf(workspace) }),
        ...(folders && { folders: folders.map(({ folder, contents }) => ({ folder, contents: contentsOf(contents) })) }),
      };
      const event = this.settings.replace(change);
      if (event) this.changed.fire(event);
    },
  };

  onDidChange(extension: Extension): vscode.Event<vscode.ConfigurationChangeEvent> {
    return (listener, thisArgs, disposables) =>
      extension.event(this.changed.event)((event) => listener.call(thisArgs, Object.freeze({ affectsConfiguration: (section: string, scope?: vscode.ConfigurationScope) => event.affects(section, scopeOf(scope).resource) })), undefined, disposables);
  }

  /** What is set for one language: "[python]", as it stands in a settings file. */
  private inLanguage(section: string, resource: string | undefined, layer?: keyof SettingsLayers): Record<string, unknown> | undefined {
    const trees = languagesOf(section)
      .map((language) => this.settings.sectionOf(language, resource, layer))
      .filter((tree) => tree !== undefined);
    return trees.length ? Object.assign({}, ...trees.map((tree) => settingsIn(tree, (key) => this.objects.has(key)))) : undefined;
  }

  get(section?: string, scope?: vscode.ConfigurationScope | null): vscode.WorkspaceConfiguration {
    const at = scopeOf(scope);
    const full = (key: string) => (section ? `${section}.${key}` : key);
    const { settings } = this;
    // What an extension holds on to stays as it was, so that it can compare.
    const tree = settings.valuesFor(at);
    const read = (key: string) => (isOverride(key) ? this.inLanguage(key, at.resource) : structuredClone(getFromTree(tree, key)));
    const own = {
      get: (key: string, otherwise?: unknown) => {
        const value = read(full(key));
        return value === undefined ? otherwise : value;
      },
      has: (key: string) => read(full(key)) !== undefined,
      inspect: (key: string) => {
        const name = full(key);
        if (isOverride(name)) {
          const of = (layer: keyof SettingsLayers) => this.inLanguage(name, at.resource, layer);
          return { key: name, defaultValue: of("defaults"), globalValue: of("user"), workspaceValue: of("workspace"), workspaceFolderValue: of("folders") };
        }
        const found = settings.inspect(name, at.language, settings.folderOf(at.resource)?.folder);
        const languageIds = settings.languagesWith(name);
        return {
          key: name,
          defaultValue: found.default,
          globalValue: found.user,
          workspaceValue: found.workspace,
          workspaceFolderValue: found.folder,
          defaultLanguageValue: found.defaultLanguage,
          globalLanguageValue: found.userLanguage,
          workspaceLanguageValue: found.workspaceLanguage,
          workspaceFolderLanguageValue: found.folderLanguage,
          languageIds: languageIds.length ? languageIds : undefined,
        };
      },
      update: async (key: string, value: unknown, target?: vscode.ConfigurationTarget | boolean | null, inLanguage?: boolean) => {
        const name = full(key);
        const found = settings.inspect(name, at.language);
        // Where nothing is said, a value goes where there is one already.
        const hasLanguage = found.userLanguage !== undefined || found.workspaceLanguage !== undefined || found.folderLanguage !== undefined;
        const language = (inLanguage ?? hasLanguage) ? at.language : undefined;
        await this.host.window.configuration.update(name, value, targetOf(target), { resource: at.resource, language });
      },
    };
    const values = section ? getFromTree(tree, section) : tree;
    // Values can be read as fields, too, but the methods come first.
    for (const key of isObject(values) ? Object.keys(values) : []) {
      if (!(key in own)) Object.defineProperty(own, key, { enumerable: true, get: () => read(full(key)) });
    }
    return Object.freeze(own) as vscode.WorkspaceConfiguration;
  }
}

function targetOf(target: vscode.ConfigurationTarget | boolean | null | undefined): SettingsTarget | undefined {
  if (target === true || target === ConfigurationTarget.Global) return "user";
  if (target === false || target === ConfigurationTarget.Workspace) return "workspace";
  return target === ConfigurationTarget.WorkspaceFolder ? "folder" : undefined;
}
