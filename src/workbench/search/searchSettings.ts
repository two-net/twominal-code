// Settings for finding files and text in the workspace. Defaults are VS Code's.

import { t } from "../../base/l10n";
import { registerSettings, type SettingSchema } from "../config/schema";

const SEARCH: SettingSchema[] = [
  {
    key: "search.exclude",
    type: "object",
    default: { "**/node_modules": true, "**/bower_components": true, "**/*.code-search": true },
    description:
      t("Configure glob patterns for excluding files and folders in fulltext searches and file search in quick open. To exclude files from the recently opened list in quick open, patterns must be absolute. Inherits all glob patterns from the `files.exclude` setting."),
    scope: "resource",
    category: t("Features › Search"),
  },
  {
    key: "search.useIgnoreFiles",
    type: "boolean",
    default: true,
    description: t("Controls whether to use `.gitignore` and `.ignore` files when searching for files."),
    scope: "resource",
    category: t("Features › Search"),
  },
  {
    key: "search.useGlobalIgnoreFiles",
    type: "boolean",
    default: false,
    description: t("Controls whether to use your global gitIgnore file (for example, from `$HOME/.config/git/ignore`) when searching for files. Requires `search.useIgnoreFiles` to be enabled."),
    scope: "resource",
    category: t("Features › Search"),
  },
  {
    key: "search.useParentIgnoreFiles",
    type: "boolean",
    default: false,
    description: t("Controls whether to use `.gitignore` and `.ignore` files in parent directories when searching for files. Requires `search.useIgnoreFiles` to be enabled."),
    scope: "resource",
    category: t("Features › Search"),
  },
  {
    key: "search.followSymlinks",
    type: "boolean",
    default: true,
    description: t("Controls whether to follow symlinks while searching."),
    scope: "resource",
    category: t("Features › Search"),
  },
  {
    key: "search.quickOpen.includeHistory",
    type: "boolean",
    default: true,
    description: t("Whether to include results from recently opened files in the file results for Quick Open."),
    scope: "window",
    category: t("Features › Search"),
  },
  {
    key: "search.maxResults",
    type: "number",
    default: 20000,
    description: t("Controls the maximum number of search results, this can be set to `null` (empty) to return unlimited results."),
    scope: "window",
    category: t("Features › Search"),
  },
  {
    key: "search.searchOnType",
    type: "boolean",
    default: true,
    description: t("Search all files as you type."),
    scope: "window",
    category: t("Features › Search"),
  },
  {
    key: "search.searchOnTypeDebouncePeriod",
    type: "number",
    default: 300,
    description: t("When `search.searchOnType` is enabled, controls the timeout in milliseconds between a character being typed and the search starting."),
    scope: "window",
    category: t("Features › Search"),
  },
  {
    key: "search.smartCase",
    type: "boolean",
    default: false,
    description: t("Search case-insensitively if the pattern is all lowercase, otherwise, search case-sensitively."),
    scope: "window",
    category: t("Features › Search"),
  },
  {
    key: "search.seedWithNearestWord",
    type: "boolean",
    default: false,
    description: t("Enable seeding search from the word nearest the cursor when the active editor has no selection."),
    scope: "window",
    category: t("Features › Search"),
  },
  {
    key: "search.collapseResults",
    type: "string",
    default: "alwaysExpand",
    enum: ["auto", "alwaysCollapse", "alwaysExpand"],
    enumDescriptions: [
      t("Files with less than 10 results are expanded. Others are collapsed."),
      "",
      "",
    ],
    description: t("Controls whether the search results will be collapsed or expanded."),
    scope: "window",
    category: t("Features › Search"),
  },
  {
    key: "search.showLineNumbers",
    type: "boolean",
    default: false,
    description: t("Controls whether to show line numbers for search results."),
    scope: "window",
    category: t("Features › Search"),
  },
  {
    key: "search.useReplacePreview",
    type: "boolean",
    default: true,
    description: t("Controls whether to open Replace Preview when selecting or replacing a match."),
    scope: "window",
    category: t("Features › Search"),
  },
  {
    key: "search.sortOrder",
    type: "string",
    default: "default",
    enum: ["default", "fileNames", "type", "countDescending", "countAscending"],
    enumDescriptions: [
      t("Results are sorted by folder and file names, in alphabetical order."),
      t("Results are sorted by file names ignoring folder order, in alphabetical order."),
      t("Results are sorted by file extensions, in alphabetical order."),
      t("Results are sorted by count per file, in descending order."),
      t("Results are sorted by count per file, in ascending order."),
    ],
    description: t("Controls sorting order of search results."),
    scope: "window",
    category: t("Features › Search"),
  },
];

export function registerSearchSettings(): void {
  registerSettings(SEARCH);
}
