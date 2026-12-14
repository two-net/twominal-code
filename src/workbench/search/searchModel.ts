// The Search view's state: what to search for, the results, and replacing.
//
// Files open in editors are searched in memory, so unsaved changes count
// and win over the file on disk; the rest of the folder is searched in Rust.
// Results for files whose text is loaded follow their changes as they
// happen. Replacing goes through the editor core's workspace edit.

import { computed, signal } from "@preact/signals";
import { message } from "@tauri-apps/plugin-dialog";
import { USUAL_WORD_SEPARATORS } from "monaco-editor/editor/common/core/wordHelper";
import { matchGlob } from "../../base/glob";
import { plural, t } from "../../base/l10n";
import { basename, extname, relative } from "../../base/paths";
import type { monaco } from "../../editor-core/monaco";
import type { TextFile } from "../../editor-core/textFile";
import { textFiles } from "../../editor-core/textFiles";
import { applyWorkspaceEdit, type FileEdit, type TextEdit } from "../../editor-core/workspaceEdit";
import { errorMessage, searchText, type TextSearchMatch } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { editors, inputFile } from "../editor/editors";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { excludeSpecs, type GlobExpression } from "../quickinput/queries";
import { workspaceFolders } from "../workspace";
import { folderContaining } from "../workspaceFile";
import { buildReplacement, expandFolderPatterns } from "./searchPatterns";

export interface SearchMatch extends TextSearchMatch {
  id: number;
}

export interface SearchFileResult {
  path: string;
  matches: SearchMatch[];
}

/** A search as it ran: what the results shown answer. */
export interface SearchQuery {
  pattern: string;
  isRegExp: boolean;
  isCaseSensitive: boolean;
  isWordMatch: boolean;
  /** The folders searched, each with its include and exclude globs. */
  folders: { path: string; includes: string[]; excludes: string[] }[];
  /** Why the include or exclude patterns cannot be used. */
  patternError?: string;
  useExcludeSettings: boolean;
  onlyOpenEditors: boolean;
}

const PREVIEW_CHARS = 250;
let nextMatchId = 1;

function withIds(matches: TextSearchMatch[]): SearchMatch[] {
  return matches.map((m) => ({ ...m, id: nextMatchId++ }));
}

/** The range of a match in the editor's terms (from 1). */
export function matchRange(m: TextSearchMatch): monaco.IRange {
  return { startLineNumber: m.line + 1, startColumn: m.column + 1, endLineNumber: m.endLine + 1, endColumn: m.endColumn + 1 };
}

function rangeKey(r: monaco.IRange): string {
  return `${r.startLineNumber}:${r.startColumn}:${r.endLineNumber}:${r.endColumn}`;
}

function sortResults(results: SearchFileResult[]): SearchFileResult[] {
  const order = settingValue("search.sortOrder", "default");
  const byPath = (a: SearchFileResult, b: SearchFileResult) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const sorters: Record<string, (a: SearchFileResult, b: SearchFileResult) => number> = {
    default: byPath,
    fileNames: (a, b) => basename(a.path).localeCompare(basename(b.path)) || byPath(a, b),
    type: (a, b) => extname(a.path).localeCompare(extname(b.path)) || byPath(a, b),
    countDescending: (a, b) => b.matches.length - a.matches.length || byPath(a, b),
    countAscending: (a, b) => a.matches.length - b.matches.length || byPath(a, b),
  };
  return results.sort(sorters[order] ?? byPath);
}

/** `rel` or any folder above it matches `test`. */
function underMatch(rel: string, test: (path: string) => boolean): boolean {
  let path = rel;
  for (;;) {
    if (test(path)) return true;
    const slash = path.lastIndexOf("/");
    if (slash < 0) return false;
    path = path.slice(0, slash);
  }
}

class SearchModel {
  // What to search for.
  readonly pattern = signal("");
  readonly isRegExp = signal(false);
  readonly isCaseSensitive = signal(false);
  readonly isWordMatch = signal(false);
  readonly replaceActive = signal(false);
  readonly replaceText = signal("");
  readonly preserveCase = signal(false);
  readonly includes = signal("");
  readonly excludes = signal("");
  readonly useExcludeSettings = signal(true);
  readonly onlyOpenEditors = signal(false);
  readonly showDetails = signal(false);

  // What was found.
  readonly results = signal<readonly SearchFileResult[]>([]);
  readonly query = signal<SearchQuery | undefined>(undefined);
  readonly searching = signal(false);
  readonly limitHit = signal(false);
  readonly error = signal<string | undefined>(undefined);
  /** What the last Replace All did, shown until the next search. */
  readonly replacedMessage = signal<string | undefined>(undefined);
  readonly matchCount = computed(() => this.results.value.reduce((n, f) => n + f.matches.length, 0));

