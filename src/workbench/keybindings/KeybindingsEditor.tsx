// The Keyboard Shortcuts editor (⌘K ⌘S): every command with its keys,
// searchable by name or by key, and changes written to keybindings.json.

import { computed, effect, signal } from "@preact/signals";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { StandardKeyboardEvent } from "monaco-editor/base/browser/keyboardEvent";
import type { IContextKey } from "monaco-editor/platform/contextkey/common/contextkey";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { plural, t } from "../../base/l10n";
import { errorMessage } from "../../platform/ipc";
import { executeCommand, registerCommand } from "../commands";
import { createContextKey } from "../context";
import { notifications } from "../notifications/notifications";
import { keybindingService } from "../services";
import { showContextMenu } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { announce } from "../accessibility/announce";
import { useAnnounced } from "../accessibility/useAnnounced";
import { drawnRows, rowId } from "../ui/rowKeys";
import { vimActive } from "../vim/vimMode";
import { keybindingLabel } from "./defaults";
import { OWN_KEYS_ATTRIBUTE } from "./dispatcher";
import { addKeybinding, changeWhen, defineKeybinding, normalizeKey, parseKeybindingsFile, removeKeybinding, resetKeybinding } from "./keybindingsFile";
import { filterRows, keybindingRows, type KeybindingRow } from "./keybindingsEditorModel";
import { currentKeybindingsText, userKeybindingProblems, userKeybindingsText, writeUserKeybindings } from "./userKeybindings";

const ROW_HEIGHT = 24;
const OVERSCAN = 10;

/** Bumped when the resolver changes, so the rows are read again. */
const version = signal(0);
let listening = false;
function listen(): void {
  if (listening) return;
  listening = true;
  keybindingService().onDidUpdateKeybindings(() => version.value++);
}

const query = signal("");
const recordingSearch = signal(false);
const focusedId = signal<string | undefined>(undefined);
/** The row whose key is being recorded (`add`: a further key), or whose `when` is being edited. */
const editing = signal<{ kind: "define" | "add" | "when"; row: KeybindingRow } | undefined>(undefined);

const rows = computed(() => {
  void version.value;
  void userKeybindingsText.value;
  return keybindingRows();
});
const shown = computed(() => filterRows(rows.value, query.value));

async function change(edit: (text: string) => string): Promise<void> {
  try {
    const text = await currentKeybindingsText();
    const next = edit(text);
    if (next !== text) await writeUserKeybindings(next);
  } catch (err) {
    notifications.error(t("Cannot change keybindings.json: {0}", errorMessage(err)));
  }
}

function hasUserEntries(row: KeybindingRow): boolean {
  return parseKeybindingsFile(userKeybindingsText.peek()).entries.some((e) => e.command === row.command || e.command === `-${row.command}`);
}

function bindingJson(row: KeybindingRow): string {
  const value: Record<string, unknown> = { key: row.key ?? "", command: row.command };
  if (row.when) value.when = row.when;
  if (row.args !== undefined) value.args = row.args;
  return JSON.stringify(value, null, 2);
}

function focusedRow(): KeybindingRow | undefined {
  return rows.peek().find((r) => r.id === focusedId.peek());
}

const searchFocusRequest = signal(0);
const listFocusRequest = signal(0);

/** Goes to the search box, with a text to look for. */
export function searchKeybindings(text?: string): void {
  if (text !== undefined) query.value = text;
  searchFocusRequest.value++;
}

/** Ends what a key ended: the list has the focus again. */
function doneEditing(): void {
  editing.value = undefined;
  listFocusRequest.value++;
}

const define = (row: KeybindingRow) => (editing.value = { kind: row.key ? "define" : "add", row });

