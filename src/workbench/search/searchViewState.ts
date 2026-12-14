// The Search view's own state: which results are collapsed and focused,
// and opening a result (in the editor, or as a replace preview).

import { computed, effect, signal, untracked } from "@preact/signals";
import { t } from "../../base/l10n";
import { basename } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { settingValue } from "../config/settingValue";
import { editors, type DiffInput } from "../editor/editors";
import { matchRange, searchModel, type SearchFileResult, type SearchMatch } from "./searchModel";

export type ResultRow =
  | { kind: "file"; key: string; result: SearchFileResult; expanded: boolean }
  | { kind: "match"; key: string; result: SearchFileResult; match: SearchMatch };

const fileKey = (path: string) => `f:${path}`;
const matchKey = (path: string, id: number) => `m:${path}:${id}`;

class SearchViewState {
  /** Files whose matches are hidden or shown against `search.collapseResults`. */
  readonly toggled = signal<ReadonlySet<string>>(new Set());
  readonly focused = signal<string | undefined>(undefined);
  /** Focus is in the results list. */
  readonly listFocused = signal(false);
  /** Focus is anywhere in the view. */
  readonly viewFocused = signal(false);
  /** Asks the view to focus an input. */
  readonly focusRequest = signal<{ input: "search" | "replace"; select: boolean } | undefined>(undefined);

  readonly rows = computed<ResultRow[]>(() => {
    const rows: ResultRow[] = [];
    const toggled = this.toggled.value;
    const mode = settingValue("search.collapseResults", "alwaysExpand");
    for (const result of searchModel.results.value) {
      const expandedByDefault = mode === "alwaysExpand" || (mode === "auto" && result.matches.length < 10);
      const expanded = toggled.has(result.path) ? !expandedByDefault : expandedByDefault;
      rows.push({ kind: "file", key: fileKey(result.path), result, expanded });
      if (!expanded) continue;
      for (const match of result.matches) rows.push({ kind: "match", key: matchKey(result.path, match.id), result, match });
    }
    return rows;
  });

  readonly focusedRow = computed(() => this.rows.value.find((r) => r.key === this.focused.value));

  constructor() {
    // A new search starts with nothing focused and nothing toggled.
    effect(() => {
      void searchModel.query.value;
      untracked(() => {
        this.toggled.value = new Set();
        this.focused.value = undefined;
      });
    });
  }

  setExpanded(path: string, expanded: boolean): void {
    const row = this.rows.peek().find((r) => r.kind === "file" && r.result.path === path);
    if (!row || row.kind !== "file" || row.expanded === expanded) return;
    const next = new Set(this.toggled.peek());
    if (next.has(path)) next.delete(path);
    else next.add(path);
    this.toggled.value = next;
  }

  /** Collapses every file, or expands every file. */
  setAllExpanded(expanded: boolean): void {
    const mode = settingValue("search.collapseResults", "alwaysExpand");
    const next = new Set<string>();
    for (const result of searchModel.results.peek()) {
      const byDefault = mode === "alwaysExpand" || (mode === "auto" && result.matches.length < 10);
      if (byDefault !== expanded) next.add(result.path);
    }
    this.toggled.value = next;
    const focused = this.focusedRow.peek();
    if (!expanded && focused?.kind === "match") this.focused.value = fileKey(focused.result.path);
  }

  readonly anyExpanded = computed(() => this.rows.value.some((r) => r.kind === "file" && r.expanded));

  /** Moves to the next or previous match and opens it (F4 / ⇧F4). */
  async focusNextMatch(step: 1 | -1): Promise<void> {
    const results = searchModel.results.peek();
    const all = results.flatMap((result) => result.matches.map((match) => ({ result, match })));
    if (all.length === 0) return;
    const current = this.focusedRow.peek();
    let index: number;
    if (current?.kind === "match") index = all.findIndex((m) => m.match.id === current.match.id) + step;
    else if (current?.kind === "file") {
      const first = all.findIndex((m) => m.result.path === current.result.path);
      index = step > 0 ? first : first - 1;
    } else index = step > 0 ? 0 : all.length - 1;
    index = (index + all.length) % all.length;
    const target = all[index];
    this.setExpanded(target.result.path, true);
    this.focused.value = matchKey(target.result.path, target.match.id);
    await openMatch(target.result, target.match, { preserveFocus: this.viewFocused.peek() });
  }
}

export const searchView = new SearchViewState();
export { fileKey, matchKey };

// ---- Opening results ----

interface Preview {
  input: DiffInput;
  model: monaco.editor.ITextModel;
}

/** Open replace previews, by file; they follow the replace text and the results. */
const previews = new Map<string, Preview>();
let previewCount = 0;

effect(() => {
  void searchModel.replaceText.value;
  void searchModel.preserveCase.value;
  void searchModel.results.value;
  untracked(() => {
    for (const [path, preview] of previews) {
      const file = textFiles.get(path);
      if (!file || preview.model.isDisposed()) continue;
      const text = searchModel.previewText(file.model, path);
      if (preview.model.getValue() !== text) preview.model.setValue(text);
    }
  });
});

async function openReplacePreview(result: SearchFileResult, match: SearchMatch, preserveFocus: boolean, pinned: boolean): Promise<void> {
  const file = await textFiles.open(result.path);
  let preview = previews.get(result.path);
  if (!preview || preview.model.isDisposed()) {
    const uri = monaco.Uri.from({ scheme: "twominal-replace-preview", path: result.path, query: String(++previewCount) });
    const model = monaco.editor.createModel(searchModel.previewText(file.model, result.path), file.model.getLanguageId(), uri);
    const name = basename(result.path);
    const input: DiffInput = {
      kind: "diff",
      id: `diff:replace:${result.path}`,
      label: t("{0} ↔ {0} (Replace Preview)", name),
      original: file.model,
      modified: file,
      modifiedModel: model,
      dispose: () => {
        model.dispose();
        if (previews.get(result.path)?.model === model) previews.delete(result.path);
      },
    };
    preview = { input, model };
    previews.set(result.path, preview);
  }
  const range = matchRange(match);
  editors.openInput(preview.input, { preserveFocus, preview: !pinned, selection: range });
}

/** Opens a match in its file, or as a replace preview while replacing. */
export async function openMatch(
  result: SearchFileResult,
  match: SearchMatch,
  options: { preserveFocus?: boolean; pinned?: boolean; sideways?: boolean } = {},
): Promise<void> {
  const preserveFocus = options.preserveFocus ?? false;
  if (searchModel.replaceActive.peek() && settingValue("search.useReplacePreview", true)) {
    await openReplacePreview(result, match, preserveFocus, options.pinned ?? false);
    return;
  }
  let group = editors.activeGroup.peek();
  if (options.sideways) group = editors.neighbourOf(group, "right") ?? editors.splitGroup(group, "right", false);
  await editors.openFile(result.path, {
    group,
    selection: matchRange(match),
    preserveFocus,
    preview: options.pinned ? false : undefined,
  });
}

export async function openFileResult(result: SearchFileResult, options: { preserveFocus?: boolean; pinned?: boolean } = {}): Promise<void> {
  const first = result.matches[0];
  if (first) await openMatch(result, first, options);
  else await editors.openFile(result.path, { preserveFocus: options.preserveFocus, preview: options.pinned ? false : undefined });
}