  private running: { cancel(): void } | undefined;
  private generation = 0;
  private watched = new WeakSet<TextFile>();
  private refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor() {
    // Results follow changes to files whose text is loaded.
    textFiles.files.subscribe((files) => {
      for (const file of files) {
        if (this.watched.has(file)) continue;
        this.watched.add(file);
        file.model.onDidChangeContent(() => this.scheduleRefresh(file));
      }
    });
  }

  private currentQuery(): SearchQuery {
    const expanded = expandFolderPatterns(this.includes.peek(), this.excludes.peek(), workspaceFolders.peek());
    return {
      pattern: this.pattern.peek(),
      isRegExp: this.isRegExp.peek(),
      isCaseSensitive: this.isCaseSensitive.peek() || (settingValue("search.smartCase", false) && /\p{Lu}/u.test(this.pattern.peek())),
      isWordMatch: this.isWordMatch.peek(),
      folders: expanded.folders,
      patternError: expanded.error,
      useExcludeSettings: this.useExcludeSettings.peek(),
      onlyOpenEditors: this.onlyOpenEditors.peek(),
    };
  }

  /** Whether `path` is one the query covers, by its patterns (not ignore files). */
  private covers(query: SearchQuery, path: string): boolean {
    // With no folder open, every open editor is searched.
    if (workspaceFolders.peek().length === 0) return true;
    const folder = folderContaining(query.folders, path);
    if (!folder || path === folder.path) return false;
    const rel = relative(folder.path, path) ?? path;
    if (folder.includes.length && !folder.includes.some((g) => matchGlob(g, rel))) return false;
    if (folder.excludes.some((g) => matchGlob(g, rel))) return false;
    if (query.useExcludeSettings) {
      const specs = excludeSpecs(this.excludeSettings("files.exclude", folder.path), this.excludeSettings("search.exclude", folder.path)).filter((s) => !s.when);
      if (underMatch(rel, (p) => specs.some((s) => matchGlob(s.pattern, p)))) return false;
    }
    return true;
  }

  private excludeSettings(key: string, folder: string): GlobExpression {
    return configuration.get<GlobExpression>(key, { resource: folder }) ?? {};
  }

  /** Text files shown in editors now. */
  private openFiles(): TextFile[] {
    const files = new Set<TextFile>();
    for (const group of editors.groups.value) {
      for (const entry of group.editors.value) {
        const file = inputFile(entry.input);
        if (file?.path) files.add(file);
      }
    }
    return [...files];
  }

  /** Searches one file's text in memory. */
  private searchModel(file: TextFile, query: SearchQuery, limit: number): SearchFileResult | undefined {
    if (!file.path || file.model.isDisposed()) return undefined;
    const model = file.model;
    const found = model.findMatches(query.pattern, false, query.isRegExp, query.isCaseSensitive, query.isWordMatch ? USUAL_WORD_SEPARATORS : null, false, limit);
    if (found.length === 0) return undefined;
    const matches = found.map(({ range }) => {
      const text = model.getLineContent(range.startLineNumber);
      const column = range.startColumn - 1;
      let previewColumn = 0;
      let preview = text;
      if (text.length > PREVIEW_CHARS) {
        previewColumn = Math.max(0, column - PREVIEW_CHARS / 5);
        preview = text.slice(previewColumn, previewColumn + PREVIEW_CHARS);
      }
      return { line: range.startLineNumber - 1, column, endLine: range.endLineNumber - 1, endColumn: range.endColumn - 1, preview, previewColumn };
    });
    return { path: file.path, matches: withIds(matches) };
  }