/** The menu of the row with the focus: all of its commands are about that. */
function rowMenu(row: KeybindingRow) {
  void showContextMenu([
    { label: t("Copy"), command: "keybindings.editor.copyKeybindingEntry" },
    { label: t("Copy Command ID"), command: "keybindings.editor.copyCommandKeybindingEntry" },
    { label: t("Copy Command Title"), command: "keybindings.editor.copyCommandTitle" },
    "-",
    { label: row.key ? t("Change Keybinding...") : t("Add Keybinding..."), command: "keybindings.editor.defineKeybinding" },
    ...(row.key ? [{ label: t("Add Keybinding..."), command: "keybindings.editor.addKeybinding" }] : []),
    { label: t("Change When Expression"), enabled: !!row.key, command: "keybindings.editor.defineWhenExpression" },
    "-",
    { label: t("Remove Keybinding"), enabled: !!row.key, command: "keybindings.editor.removeKeybinding" },
    { label: t("Reset Keybinding"), enabled: hasUserEntries(row), command: "keybindings.editor.resetKeybinding" },
    "-",
    { label: t("Show Same Keybindings"), enabled: !!row.key, command: "keybindings.editor.showConflicts" },
  ]);
}

export function registerKeybindingsEditorCommands(): void {
  const ofRow = (id: string, title: string, run: (row: KeybindingRow) => void) =>
    registerCommand({
      id: `keybindings.editor.${id}`,
      title,
      category: t("Keyboard Shortcuts"),
      precondition: "inKeybindings && keybindingFocus",
      run: () => {
        const row = focusedRow();
        if (row) run(row);
      },
    });
  ofRow("defineKeybinding", t("Change Keybinding..."), define);
  ofRow("addKeybinding", t("Add Keybinding..."), (row) => (editing.value = { kind: "add", row }));
  ofRow("defineWhenExpression", t("Change When Expression"), (row) => row.key && (editing.value = { kind: "when", row }));
  ofRow("removeKeybinding", t("Remove Keybinding"), (row) => row.key && void change((text) => removeKeybinding(text, row)));
  ofRow("resetKeybinding", t("Reset Keybinding"), (row) => void change((text) => resetKeybinding(text, row.command)));
  ofRow("showConflicts", t("Show Same Keybindings"), (row) => row.key && (query.value = `"${row.key}"`));
  ofRow("copyKeybindingEntry", t("Copy"), (row) => void writeText(bindingJson(row)));
  ofRow("copyCommandKeybindingEntry", t("Copy Command ID"), (row) => void writeText(row.command));
  ofRow("copyCommandTitle", t("Copy Command Title"), (row) => void writeText(row.title));
  const inEditor = (id: string, title: string, run: () => void) => registerCommand({ id: `keybindings.editor.${id}`, title, category: t("Keyboard Shortcuts"), precondition: "inKeybindings", run });
  inEditor("searchKeybindings", t("Search Keybindings"), () => searchKeybindings());
  inEditor("clearSearchResults", t("Clear Keybindings Search Input"), () => searchKeybindings(""));
  inEditor("recordSearchKeys", t("Record Keys"), () => {
    recordingSearch.value = !recordingSearch.peek();
    searchFocusRequest.value++;
  });
  inEditor("focusKeybindings", t("Focus on Keybindings List"), () => void listFocusRequest.value++);
  focusKeys = { row: createContextKey("keybindingFocus", false), search: createContextKey("inKeybindingsSearch", false) };
  const hasQuery = createContextKey("keybindingsSearchHasValue", false);
  effect(() => hasQuery.set(query.value !== ""));
}

let focusKeys: Record<"row" | "search", IContextKey<boolean>> | undefined;

/** A keyboard event as keybindings.json writes it ("shift+cmd+p"), and as shown ("⇧⌘P"). */
function recordKey(e: KeyboardEvent): { key: string; label: string } | undefined {
  if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(e.key)) return undefined;
  const resolved = keybindingService().resolveKeyboardEvent(new StandardKeyboardEvent(e));
  const key = resolved.getUserSettingsLabel();
  return key ? { key, label: resolved.getLabel() ?? key } : undefined;
}

