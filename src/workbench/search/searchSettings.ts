// Settings for finding files and text in the workspace. Defaults are VS Code's.

import { registerSettings, type SettingSchema } from "../config/schema";

const SEARCH: SettingSchema[] = [
  {
    key: "search.exclude",
    type: "object",
    default: { "**/node_modules": true, "**/bower_components": true, "**/*.code-search": true },
    description:
      "Configure glob patterns for excluding files and folders in fulltext searches and file search in quick open. To exclude files from the recently opened list in quick open, patterns must be absolute. Inherits all glob patterns from the `files.exclude` setting.",
    scope: "resource",
    category: "Features › Search",
  },
  {
    key: "search.useIgnoreFiles",
    type: "boolean",
    default: true,
    description: "Controls whether to use `.gitignore` and `.ignore` files when searching for files.",
    scope: "resource",
    category: "Features › Search",
  },
  {
    key: "search.useGlobalIgnoreFiles",
    type: "boolean",
    default: false,
    description: "Controls whether to use your global gitIgnore file (for example, from `$HOME/.config/git/ignore`) when searching for files. Requires `search.useIgnoreFiles` to be enabled.",
    scope: "resource",
    category: "Features › Search",
  },
  {
    key: "search.useParentIgnoreFiles",
    type: "boolean",
    default: false,
    description: "Controls whether to use `.gitignore` and `.ignore` files in parent directories when searching for files. Requires `search.useIgnoreFiles` to be enabled.",
    scope: "resource",
    category: "Features › Search",
  },
  {
    key: "search.followSymlinks",
    type: "boolean",
    default: true,
    description: "Controls whether to follow symlinks while searching.",
    scope: "resource",
    category: "Features › Search",
  },
  {
    key: "search.quickOpen.includeHistory",
    type: "boolean",
    default: true,
    description: "Whether to include results from recently opened files in the file results for Quick Open.",
    scope: "window",
    category: "Features › Search",
  },
];

export function registerSearchSettings(): void {
  registerSettings(SEARCH);
}