  /** Runs the search for what is in the inputs now. */
  async search(): Promise<void> {
    this.cancel();
    const run = ++this.generation;
    this.replacedMessage.value = undefined;
    this.error.value = undefined;
    this.limitHit.value = false;
    const query = this.currentQuery();
    if (!query.pattern) {
      this.query.value = undefined;
      this.results.value = [];
      return;
    }
    this.query.value = query;
    if (query.patternError) {
      this.results.value = [];
      this.error.value = query.patternError;
      return;
    }
    const max = settingValue("search.maxResults", 20000) || Number.MAX_SAFE_INTEGER;
    const byPath = new Map<string, SearchFileResult>();
    let count = 0;
    const open = this.openFiles().filter((f) => this.covers(query, f.path!));
    for (const file of open) {
      const result = this.searchModel(file, query, max - count);
      if (!result) continue;
      byPath.set(result.path, result);
      count += result.matches.length;
    }
    this.results.value = sortResults([...byPath.values()]);
    if (query.folders.length === 0 || query.onlyOpenEditors || count >= max) {
      this.limitHit.value = count >= max;
      return;
    }

    this.searching.value = true;
    let scheduled = false;
    const update = () => {
      scheduled = false;
      if (run === this.generation) this.results.value = sortResults([...byPath.values()]);
    };
    try {
      // One folder after another, sharing the result limit.
      for (const folder of query.folders) {
        if (run !== this.generation || count >= max) break;
        const get = <T>(key: string, fallback: T) => configuration.get<T>(key, { resource: folder.path }) ?? fallback;
        const settingsExcludes = query.useExcludeSettings ? excludeSpecs(this.excludeSettings("files.exclude", folder.path), this.excludeSettings("search.exclude", folder.path)) : [];
        const search = searchText(
          folder.path,
          { pattern: query.pattern, isRegExp: query.isRegExp, isCaseSensitive: query.isCaseSensitive, isWordMatch: query.isWordMatch },
          {
            excludes: [...settingsExcludes, ...folder.excludes.map((pattern) => ({ pattern }))],
            useIgnoreFiles: query.useExcludeSettings && get("search.useIgnoreFiles", true),
            useGlobalIgnoreFiles: query.useExcludeSettings && get("search.useGlobalIgnoreFiles", false),
            useParentIgnoreFiles: query.useExcludeSettings && get("search.useParentIgnoreFiles", false),
            followSymlinks: get("search.followSymlinks", true),
            includes: folder.includes,
            skip: open.map((f) => f.path!),
            maxResults: max - count,
            encoding: get<string>("files.encoding", "utf8"),
          },
          (files) => {
            if (run !== this.generation) return;
            for (const file of files) {
              // Nested folders: a file found twice counts once.
              if (byPath.has(file.path)) continue;
              byPath.set(file.path, { path: file.path, matches: withIds(file.matches) });
              count += file.matches.length;
            }
            if (!scheduled) {
              scheduled = true;
              requestAnimationFrame(update);
            }
          },
        );
        this.running = search;
        const summary = await search.done;
        if (run !== this.generation) return;
        if (summary.limitHit) this.limitHit.value = true;
      }
      if (run === this.generation && count >= max) this.limitHit.value = true;
    } catch (err) {
      if (run === this.generation) this.error.value = errorMessage(err);
    } finally {
      if (run === this.generation) {
        this.running = undefined;
        this.searching.value = false;
        update();
      }
    }
  }

  cancel(): void {
    this.running?.cancel();
    this.running = undefined;
    this.searching.value = false;
  }

  /** Clears the results and the inputs' search text. */
  clear(): void {
    this.cancel();
    this.generation++;
    this.pattern.value = "";
    this.replaceText.value = "";
    this.query.value = undefined;
    this.results.value = [];
    this.error.value = undefined;
    this.limitHit.value = false;
    this.replacedMessage.value = undefined;
  }

  private scheduleRefresh(file: TextFile): void {
    const path = file.path;
    const query = this.query.peek();
    if (!path || !query || this.searching.peek()) return;
    clearTimeout(this.refreshTimers.get(path));
    this.refreshTimers.set(
      path,
      setTimeout(() => {
        this.refreshTimers.delete(path);
        if (this.query.peek() !== query) return;
        const shown = this.results.peek().some((r) => r.path === path);
        // A file not in the results joins them only if it is open in an editor.
        if (!shown && !(this.openFiles().includes(file) && this.covers(query, path))) return;
        const result = this.searchModel(file, query, settingValue("search.maxResults", 20000) || Number.MAX_SAFE_INTEGER);
        const others = this.results.peek().filter((r) => r.path !== path);
        this.results.value = sortResults(result ? [...others, result] : others);
      }, 150),
    );
  }

  dismissFile(path: string): void {
    this.results.value = this.results.value.filter((r) => r.path !== path);
  }

  dismissMatch(path: string, id: number): void {
    this.results.value = this.results.value.flatMap((r) => {
      if (r.path !== path) return [r];
      const matches = r.matches.filter((m) => m.id !== id);
      return matches.length ? [{ ...r, matches }] : [];
    });
  }

  // ---- Replacing ----

  /** What replaces `matched` (with its groups, for a regular expression). */
  replacement(matched: string, groups: string[] | null): string {
    return buildReplacement(this.replaceText.peek(), matched, groups, !!this.query.peek()?.isRegExp, this.preserveCase.peek());
  }

  /** What replaces `matched` in the results list, where its groups are worked out again. */
  displayReplacement(matched: string): string {
    const query = this.query.peek();
    if (!query?.isRegExp) return this.replacement(matched, null);
    try {
      const found = new RegExp(query.pattern, query.isCaseSensitive ? "mu" : "imu").exec(matched);
      return this.replacement(matched, found ? found.map((g) => g ?? "") : null);
    } catch {
      return this.replacement(matched, null);
    }
  }