const hasModifier = (e: KeyboardEvent) => e.metaKey || e.ctrlKey || e.altKey || e.shiftKey;

function Keys({ chords }: { chords: readonly string[] }) {
  return (
    <span class="keybinding-keys">
      {chords.map((chord, i) => (
        <kbd key={i} class="keybinding-key">
          {chord}
        </kbd>
      ))}
    </span>
  );
}

/** "Press desired key combination and then press ENTER." */
function Recorder({ target }: { target: { kind: "define" | "add"; row: KeybindingRow } }) {
  const input = useRef<HTMLInputElement>(null);
  const [chords, setChords] = useState<{ key: string; label: string }[]>([]);
  useLayoutEffect(() => input.current?.focus(), []);
  const key = chords.map((c) => c.key).join(" ");
  const conflicts = key ? rows.value.filter((r) => r.key && normalizeKey(r.key) === normalizeKey(key) && r.command !== target.row.command) : [];
  const close = () => (editing.value = undefined);
  // It takes every key, so nothing else says which ones it has.
  const conflict = conflicts.length ? plural(conflicts.length, "1 existing command has this keybinding", "{0} existing commands have this keybinding") : "";
  useLayoutEffect(() => announce([chords.map((c) => c.label).join(" "), conflict].filter(Boolean).join(". "), { about: "keybinding" }), [chords]);
  const accept = () => {
    if (!key) return;
    const row = target.row;
    doneEditing();
    void change((text) => (target.kind === "add" || !row.key ? addKeybinding(text, row.command, key, row.when, row.args) : defineKeybinding(text, row, key)));
  };
  return (
    <div class="keybinding-recorder-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div class="keybinding-recorder" role="dialog" aria-modal="true" aria-label={t("Keybinding for {0}", target.row.title)}>
        <div class="keybinding-recorder-message" id="keybinding-recorder-message">{t("Press desired key combination and then press ENTER.")}</div>
        <input
          ref={input}
          class="keybinding-recorder-input"
          aria-label={t("Keybinding for {0}", target.row.title)}
          aria-describedby="keybinding-recorder-message"
          readOnly
          value={chords.map((c) => c.label).join(" ")}
          {...{ [OWN_KEYS_ATTRIBUTE]: "" }}
          onKeyDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Enter" && !hasModifier(e)) return accept();
            if (e.key === "Escape" && !hasModifier(e)) return doneEditing();
            const recorded = recordKey(e);
            if (!recorded) return;
            // Two chords at most; a third key starts again.
            setChords((prev) => (prev.length >= 2 ? [recorded] : [...prev, recorded]));
          }}
          onBlur={close}
        />
        {conflict && <div class="keybinding-recorder-conflicts">{conflict}</div>}
      </div>
    </div>
  );
}

function WhenEditor({ row }: { row: KeybindingRow }) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  const finish = (value: string | undefined, byKey: boolean) => {
    if (done.current) return;
    done.current = true;
    if (byKey) doneEditing();
    else editing.value = undefined;
    if (value === undefined || value.trim() === (row.when ?? "")) return;
    void change((text) => changeWhen(text, row, value.trim() || undefined));
  };
  return (
    <input
      ref={input}
      class="input keybinding-when-input"
      defaultValue={row.when ?? ""}
      aria-label={t("When expression")}
      {...{ [OWN_KEYS_ATTRIBUTE]: "" }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish((e.currentTarget as HTMLInputElement).value, true);
        else if (e.key === "Escape") finish(undefined, true);
      }}
      onBlur={(e) => finish((e.currentTarget as HTMLInputElement).value, false)}
    />
  );
}

