// The Search view container, its commands, context keys and settings.

import { effect } from "@preact/signals";
import { t } from "../../base/l10n";
import { relative } from "../../base/paths";
import { registerCommand } from "../commands";
import { createContextKey } from "../context";
import { settingValue } from "../config/settingValue";
import { editors } from "../editor/editors";
import { explorer } from "../explorer/explorer";
import { layout } from "../layout/layout";
import { openViewContainer, registerViewContainer } from "../views/views";
import { folderOf, workspaceFolders } from "../workspace";
import { searchModel } from "./searchModel";
import { registerSearchSettings } from "./searchSettings";
import { rememberSearch, SearchActions, SearchView } from "./SearchView";
import { fileKey, openFileResult, openMatch, searchView } from "./searchViewState";

export const SEARCH_ID = "workbench.view.search";

/** What `workbench.action.findInFiles` takes, as in VS Code. */
interface FindInFilesArgs {
  query?: string;
  replace?: string;
  triggerSearch?: boolean;
  filesToInclude?: string;
  filesToExclude?: string;
  isRegex?: boolean;
  isCaseSensitive?: boolean;
  matchWholeWord?: boolean;
  preserveCase?: boolean;
  useExcludeSettingsAndIgnoreFiles?: boolean;
  onlyOpenEditors?: boolean;
  showIncludesExcludes?: boolean;
}

/** The editor's selection, or the word at the cursor if `search.seedWithNearestWord`. */
function seedFromEditor(): string | undefined {
  const editor = editors.activeCodeEditor();
  const model = editor?.getModel();
  const selection = editor?.getSelection();
  if (!editor || !model || !selection) return undefined;
  if (!selection.isEmpty()) {
    if (selection.startLineNumber !== selection.endLineNumber) return undefined;
    return model.getValueInRange(selection);
  }
  if (!settingValue("search.seedWithNearestWord", false)) return undefined;
  return model.getWordAtPosition(selection.getStartPosition())?.word;
}

function showSearch(replace: boolean, args: FindInFilesArgs = {}): void {
  openViewContainer(SEARCH_ID, false);
  let seeded = args.query;
  if (seeded === undefined) {
    seeded = seedFromEditor();
    // Text from the editor is found as it is, in a regular expression too.
    if (seeded !== undefined && (args.isRegex ?? searchModel.isRegExp.peek())) seeded = seeded.replace(/[\\^$.*+?()[\]{}|-]/g, "\\$&");
  }
  if (seeded !== undefined) searchModel.pattern.value = seeded;
  if (args.replace !== undefined) searchModel.replaceText.value = args.replace;
  if (args.isRegex !== undefined) searchModel.isRegExp.value = args.isRegex;
  if (args.isCaseSensitive !== undefined) searchModel.isCaseSensitive.value = args.isCaseSensitive;
  if (args.matchWholeWord !== undefined) searchModel.isWordMatch.value = args.matchWholeWord;
  if (args.preserveCase !== undefined) searchModel.preserveCase.value = args.preserveCase;
  if (args.filesToInclude !== undefined) searchModel.includes.value = args.filesToInclude;
  if (args.filesToExclude !== undefined) searchModel.excludes.value = args.filesToExclude;
  if (args.useExcludeSettingsAndIgnoreFiles !== undefined) searchModel.useExcludeSettings.value = args.useExcludeSettingsAndIgnoreFiles;
  if (args.onlyOpenEditors !== undefined) searchModel.onlyOpenEditors.value = args.onlyOpenEditors;
  if (args.showIncludesExcludes || args.filesToInclude || args.filesToExclude) searchModel.showDetails.value = true;
  if (replace) searchModel.replaceActive.value = true;
  // With text to replace in, Replace in Files goes to the replace box.
  const input = replace && searchModel.pattern.peek() ? "replace" : "search";
  searchView.focusRequest.value = { input, select: true };
  if (args.triggerSearch || (seeded !== undefined && settingValue("search.searchOnType", true))) void searchModel.search();
}