  /** Edits for the matches of `result` (or only `only`) in the file's text now. */
  editsFor(model: monaco.editor.ITextModel, result: SearchFileResult, only?: readonly SearchMatch[]): TextEdit[] {
    const query = this.query.peek();
    if (!query) return [];
    const wanted = new Set((only ?? result.matches).map((m) => rangeKey(matchRange(m))));
    const found = model.findMatches(query.pattern, false, query.isRegExp, query.isCaseSensitive, query.isWordMatch ? USUAL_WORD_SEPARATORS : null, true);
    return found
      .filter((f) => wanted.has(rangeKey(f.range)))
      .map((f) => ({ range: f.range, text: this.replacement(model.getValueInRange(f.range), f.matches) }));
  }

  private async fileEdits(results: readonly SearchFileResult[], only?: readonly SearchMatch[]): Promise<{ edits: FileEdit[]; failures: string[] }> {
    const edits: FileEdit[] = [];
    const failures: string[] = [];
    for (const result of results) {
      try {
        const file = await textFiles.open(result.path);
        edits.push({ path: result.path, edits: this.editsFor(file.model, result, only) });
      } catch (err) {
        failures.push(`${basename(result.path)}: ${errorMessage(err)}`);
      }
    }
    return { edits, failures };
  }

  private report(failures: readonly string[]): void {
    if (failures.length) notifications.error(plural(failures.length, "Could not replace in a file: {1}", "Could not replace in {0} files: {1}", failures.join("; ")));
  }

  /** Replaces every match shown, after asking. */
  async replaceAll(): Promise<void> {
    const results = this.results.peek();
    const count = this.matchCount.peek();
    if (!this.query.peek() || count === 0) return;
    const text = this.replaceText.peek();
    const occurrences = plural(count, "1 occurrence", "{0} occurrences");
    const files = plural(results.length, "1 file", "{0} files");
    const question = text ? t("Replace {0} across {1} with '{2}'?", occurrences, files, text) : t("Replace {0} across {1}?", occurrences, files);
    const answer = await message(question, { title: product.name, kind: "warning", buttons: { ok: t("Replace"), cancel: t("Cancel") } });
    if (answer !== t("Replace") && answer !== "Ok") return;
    const { edits, failures } = await this.fileEdits(results);
    const done = await applyWorkspaceEdit(edits);
    this.cancel();
    this.generation++;
    this.results.value = [];
    this.query.value = undefined;
    const replaced = plural(done.edits, "1 occurrence", "{0} occurrences");
    const within = plural(done.files, "1 file", "{0} files");
    this.replacedMessage.value = text ? t("Replaced {0} across {1} with '{2}'.", replaced, within, text) : t("Replaced {0} across {1}.", replaced, within);
    this.report([...failures, ...done.failures.map((f) => `${basename(f.path)}: ${errorMessage(f.error)}`)]);
    notifications.info(this.replacedMessage.value, {
      actions: [
        {
          label: t("Undo"),
          run: async () => {
            const undone = await done.undo();
            this.replacedMessage.value = undefined;
            if (undone < done.files) notifications.warn(plural(done.files - undone, "1 of the files changed since, so the replace was not undone there.", "{0} of the files changed since, so the replace was not undone there."));
            void this.search();
          },
        },
      ],
    });
  }

  async replaceFile(path: string): Promise<void> {
    const result = this.results.peek().find((r) => r.path === path);
    if (!result) return;
    const { edits, failures } = await this.fileEdits([result]);
    const done = await applyWorkspaceEdit(edits);
    this.report([...failures, ...done.failures.map((f) => errorMessage(f.error))]);
    this.dismissFile(path);
  }

  async replaceMatch(path: string, id: number): Promise<void> {
    const result = this.results.peek().find((r) => r.path === path);
    const match = result?.matches.find((m) => m.id === id);
    if (!result || !match) return;
    const { edits, failures } = await this.fileEdits([result], [match]);
    const done = await applyWorkspaceEdit(edits);
    this.report([...failures, ...done.failures.map((f) => errorMessage(f.error))]);
    // The file's results follow its new text; this one goes now.
    this.dismissMatch(path, id);
  }

  /** The file's text with its shown matches replaced, for the replace preview. */
  previewText(model: monaco.editor.ITextModel, path: string): string {
    const result = this.results.peek().find((r) => r.path === path);
    let text = model.getValue();
    if (!result) return text;
    const edits = this.editsFor(model, result)
      .map((e) => ({ start: model.getOffsetAt({ lineNumber: e.range.startLineNumber, column: e.range.startColumn }), end: model.getOffsetAt({ lineNumber: e.range.endLineNumber, column: e.range.endColumn }), text: e.text }))
      .sort((a, b) => b.start - a.start);
    for (const e of edits) text = text.slice(0, e.start) + e.text + text.slice(e.end);
    return text;
  }
}

export const searchModel = new SearchModel();