function Row({ row, focused }: { row: KeybindingRow; focused: boolean }) {
  const edit = editing.value;
  return (
    <div
      class={`keybinding-row${focused ? " focused" : ""}${row.origin === "user" ? " user" : ""}`}
      onMouseDown={() => (focusedId.value = row.id)}
      onDblClick={() => define(row)}
      onContextMenu={(e) => {
        e.preventDefault();
        focusedId.value = row.id;
        rowMenu(row);
      }}
    >
      <span class="keybinding-cell command" role="gridcell" title={row.command}>
        <span class="keybinding-edit" title={row.key ? t("Change Keybinding") : t("Add Keybinding")} onClick={() => define(row)}>
          <Codicon name={row.key ? "edit" : "add"} />
        </span>
        <span class="keybinding-title">{row.title}</span>
        {row.title !== row.command && <span class="keybinding-id">{row.command}</span>}
      </span>
      <span class="keybinding-cell key" role="gridcell">{row.chords.length > 0 && <Keys chords={row.chords} />}</span>
      <span class="keybinding-cell when" role="gridcell" title={row.when}>
        {edit?.kind === "when" && edit.row.id === row.id ? <WhenEditor row={row} /> : (row.when ?? (row.key ? "—" : ""))}
      </span>
      <span class="keybinding-cell source" role="gridcell">{row.source}</span>
    </div>
  );
}

const idOf = (row: KeybindingRow) => rowId("keybinding", row.id);

const nameOf = (row: KeybindingRow) => [row.title, row.chords.join(" ") || t("No key"), row.when && t("When {0}", row.when), row.source].filter(Boolean).join(", ");

