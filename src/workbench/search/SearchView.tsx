// The Search view: the inputs, a message line and the results, grouped by
// file, as in VS Code.

import { useSignalEffect } from "@preact/signals";
import type { Ref } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { plural, t } from "../../base/l10n";
import { basename, dirname } from "../../base/paths";
import { executeCommand } from "../commands";
import { keybindingLabel } from "../keybindings/defaults";
import { FileIcon } from "../ui/FileIcon";
import { Codicon } from "../ui/labels";
import { useAnnounced } from "../accessibility/useAnnounced";
import { drawnRows, placeOf, rowId } from "../ui/rowKeys";
import { vimActive } from "../vim/vimMode";
import { folderOf, relativeLabel, workspaceFolders } from "../workspace";
import { settingValue } from "../config/settingValue";
import { searchModel } from "./searchModel";
import { previewParts, resultsMessage } from "./searchPatterns";
import { fileKey, openFileResult, openMatch, searchView, type ResultRow } from "./searchViewState";

const ROW_HEIGHT = 22;
const OVERSCAN = 10;
const MAX_INPUT_LINES = 10;

/** Past searches, most recent last; Up and Down in the search box go through them. */
const history: string[] = [];

export function rememberSearch(pattern: string): void {
  if (!pattern) return;
  const index = history.indexOf(pattern);
  if (index >= 0) history.splice(index, 1);
  history.push(pattern);
  if (history.length > 50) history.shift();
}

function Toggle(props: { icon: string; title: string; command?: string; checked: boolean; onToggle: () => void }) {
  const key = props.command ? keybindingLabel(props.command) : undefined;
  return (
    <button
      type="button"
      class={`search-toggle${props.checked ? " checked" : ""}`}
      title={key ? `${props.title} (${key})` : props.title}
      aria-label={props.title}
      aria-pressed={props.checked}
      onClick={props.onToggle}
    >
      <Codicon name={props.icon} />
    </button>
  );
}

interface TextBoxProps {
  value: string;
  placeholder: string;
  ariaLabel: string;
  onInput: (value: string) => void;
  onEnter?: () => void;
  /** Up and Down go through past values. */
  history?: string[];
  inputRef?: Ref<HTMLTextAreaElement>;
  /** Where the focus goes when the view opens. */
  first?: boolean;
  invalid?: string;
  children?: preact.ComponentChildren;
  class?: string;
}