/** Searches again as the inputs change, after `search.searchOnTypeDebouncePeriod`. */
function startSearchOnType(): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let first = true;
  effect(() => {
    const pattern = searchModel.pattern.value;
    // Toggles search at once; typing waits a moment.
    const toggles = [searchModel.isRegExp.value, searchModel.isCaseSensitive.value, searchModel.isWordMatch.value, searchModel.useExcludeSettings.value, searchModel.onlyOpenEditors.value].join();
    const patterns = searchModel.includes.value + "\u0000" + searchModel.excludes.value;
    void toggles;
    void patterns;
    if (first) {
      first = false;
      return;
    }
    clearTimeout(timer);
    if (!settingValue("search.searchOnType", true)) return;
    const delay = pattern ? settingValue("search.searchOnTypeDebouncePeriod", 300) : 0;
    timer = setTimeout(() => {
      rememberSearch(searchModel.pattern.peek());
      void searchModel.search();
    }, delay);
  });
}

function startContextKeys(): void {
  const visible = createContextKey("searchViewletVisible", false);
  const viewletFocus = createContextKey("searchViewletFocus", false);
  const replaceActive = createContextKey("replaceActive", false);
  const hasResult = createContextKey("hasSearchResult", false);
  const fileMatchFocus = createContextKey("fileMatchFocus", false);
  const matchFocus = createContextKey("matchFocus", false);
  const fileOrMatch = createContextKey("fileMatchOrMatchFocus", false);
  const fileOrFolder = createContextKey("fileMatchOrFolderMatchFocus", false);
  const editable = createContextKey("isEditableItem", true);
  const searchState = createContextKey("searchState", "0");
  const active = createContextKey(`${SEARCH_ID}.active`, false);
  effect(() => {
    const isVisible = layout.sideBarVisible.value && layout.activeViewContainer.value === SEARCH_ID;
    visible.set(isVisible);
    active.set(isVisible);
    viewletFocus.set(searchView.viewFocused.value);
    replaceActive.set(searchModel.replaceActive.value);
    hasResult.set(searchModel.results.value.length > 0);
    const inList = searchView.listFocused.value;
    const row = searchView.focusedRow.value;
    fileMatchFocus.set(inList && row?.kind === "file");
    matchFocus.set(inList && row?.kind === "match");
    fileOrMatch.set(inList && !!row);
    fileOrFolder.set(inList && row?.kind === "file");
    editable.set(true);
    searchState.set(searchModel.searching.value ? "1" : "0");
  });
}

function toggle(signal: { value: boolean; peek(): boolean }) {
  return () => {
    signal.value = !signal.peek();
  };
}