function List() {
  const list = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  const items = shown.value;
  const focus = focusedId.value;

  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    setHeight(el.clientHeight);
    const observer = new ResizeObserver(() => setHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = list.current;
    const index = items.findIndex((r) => r.id === focus);
    if (!el || index < 0) return;
    const top = index * ROW_HEIGHT;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT - el.clientHeight;
  }, [focus, items]);

  const index = items.findIndex((r) => r.id === focus);
  const move = (i: number) => {
    const row = items[Math.max(0, Math.min(items.length - 1, i))];
    if (row) focusedId.value = row.id;
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const page = Math.max(1, Math.floor(height / ROW_HEIGHT) - 1);
    if (e.metaKey || e.ctrlKey || e.target !== e.currentTarget) return;
    if (e.key === "ArrowDown") move(index + 1);
    else if (e.key === "ArrowUp") move(index - 1);
    else if (e.key === "PageDown") move(index + page);
    else if (e.key === "PageUp") move(index - page);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(items.length - 1);
    else if (e.key === "Enter") items[index] && define(items[index]);
    else if (vimActive.peek() && e.key === "/") searchKeybindings();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const followed = useRef(listFocusRequest.peek());
  useLayoutEffect(() => {
    if (listFocusRequest.value === followed.current) return;
    followed.current = listFocusRequest.value;
    list.current?.focus();
  }, [listFocusRequest.value]);
  useLayoutEffect(() => () => focusKeys?.row.set(false), []);
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(items.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
  return (
    <div
      ref={list}
      class="keybindings-list"
      tabIndex={0}
      role="grid"
      aria-label={t("Keybindings")}
      aria-rowcount={items.length}
      data-vim-keys
      aria-activedescendant={index < 0 ? undefined : idOf(items[index]!)}
      onScroll={(e) => setScrollTop((e.currentTarget as HTMLElement).scrollTop)}
      onKeyDown={onKeyDown}
      onFocus={() => {
        if (index < 0 && items[0]) focusedId.value = items[0].id;
        focusKeys?.row.set(true);
      }}
      onBlur={() => focusKeys?.row.set(false)}
    >
      <div class="keybindings-spacer" style={{ height: `${items.length * ROW_HEIGHT}px` }}>
        {drawnRows(items, first, last, index).map(([at, row]) => (
          <div key={row.id} id={idOf(row)} class="keybinding-row-slot" style={{ top: `${at * ROW_HEIGHT}px` }} role="row" aria-rowindex={at + 1} aria-selected={row.id === focus} aria-label={nameOf(row)}>
            <Row row={row} focused={row.id === focus} />
          </div>
        ))}
      </div>
    </div>
  );
}

const RECORD_KEYS = "keybindings.editor.recordSearchKeys";

function SearchBox() {
  const input = useRef<HTMLInputElement>(null);
  const recording = recordingSearch.value;
  void version.value;
  const recordLabel = keybindingLabel(RECORD_KEYS);
  const found = shown.value.length === rows.value.length ? "" : plural(shown.value.length, "1 result", "{0} results");
  useAnnounced(found, "keybindings");
  useAnnounced(recording ? t("Recording keys. Press Escape to exit") : "", "recording");
  useLayoutEffect(() => {
    if (searchFocusRequest.value === 0) return;
    input.current?.focus();
    input.current?.select();
  }, [searchFocusRequest.value]);
  useLayoutEffect(() => () => focusKeys?.search.set(false), []);
  return (
    <div class="keybindings-search">
      <input
        ref={input}
        class="input keybindings-search-input"
        spellcheck={false}
        placeholder={recording ? t("Recording Keys. Press Escape to exit") : t("Type to search in keybindings")}
        aria-label={t("Search keybindings")}
        value={query.value}
        data-autofocus
        {...(recording ? { [OWN_KEYS_ATTRIBUTE]: "" } : {})}
        onFocus={() => focusKeys?.search.set(true)}
        onBlur={() => focusKeys?.search.set(false)}
        onInput={(e) => (query.value = (e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => {
          if (recording) {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Escape" && !hasModifier(e)) {
              recordingSearch.value = false;
              return;
            }
            const recorded = recordKey(e);
            if (!recorded) return;
            // Its own key ends it, too.
            if (keybindingLabel(RECORD_KEYS) === recorded.label) {
              recordingSearch.value = false;
              return;
            }
            // A second key makes a chord with the first, as in VS Code.
            const current = query.peek().match(/^"([^"]*)"$/)?.[1];
            query.value = current && !current.includes(" ") ? `"${current} ${recorded.key}"` : `"${recorded.key}"`;
            return;
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            listFocusRequest.value++;
          }
        }}
      />
      {found && <span class="keybindings-count">{found}</span>}
      <button
        type="button"
        class={`search-toggle${recording ? " checked" : ""}`}
        title={[t("Record Keys"), recordLabel && `(${recordLabel})`].filter(Boolean).join(" ")}
        aria-label={t("Record Keys")}
        aria-pressed={recording}
        onClick={() => void executeCommand(RECORD_KEYS)}
      >
        <Codicon name="record-keys" />
      </button>
    </div>
  );
}

export function KeybindingsEditor() {
  listen();
  const edit = editing.value;
  const problems = userKeybindingProblems.value;
  return (
    <div class="keybindings-editor">
      <div class="keybindings-header">
        <SearchBox />
        <button type="button" class="action-button" title={t("Open Keyboard Shortcuts (JSON)")} aria-label={t("Open Keyboard Shortcuts (JSON)")} onClick={() => void executeCommand("workbench.action.openGlobalKeybindingsFile")}>
          <Codicon name="go-to-file" />
        </button>
      </div>
      {problems.length > 0 && (
        <div class="keybindings-problems" role="status">
          <Codicon name="warning" /> {problems.length === 1 ? problems[0] : plural(problems.length, "1 problem in keybindings.json: {1}", "{0} problems in keybindings.json: {1}", problems.join(" "))}
        </div>
      )}
      {/* Each row says itself what is in it. */}
      <div class="keybinding-row header" aria-hidden="true">
        <span class="keybinding-cell command">{t("Command")}</span>
        <span class="keybinding-cell key">{t("Keybinding")}</span>
        <span class="keybinding-cell when">{t("When")}</span>
        <span class="keybinding-cell source">{t("Source")}</span>
      </div>
      <List />
      {edit && edit.kind !== "when" && <Recorder target={edit as { kind: "define" | "add"; row: KeybindingRow }} />}
    </div>
  );
}
