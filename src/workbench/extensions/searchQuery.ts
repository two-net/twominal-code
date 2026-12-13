// What can be typed into the search box of the Extensions view: words, and
// VS Code's filters such as `@installed` or `@category:themes`.

import type { ExtensionSort } from "../../platform/ipc";

/** Filters over what is installed or recommended. Without one, the registry is searched. */
export type LocalFilter = "installed" | "builtin" | "enabled" | "disabled" | "updates" | "recommended";

export interface ExtensionQuery {
  text: string;
  /** Asked for by name, each with `@id:`. */
  ids: string[];
  filter: LocalFilter | undefined;
  category: string | undefined;
  sort: ExtensionSort | undefined;
}

const FILTERS: Readonly<Record<string, LocalFilter>> = {
  installed: "installed",
  builtin: "builtin",
  enabled: "enabled",
  disabled: "disabled",
  updates: "updates",
  outdated: "updates",
  recommended: "recommended",
  "recommended:workspace": "recommended",
};

const SORTS: Readonly<Record<string, ExtensionSort>> = {
  installs: "downloadCount",
  rating: "rating",
  updateddate: "timestamp",
  publisheddate: "timestamp",
  relevance: "relevance",
};

/** The categories of VS Code's manifests, as the registry knows them. */
export const CATEGORIES = [
  "AI",
  "Azure",
  "Chat",
  "Data Science",
  "Debuggers",
  "Education",
  "Extension Packs",
  "Formatters",
  "Keymaps",
  "Language Packs",
  "Linters",
  "Machine Learning",
  "Notebooks",
  "Other",
  "Programming Languages",
  "SCM Providers",
  "Snippets",
  "Testing",
  "Themes",
  "Visualization",
] as const;

export function parseQuery(text: string): ExtensionQuery {
  const query: ExtensionQuery = { text: "", ids: [], filter: undefined, category: undefined, sort: undefined };
  const words = text.replace(/@(\w+)(?::(?:"([^"]*)"?|(\S*)))?/g, (whole, name: string, quoted?: string, plain?: string) => {
    const value = (quoted ?? plain ?? "").trim();
    const key = name.toLowerCase();
    const filter = FILTERS[value ? `${key}:${value.toLowerCase()}` : key];
    if (filter) query.filter = filter;
    else if (key === "sort") query.sort = SORTS[value.toLowerCase()] ?? query.sort;
    else if (key === "category") query.category = CATEGORIES.find((c) => c.toLowerCase() === value.toLowerCase()) ?? (value || undefined);
    else if (key === "popular") query.sort = "downloadCount";
    else if (key === "id") query.ids.push(...(value ? [value] : []));
    else return whole;
    return " ";
  });
  query.text = words.replace(/\s+/g, " ").trim();
  return query;
}

/** A query's text with another `@sort:` or `@category:`, or without it. */
export function withPart(text: string, part: "sort" | "category", value: string | undefined): string {
  const rest = text
    .replace(new RegExp(`@${part}(:("[^"]*"?|\\S*))?`, "gi"), " ")
    .replace(/\s+/g, " ")
    .trim();
  const added = value === undefined ? "" : `@${part}:${/\s/.test(value) ? `"${value}"` : value.toLowerCase()}`;
  return [rest, added].filter(Boolean).join(" ");
}

/** 10157772 becomes "10.2M". */
export function shortCount(count: number): string {
  if (count < 1000) return String(count);
  if (count < 999_500) return `${Math.round(count / 1000)}K`;
  return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}