function registerSearchCommands(): void {
  registerCommand({ id: "workbench.action.findInFiles", title: t("Find in Files"), category: t("Search"), run: (args?: FindInFilesArgs) => showSearch(false, args ?? {}) });
  registerCommand({ id: "workbench.action.replaceInFiles", title: t("Replace in Files"), category: t("Search"), run: (args?: FindInFilesArgs) => showSearch(true, args ?? {}) });
  registerCommand({
    id: "filesExplorer.findInFolder",
    title: t("Find in Folder..."),
    category: t("Search"),
    precondition: "filesExplorerFocus",
    run: (path?: string) => {
      const target = typeof path === "string" ? path : explorer.focused.peek()?.path;
      const folder = target ? folderOf(target) : undefined;
      if (!target || !folder) return;
      const rel = relative(folder.path, target) ?? "";
      // With several folders, "./name/..." says which one.
      const include = workspaceFolders.peek().length > 1 ? `./${[folder.name, rel].filter(Boolean).join("/")}` : rel ? `./${rel}` : "";
      showSearch(false, { filesToInclude: include, showIncludesExcludes: true });
    },
  });
  registerCommand({ id: "search.action.focusNextSearchResult", title: t("Focus Next Search Result"), category: t("Search"), precondition: "hasSearchResult", run: () => searchView.focusNextMatch(1) });
  registerCommand({ id: "search.action.focusPreviousSearchResult", title: t("Focus Previous Search Result"), category: t("Search"), precondition: "hasSearchResult", run: () => searchView.focusNextMatch(-1) });
  registerCommand({ id: "toggleSearchCaseSensitive", title: t("Toggle Match Case"), category: t("Search"), run: toggle(searchModel.isCaseSensitive) });
  registerCommand({ id: "toggleSearchWholeWord", title: t("Toggle Match Whole Word"), category: t("Search"), run: toggle(searchModel.isWordMatch) });
  registerCommand({ id: "toggleSearchRegex", title: t("Toggle Use Regular Expression"), category: t("Search"), run: toggle(searchModel.isRegExp) });
  registerCommand({ id: "toggleSearchPreserveCase", title: t("Toggle Preserve Case"), category: t("Search"), run: toggle(searchModel.preserveCase) });
  registerCommand({ id: "workbench.action.search.toggleQueryDetails", title: t("Toggle Query Details"), category: t("Search"), run: toggle(searchModel.showDetails) });
  registerCommand({ id: "twominal.search.toggleReplace", title: t("Show or Hide Replace"), category: t("Search"), run: toggle(searchModel.replaceActive) });
  registerCommand({ id: "twominal.search.toggleOnlyOpenEditors", title: t("Toggle Search Only in Open Editors"), category: t("Search"), run: toggle(searchModel.onlyOpenEditors) });
  registerCommand({ id: "twominal.search.toggleExcludeSettings", title: t("Toggle Use Exclude Settings and Ignore Files"), category: t("Search"), run: toggle(searchModel.useExcludeSettings) });
  registerCommand({ id: "search.action.refreshSearchResults", title: t("Refresh"), category: t("Search"), run: () => searchModel.search() });
  registerCommand({
    id: "search.action.clearSearchResults",
    title: t("Clear Search Results"),
    category: t("Search"),
    run: () => {
      searchModel.clear();
      searchView.focusRequest.value = { input: "search", select: false };
    },
  });
  registerCommand({ id: "search.action.collapseSearchResults", title: t("Collapse All"), category: t("Search"), run: () => searchView.setAllExpanded(false) });
  registerCommand({ id: "search.action.expandSearchResults", title: t("Expand All"), category: t("Search"), run: () => searchView.setAllExpanded(true) });
  registerCommand({ id: "search.action.cancel", title: t("Cancel Search"), category: t("Search"), precondition: "searchState != '0'", run: () => searchModel.cancel() });
  registerCommand({ id: "search.action.replaceAll", title: t("Replace All"), category: t("Search"), precondition: "replaceActive && hasSearchResult", run: () => searchModel.replaceAll() });
  registerCommand({
    id: "search.action.replaceAllInFile",
    title: t("Replace All in File"),
    category: t("Search"),
    precondition: "replaceActive && fileMatchFocus",
    run: () => {
      const row = searchView.focusedRow.peek();
      if (row) return searchModel.replaceFile(row.result.path);
    },
  });
  registerCommand({
    id: "search.action.replace",
    title: t("Replace"),
    category: t("Search"),
    precondition: "replaceActive && matchFocus",
    run: () => {
      const row = searchView.focusedRow.peek();
      if (row?.kind !== "match") return;
      // Focus moves on to the next row first.
      const rows = searchView.rows.peek();
      const next = rows[rows.indexOf(row) + 1];
      searchView.focused.value = next?.key;
      return searchModel.replaceMatch(row.result.path, row.match.id);
    },
  });
  registerCommand({
    id: "search.action.remove",
    title: t("Dismiss"),
    category: t("Search"),
    precondition: "fileMatchOrMatchFocus",
    run: () => {
      const row = searchView.focusedRow.peek();
      if (!row) return;
      const rows = searchView.rows.peek();
      const index = rows.indexOf(row);
      if (row.kind === "file") {
        const next = rows.slice(index + 1).find((r) => r.kind === "file");
        searchModel.dismissFile(row.result.path);
        searchView.focused.value = next?.key;
      } else {
        const next = rows[index + 1];
        searchModel.dismissMatch(row.result.path, row.match.id);
        searchView.focused.value = next?.key ?? fileKey(row.result.path);
      }
    },
  });
  registerCommand({
    id: "search.action.openResult",
    title: t("Open Result"),
    category: t("Search"),
    precondition: "fileMatchOrMatchFocus",
    run: () => {
      const row = searchView.focusedRow.peek();
      return row?.kind === "match" ? openMatch(row.result, row.match) : row && openFileResult(row.result);
    },
  });
}

export function startSearch(): void {
  registerSearchSettings();
  registerViewContainer({
    id: SEARCH_ID,
    title: t("Search"),
    icon: "search",
    order: 1,
    render: () => <SearchView />,
    actions: () => <SearchActions />,
  });
  registerSearchCommands();
  startContextKeys();
  startSearchOnType();
}