/** A text box that grows with its lines; Ctrl+Enter starts a new line. */
function TextBox(props: TextBoxProps) {
  const lines = Math.min(MAX_INPUT_LINES, props.value.split("\n").length);
  const historyIndex = useRef<number | undefined>(undefined);
  const onKeyDown = (e: KeyboardEvent) => {
    const box = e.currentTarget as HTMLTextAreaElement;
    if (e.key === "Enter" && !e.shiftKey && !e.altKey) {
      if (e.ctrlKey || e.metaKey) {
        // A new line, for a search across lines.
        e.preventDefault();
        const { selectionStart, selectionEnd, value } = box;
        props.onInput(value.slice(0, selectionStart) + "\n" + value.slice(selectionEnd));
        requestAnimationFrame(() => box.setSelectionRange(selectionStart + 1, selectionStart + 1));
        return;
      }
      e.preventDefault();
      props.onEnter?.();
      return;
    }
    const past = props.history;
    if (!past || past.length === 0 || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const before = box.value.slice(0, box.selectionStart);
    const after = box.value.slice(box.selectionEnd);
    if (e.key === "ArrowUp" && !before.includes("\n")) {
      e.preventDefault();
      const index = historyIndex.current === undefined ? past.length - 1 : Math.max(0, historyIndex.current - 1);
      if (past[index] === box.value && index > 0 && historyIndex.current === undefined) historyIndex.current = index - 1;
      else historyIndex.current = index;
      props.onInput(past[historyIndex.current]);
    } else if (e.key === "ArrowDown" && !after.includes("\n") && historyIndex.current !== undefined) {
      e.preventDefault();
      const index = historyIndex.current + 1;
      historyIndex.current = index < past.length ? index : undefined;
      props.onInput(index < past.length ? past[index] : "");
    }
  };
  return (
    <div class={`search-box${props.invalid ? " invalid" : ""}${props.class ? ` ${props.class}` : ""}`}>
      <textarea
        ref={props.inputRef}
        class="search-box-input"
        data-autofocus={props.first}
        rows={lines}
        value={props.value}
        placeholder={props.placeholder}
        aria-label={props.ariaLabel}
        spellcheck={false}
        autocomplete="off"
        onInput={(e) => {
          historyIndex.current = undefined;
          props.onInput((e.currentTarget as HTMLTextAreaElement).value);
        }}
        onKeyDown={onKeyDown}
      />
      {props.children && <div class="search-box-toggles">{props.children}</div>}
      {props.invalid && <div class="search-box-message">{props.invalid}</div>}
    </div>
  );
}

function Inputs() {
  const searchRef = useRef<HTMLTextAreaElement>(null);
  const replaceRef = useRef<HTMLTextAreaElement>(null);
  const model = searchModel;

  useSignalEffect(() => {
    const request = searchView.focusRequest.value;
    if (!request) return;
    requestAnimationFrame(() => {
      const box = request.input === "replace" ? replaceRef.current : searchRef.current;
      if (!box) return;
      box.focus();
      if (request.select) box.select();
    });
  });

  const run = () => {
    rememberSearch(model.pattern.peek());
    void model.search();
  };
  const replaceActive = model.replaceActive.value;
  const replaceKey = keybindingLabel("search.action.replaceAll");
  return (
    <div class="search-inputs">
      <div class="search-find-replace">
        <button
          type="button"
          class="search-replace-toggle"
          title={t("Toggle Replace")}
          aria-label={t("Toggle Replace")}
          aria-expanded={replaceActive}
          onClick={() => void executeCommand("twominal.search.toggleReplace")}
        >
          <Codicon name={replaceActive ? "chevron-down" : "chevron-right"} />
        </button>
        <div class="search-find-replace-boxes">
          <TextBox
            value={model.pattern.value}
            placeholder={t("Search")}
            ariaLabel={t("Search")}
            first
            inputRef={searchRef}
            history={history}
            invalid={model.error.value}
            onInput={(v) => (model.pattern.value = v)}
            onEnter={run}
            class="search-query"
          >
            <Toggle icon="case-sensitive" title={t("Match Case")} command="toggleSearchCaseSensitive" checked={model.isCaseSensitive.value} onToggle={() => (model.isCaseSensitive.value = !model.isCaseSensitive.peek())} />
            <Toggle icon="whole-word" title={t("Match Whole Word")} command="toggleSearchWholeWord" checked={model.isWordMatch.value} onToggle={() => (model.isWordMatch.value = !model.isWordMatch.peek())} />
            <Toggle icon="regex" title={t("Use Regular Expression")} command="toggleSearchRegex" checked={model.isRegExp.value} onToggle={() => (model.isRegExp.value = !model.isRegExp.peek())} />
          </TextBox>
          {replaceActive && (
            <div class="search-replace-row">
              <TextBox
                value={model.replaceText.value}
                placeholder={t("Replace")}
                ariaLabel={t("Replace")}
                inputRef={replaceRef}
                onInput={(v) => (model.replaceText.value = v)}
                onEnter={() => void executeCommand("search.action.replaceAll")}
                class="search-replace"
              >
                <Toggle icon="preserve-case" title={t("Preserve Case")} command="toggleSearchPreserveCase" checked={model.preserveCase.value} onToggle={() => (model.preserveCase.value = !model.preserveCase.peek())} />
              </TextBox>
              <button
                type="button"
                class="action-button"
                title={[t("Replace All"), replaceKey && `(${replaceKey})`].filter(Boolean).join(" ")}
                aria-label={t("Replace All")}
                disabled={model.matchCount.value === 0}
                onClick={() => void executeCommand("search.action.replaceAll")}
              >
                <Codicon name="replace-all" />
              </button>
            </div>
          )}
        </div>
      </div>
      <div class="search-details-toggle">
        <button
          type="button"
          class={`action-button${model.showDetails.value ? " checked" : ""}`}
          title={t("Toggle Search Details")}
          aria-label={t("Toggle Search Details")}
          aria-expanded={model.showDetails.value}
          onClick={() => (model.showDetails.value = !model.showDetails.peek())}
        >
          <Codicon name="ellipsis" />
        </button>
      </div>
      {model.showDetails.value && (
        <div class="search-details">
          <label class="search-details-label">{t("files to include")}</label>
          <TextBox value={model.includes.value} placeholder={t("e.g. *.ts, src/**/include")} ariaLabel={t("files to include")} onInput={(v) => (model.includes.value = v)} onEnter={run}>
            <Toggle icon="book" title={t("Search Only in Open Editors")} command="twominal.search.toggleOnlyOpenEditors" checked={model.onlyOpenEditors.value} onToggle={() => (model.onlyOpenEditors.value = !model.onlyOpenEditors.peek())} />
          </TextBox>
          <label class="search-details-label">{t("files to exclude")}</label>
          <TextBox value={model.excludes.value} placeholder={t("e.g. *.ts, src/**/exclude")} ariaLabel={t("files to exclude")} onInput={(v) => (model.excludes.value = v)} onEnter={run}>
            <Toggle icon="exclude" title={t("Use Exclude Settings and Ignore Files")} command="twominal.search.toggleExcludeSettings" checked={model.useExcludeSettings.value} onToggle={() => (model.useExcludeSettings.value = !model.useExcludeSettings.peek())} />
          </TextBox>
        </div>
      )}
    </div>
  );
}

function Message() {
  const text = messageText();
  // While files are read the numbers grow: they are said when they stay.
  useAnnounced(searchModel.searching.value ? undefined : text, "search");
  return text ? <div class="search-message">{text}</div> : null;
}

function messageText(): string | undefined {
  const model = searchModel;
  const query = model.query.value;
  const count = model.matchCount.value;
  const files = model.results.value.length;
  if (model.replacedMessage.value) return model.replacedMessage.value;
  if (!query) return undefined;
  if (model.searching.value && files === 0) return t("Searching…");
  if (files === 0) {
    if (model.error.value) return undefined;
    let text = t("No results found.");
    if (query.onlyOpenEditors) text = t("No results found in open editors.");
    else if (model.includes.peek() || model.excludes.peek()) {
      const [includes, excludes] = [model.includes.peek(), model.excludes.peek()];
      if (includes && excludes) text = t("No results found in '{0}' excluding '{1}'.", includes, excludes);
      else text = includes ? t("No results found in '{0}'.", includes) : t("No results found excluding '{0}'.", excludes);
    }
    if (query.useExcludeSettings && !query.onlyOpenEditors) text += ` ${t("Review your settings for configured exclusions and check your gitignore files.")}`;
    if (workspaceFolders.peek().length === 0 && !query.onlyOpenEditors) text = t("No results found in open editors. Open a folder to search in its files.");
    return text;
  }
  return resultsMessage(count, files) + (model.limitHit.value ? ` — ${t("The result set only contains a subset of all matches. Be more specific in your search to narrow down the results.")}` : "");
}

function replacementText(matched: string): string {
  return searchModel.displayReplacement(matched);
}

function Row({ row, focused }: { row: ResultRow; focused: boolean }) {
  const model = searchModel;
  const replacing = model.replaceActive.value;
  if (row.kind === "file") {
    const path = row.result.path;
    const dir = relativeLabel(dirname(path));
    // A file at the top of the folder shows no folder, unless there are several to tell apart.
    const folder = workspaceFolders.peek().length > 1 ? undefined : folderOf(path)?.path;
    return (
      <div
        class={`search-row file${focused ? " focused" : ""}`}
        title={relativeLabel(path)}
        onClick={() => {
          searchView.focused.value = row.key;
          searchView.setExpanded(path, !row.expanded);
        }}
        onDblClick={() => void openFileResult(row.result, { pinned: true })}
      >
        <span class="search-twistie">
          <Codicon name={row.expanded ? "chevron-down" : "chevron-right"} />
        </span>
        <FileIcon path={path} class="search-file-icon" />
        <span class="search-file-name">{basename(path)}</span>
        {dir && dirname(path) !== folder && <span class="search-file-dir">{dir}</span>}
        <span class="search-row-actions" onClick={(e) => e.stopPropagation()}>
          {replacing && (
            <button type="button" class="action-button" title={t("Replace All")} aria-label={t("Replace All")} onClick={() => void model.replaceFile(path)}>
              <Codicon name="replace-all" />
            </button>
          )}
          <button type="button" class="action-button" title={t("Dismiss")} aria-label={t("Dismiss")} onClick={() => model.dismissFile(path)}>
            <Codicon name="close" />
          </button>
        </span>
        <span class="search-badge">{row.result.matches.length}</span>
      </div>
    );
  }
  const parts = previewParts(row.match);
  const showLine = settingValue("search.showLineNumbers", false);
  return (
    <div
      class={`search-row match${focused ? " focused" : ""}`}
      onClick={() => {
        searchView.focused.value = row.key;
        void openMatch(row.result, row.match, { preserveFocus: true });
      }}
      onDblClick={() => void openMatch(row.result, row.match, { pinned: true })}
    >
      {showLine && <span class="search-line-number">{row.match.line + 1}</span>}
      <span class="search-preview">
        {parts.before}
        {replacing ? (
          <>
            <del class="search-hit replaced">{parts.match}</del>
            <ins class="search-replacement">{replacementText(parts.match)}</ins>
          </>
        ) : (
          <span class="search-hit">{parts.match}</span>
        )}
        {parts.after}
      </span>
      <span class="search-row-actions" onClick={(e) => e.stopPropagation()}>
        {replacing && (
          <button type="button" class="action-button" title={t("Replace")} aria-label={t("Replace")} onClick={() => void model.replaceMatch(row.result.path, row.match.id)}>
            <Codicon name="replace" />
          </button>
        )}
        <button type="button" class="action-button" title={t("Dismiss")} aria-label={t("Dismiss")} onClick={() => model.dismissMatch(row.result.path, row.match.id)}>
          <Codicon name="close" />
        </button>
      </span>
    </div>
  );
}

const idOf = (row: ResultRow) => rowId("search", row.key);

/** What a row says: a file with its folder and how much was found in it, or the line and where it is. */
function nameOf(row: ResultRow): string {
  if (row.kind === "match") {
    const { before, match, after } = previewParts(row.match);
    return t("{0}, line {1}", `${before}${match}${after}`.trim(), row.match.line + 1);
  }
  const { path, matches } = row.result;
  return [basename(path), relativeLabel(dirname(path)), plural(matches.length, "1 result", "{0} results")].filter(Boolean).join(", ");
}

/** Which one of how many a row is: of the files, or of what was found in its file. */
function placeAmong(row: ResultRow) {
  const files = searchModel.results.value;
  return row.kind === "file" ? placeOf(files.indexOf(row.result), files) : placeOf(row.result.matches.indexOf(row.match), row.result.matches);
}

function Results() {
  const list = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  const rows = searchView.rows.value;
  const focusedKey = searchView.focused.value;

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    setHeight(el.clientHeight);
    const observer = new ResizeObserver(() => setHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Keep the focused row in view.
  useLayoutEffect(() => {
    const el = list.current;
    const index = rows.findIndex((r) => r.key === focusedKey);
    if (!el || index < 0) return;
    const top = index * ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT - el.clientHeight;
  }, [focusedKey, rows]);

  if (rows.length === 0) return null;
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
  const index = rows.findIndex((r) => r.key === focusedKey);

  const focusAt = (i: number) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, i))];
    if (row) searchView.focused.value = row.key;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const row = rows[index];
    const page = Math.max(1, Math.floor(height / ROW_HEIGHT) - 1);
    switch (e.key) {
      case "ArrowDown":
        focusAt(index < 0 ? 0 : index + 1);
        break;
      case "ArrowUp":
        focusAt(index < 0 ? 0 : index - 1);
        break;
      case "PageDown":
        focusAt(index + page);
        break;
      case "PageUp":
        focusAt(index - page);
        break;
      case "Home":
        focusAt(0);
        break;
      case "End":
        focusAt(rows.length - 1);
        break;
      case "ArrowRight":
        if (row?.kind === "file") {
          if (!row.expanded) searchView.setExpanded(row.result.path, true);
          else focusAt(index + 1);
        }
        break;
      case "ArrowLeft":
        if (row?.kind === "match") searchView.focused.value = fileKey(row.result.path);
        else if (row?.kind === "file" && row.expanded) searchView.setExpanded(row.result.path, false);
        break;
      case "Enter":
      case " ":
        if (!row) return;
        if (row.kind === "match") void openMatch(row.result, row.match, { preserveFocus: e.key === " ", sideways: e.key === "Enter" && (e.metaKey || e.ctrlKey) });
        else if (e.key === "Enter") void openFileResult(row.result);
        else searchView.setExpanded(row.result.path, !row.expanded);
        break;
      case "/":
        if (!vimActive.peek()) return;
        searchView.focusRequest.value = { input: "search", select: true };
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={list}
      class="search-results"
      tabIndex={0}
      role="tree"
      aria-label={t("Search results")}
      data-vim-keys
      aria-activedescendant={index < 0 ? undefined : idOf(rows[index]!)}
      onScroll={(e) => setScrollTop((e.currentTarget as HTMLElement).scrollTop)}
      onKeyDown={onKeyDown}
      onFocus={() => {
        searchView.listFocused.value = true;
        if (!searchView.focused.peek() && rows[0]) searchView.focused.value = rows[0].key;
      }}
      onBlur={() => (searchView.listFocused.value = false)}
    >
      <div class="search-spacer" style={{ height: `${rows.length * ROW_HEIGHT}px` }}>
        {drawnRows(rows, first, last, index).map(([at, row]) => (
          <div
            key={row.key}
            id={idOf(row)}
            class="search-row-slot"
            style={{ top: `${at * ROW_HEIGHT}px` }}
            role="treeitem"
            aria-level={row.kind === "file" ? 1 : 2}
            aria-expanded={row.kind === "file" ? row.expanded : undefined}
            aria-selected={row.key === focusedKey}
            aria-label={nameOf(row)}
            {...placeAmong(row)}
          >
            <Row row={row} focused={row.key === focusedKey} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function SearchView() {
  return (
    <div
      class="search-view"
      onFocusIn={() => (searchView.viewFocused.value = true)}
      onFocusOut={(e) => {
        const next = (e as FocusEvent).relatedTarget as Node | null;
        if (!next || !(e.currentTarget as HTMLElement).contains(next)) searchView.viewFocused.value = false;
      }}
    >
      <Inputs />
      <Message />
      <Results />
    </div>
  );
}

export function SearchActions() {
  const hasResults = searchModel.results.value.length > 0;
  const expanded = searchView.anyExpanded.value;
  return (
    <>
      <button type="button" class="action-button" title={t("Refresh")} aria-label={t("Refresh")} disabled={!searchModel.pattern.value} onClick={() => void executeCommand("search.action.refreshSearchResults")}>
        <Codicon name="refresh" />
      </button>
      <button type="button" class="action-button" title={t("Clear Search Results")} aria-label={t("Clear Search Results")} disabled={!hasResults && !searchModel.pattern.value} onClick={() => void executeCommand("search.action.clearSearchResults")}>
        <Codicon name="clear-all" />
      </button>
      <button
        type="button"
        class="action-button"
        title={expanded ? t("Collapse All") : t("Expand All")}
        aria-label={expanded ? t("Collapse All") : t("Expand All")}
        disabled={!hasResults}
        onClick={() => void executeCommand(expanded ? "search.action.collapseSearchResults" : "search.action.expandSearchResults")}
      >
        <Codicon name={expanded ? "collapse-all" : "expand-all"} />
      </button>
    </>
  );
}
