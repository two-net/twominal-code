// Quick Open (⌘P): files of the workspace by fuzzy match, recently opened
// first. "file:12" or "file:12:4" opens at a line and column.

import { fuzzyMatch, type Range } from "../../base/filters";
import { t } from "../../base/l10n";
import { parseFileQuery, splitRanges } from "./queries";
import { basename, dirname, join } from "../../base/paths";
import { fileIndexQuery, stat } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { settingValue } from "../config/settingValue";
import { editors } from "../editor/editors";
import { recentlyOpened } from "../editor/history";
import { tildify } from "../ui/paths";
import { product } from "../product";
import { folderOf, workspaceFolders, workspaceRelative } from "../workspace";
import { currentQuickInput, quickInput, registerQuickAccessProvider, type QuickPickItem } from "./quickinput";

interface FileItem extends QuickPickItem {
  path: string;
}

const RESULT_LIMIT = 100;

/** The folder a file is in, as Quick Open shows it: "folder • src/lib" with several folders. */
function describePrefix(path: string): string {
  const folder = folderOf(path);
  if (!folder || workspaceFolders.peek().length <= 1) return "";
  const rel = workspaceRelative(path) ?? "";
  return rel.includes("/") ? `${folder.name} • ` : folder.name;
}

function describe(path: string): string {
  const rel = workspaceRelative(path);
  if (rel !== undefined) {
    const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    return describePrefix(path) + dir;
  }
  return tildify(dirname(path));
}

/** Highlights in the description move past the folder's name. */
function shifted(path: string, ranges: { label?: Range[]; description?: Range[] }) {
  const offset = describePrefix(path).length;
  if (!offset || !ranges.description) return ranges;
  return { ...ranges, description: ranges.description.map(([a, b]) => [a + offset, b + offset] as Range) };
}

function item(path: string, ranges?: { label?: Range[]; description?: Range[] }): FileItem {
  return { path, label: basename(path), description: describe(path), icon: { path }, highlights: ranges };
}

async function provide(filter: string, token: { cancelled: boolean }): Promise<QuickPickItem[]> {
  const { query } = parseFileQuery(filter.trim());
  const folders = workspaceFolders.peek();
  const history = recentlyOpened.value;
  if (!query.trim()) {
    const items = history.map((p) => item(p));
    if (items[0]) items[0] = { ...items[0], separator: t("recently opened") };
    return items;
  }
  const seen = new Set<string>();
  const recent: FileItem[] = [];
  if (settingValue("search.quickOpen.includeHistory", true)) {
    const scored: { item: FileItem; score: number }[] = [];
    for (const path of history) {
      const name = fuzzyMatch(query.replace(/\s+/g, ""), basename(path));
      const rel = workspaceRelative(path) ?? path;
      const whole = name ? undefined : fuzzyMatch(query.replace(/\s+/g, ""), rel);
      if (!name && !whole) continue;
      seen.add(path);
      scored.push({
        item: item(path, name ? { label: name.ranges } : whole ? shifted(path, splitRanges(rel, whole.ranges)) : undefined),
        score: (name?.score ?? 0) * 2 + (whole?.score ?? 0),
      });
    }
    scored.sort((a, b) => b.score - a.score);
    recent.push(...scored.map((s) => s.item));
  }
  const results: FileItem[] = [];
  // An absolute path, or one from the home folder, opens as it is.
  if (/^(\/|~\/|[a-zA-Z]:[\\/])/.test(query)) {
    const home = product.paths.homeDir;
    const path = query.startsWith("~/") && home ? join(home, query.slice(2)) : query;
    const info = await stat(path).catch(() => undefined);
    if (info?.kind === "file" && !seen.has(path)) {
      seen.add(path);
      results.push(item(path));
    }
  }
  if (folders.length) {
    // Every folder's best files, ranked together.
    const found = await Promise.all(
      folders.map((f) =>
        fileIndexQuery(f.path, query, RESULT_LIMIT).then(
          (r) => r.matches.map((m) => ({ ...m, folder: f.path })),
          () => [],
        ),
      ),
    );
    if (token.cancelled) return [];
    const matches = found.flat().sort((a, b) => b.score - a.score || a.path.length - b.path.length);
    for (const match of matches.slice(0, RESULT_LIMIT)) {
      const path = join(match.folder, match.path);
      if (seen.has(path)) continue;
      seen.add(path);
      results.push(item(path, shifted(path, splitRanges(match.path, match.ranges))));
    }
  }
  if (recent[0]) recent[0] = { ...recent[0], separator: t("recently opened") };
  if (results[0]) results[0] = { ...results[0], separator: recent.length ? t("file results") : undefined };
  return [...recent, ...results];
}

async function accept(chosen: QuickPickItem, sideways: boolean, value: string): Promise<void> {
  const { path } = chosen as FileItem;
  const { line, column } = parseFileQuery(value.trim());
  const selection = line ? { startLineNumber: line, startColumn: column ?? 1, endLineNumber: line, endColumn: column ?? 1 } : undefined;
  const preview = settingValue("workbench.editor.enablePreviewFromQuickOpen", false);
  let group = editors.activeGroup.value;
  if (sideways) group = editors.neighbourOf(group, "right") ?? editors.splitGroup(group, "right", false);
  await editors.openFile(path, { group, preview, selection });
}

export function startFilesQuickAccess(): void {
  let lastValue = "";
  registerQuickAccessProvider({
    prefix: "",
    placeholder: t("Search files by name (append : to go to line or @ to go to symbol)"),
    help: t("Go to File"),
    provide: (filter, token) => {
      lastValue = filter;
      // "file@symbol" and "file:line" are handled by other providers after the file opens.
      return provide(filter, token);
    },
    accept: (chosen, { sideways }) => void accept(chosen, sideways, lastValue),
  });
  registerCommand({
    id: "workbench.action.quickOpen",
    title: t("Go to File..."),
    run: (prefix?: string) => {
      // ⌘P again while it shows files moves down the list, as in VS Code.
      if (prefix === undefined && currentQuickInput.value?.accessPrefix?.() === "") quickInput.navigate(1);
      else quickInput.show(typeof prefix === "string" ? prefix : "");
    },
  });
}
