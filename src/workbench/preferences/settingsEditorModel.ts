// How the Settings editor names, groups and finds settings, apart from the
// editor so it can be tested on its own.

import { t } from "../../base/l10n";
import { typesOf, type SettingSchema } from "../config/schema";

/** "fontSize" → "Font Size"; "useIgnoreFiles" → "Use Ignore Files". */
export function wordify(part: string): string {
  const words = part
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_-]+/)
    .filter(Boolean);
  return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
}

/**
 * A setting's label as VS Code shows it: "files.autoSave" is "Files: Auto
 * Save", "search.quickOpen.includeHistory" is "Search › Quick Open: Include
 * History".
 */
export function settingLabel(key: string): { category: string; title: string } {
  const parts = key.split(".");
  const title = wordify(parts.pop() ?? key);
  return { category: parts.map(wordify).join(" › "), title };
}

export interface TocNode {
  /** The full category, e.g. "Text Editor › Files". */
  id: string;
  label: string;
  children: TocNode[];
  count: number;
}

/** The table of contents: top-level categories and their sub-categories, in order of first appearance. */
export function tableOfContents(settings: readonly SettingSchema[]): TocNode[] {
  const roots: TocNode[] = [];
  const find = (list: TocNode[], id: string, label: string) => {
    let node = list.find((n) => n.id === id);
    if (!node) {
      node = { id, label, children: [], count: 0 };
      list.push(node);
    }
    return node;
  };
  for (const setting of settings) {
    const [top, ...rest] = setting.category.split(" › ");
    const root = find(roots, top, top);
    root.count++;
    if (rest.length) find(root.children, setting.category, rest.join(" › ")).count++;
  }
  return roots;
}

export interface SettingsQuery {
  words: string[];
  modifiedOnly: boolean;
  /** `@lang:python`: change the python section. */
  language?: string;
  /** `@id:files.autoSave`: just these. */
  ids: string[];
  /** `@ext:publisher.name`: those of one extension, in lower case. */
  extension?: string;
}

export function parseSettingsQuery(text: string): SettingsQuery {
  const query: SettingsQuery = { words: [], modifiedOnly: false, ids: [] };
  for (const token of text.trim().split(/\s+/).filter(Boolean)) {
    const lower = token.toLowerCase();
    if (lower === "@modified") query.modifiedOnly = true;
    else if (lower.startsWith("@lang:")) query.language = token.slice(6) || undefined;
    else if (lower.startsWith("@id:")) query.ids.push(...token.slice(4).split(",").filter(Boolean));
    else if (lower.startsWith("@ext:")) query.extension = lower.slice(5) || undefined;
    else query.words.push(lower);
  }
  return query;
}

/** The settings `query` finds; `isModified` says whether one is set anywhere. */
export function filterSettings(settings: readonly SettingSchema[], query: SettingsQuery, isModified: (key: string) => boolean): SettingSchema[] {
  return settings.filter((setting) => {
    if (query.ids.length && !query.ids.includes(setting.key)) return false;
    if (query.extension && setting.extension?.toLowerCase() !== query.extension) return false;
    // One that is not to be used any more is shown to those who use it.
    if ((query.modifiedOnly || setting.deprecated) && !isModified(setting.key)) return false;
    if (query.language && setting.scope !== "language-overridable") return false;
    if (query.words.length === 0) return true;
    const { category, title } = settingLabel(setting.key);
    const haystack = [setting.key, category, title, setting.category, setting.description, ...(setting.enum ?? []).map(String), ...(setting.enumDescriptions ?? [])]
      .join(" ")
      .toLowerCase();
    return query.words.every((w) => haystack.includes(w));
  });
}

/** Whether a value typed for a number setting is acceptable; the message says why not. */
export function validateNumber(setting: SettingSchema, text: string): { value?: number; error?: string } {
  if (text.trim() === "") return { error: t("Value must be a number.") };
  const value = Number(text);
  if (!Number.isFinite(value)) return { error: t("Value must be a number.") };
  if (!typesOf(setting).includes("number") && !Number.isInteger(value)) return { error: t("Value must be an integer.") };
  if (setting.minimum !== undefined && value < setting.minimum) return { error: t("Value must be greater than or equal to {0}.", setting.minimum) };
  if (setting.maximum !== undefined && value > setting.maximum) return { error: t("Value must be less than or equal to {0}.", setting.maximum) };
  return { value };
}
