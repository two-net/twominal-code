// The Keyboard Shortcuts editor (⌘K ⌘S): every command with its keys,
// searchable by name or by key, and changes written to keybindings.json.

import { computed, signal } from "@preact/signals";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { StandardKeyboardEvent } from "monaco-editor/base/browser/keyboardEvent";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { isMac } from "../../base/os";
import { errorMessage } from "../../platform/ipc";
import { executeCommand } from "../commands";
import { notifications } from "../notifications/notifications";
import { keybindingService } from "../services";
import { showContextMenu } from "../ui/contextMenu";
import { Codicon } from "../ui/labels";
import { vimActive } from "../vim/vimMode";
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
    notifications.error(`Cannot change keybindings.json: ${errorMessage(err)}`);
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

/** The editor's commands, also run from the row's context menu. */
function focusedRow(): KeybindingRow | undefined {
  return rows.peek().find((r) => r.id === focusedId.peek());
}

export const keybindingsEditor = {
  focused: focusedRow,
  define(row = focusedRow()) {
    if (row) editing.value = { kind: row.key ? "define" : "add", row };
  },
  add(row = focusedRow()) {
    if (row) editing.value = { kind: "add", row };
  },
  editWhen(row = focusedRow()) {
    if (row?.key) editing.value = { kind: "when", row };
  },
  remove(row = focusedRow()) {
    if (row?.key) void change((text) => removeKeybinding(text, row));
  },
  reset(row = focusedRow()) {
    if (row) void change((text) => resetKeybinding(text, row.command));
  },
  copy(row = focusedRow()) {
    if (row) void writeText(bindingJson(row));
  },
  showSame(row = focusedRow()) {
    if (row?.key) query.value = `"${row.key}"`;
  },
  search(text?: string) {
    if (text !== undefined) query.value = text;
    searchFocusRequest.value++;
  },
  toggleRecordSearch() {
    recordingSearch.value = !recordingSearch.peek();
    searchFocusRequest.value++;
  },
};

const searchFocusRequest = signal(0);

function rowMenu(row: KeybindingRow) {
  void showContextMenu([
    { label: "Copy", run: () => keybindingsEditor.copy(row) },
    { label: "Copy Command ID", run: () => void writeText(row.command) },
    { label: "Copy Command Title", run: () => void writeText(row.title) },
    "-",
    { label: row.key ? "Change Keybinding..." : "Add Keybinding...", run: () => keybindingsEditor.define(row) },
    ...(row.key ? [{ label: "Add Keybinding...", run: () => keybindingsEditor.add(row) }] : []),
    { label: "Change When Expression", enabled: !!row.key, run: () => keybindingsEditor.editWhen(row) },
    "-",
    { label: "Remove Keybinding", enabled: !!row.key, run: () => keybindingsEditor.remove(row) },
    { label: "Reset Keybinding", enabled: hasUserEntries(row), run: () => keybindingsEditor.reset(row) },
    "-",
    { label: "Show Same Keybindings", enabled: !!row.key, run: () => keybindingsEditor.showSame(row) },
  ]);
}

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
  const accept = () => {
    if (!key) return;
    const row = target.row;
    close();
    void change((text) => (target.kind === "add" || !row.key ? addKeybinding(text, row.command, key, row.when, row.args) : defineKeybinding(text, row, key)));
  };
  return (
    <div class="keybinding-recorder-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div class="keybinding-recorder" role="dialog" aria-label={`Keybinding for ${target.row.title}`}>
        <div class="keybinding-recorder-message">Press desired key combination and then press ENTER.</div>
        <input
          ref={input}
          class="keybinding-recorder-input"
          readOnly
          value={chords.map((c) => c.label).join(" ")}
          {...{ [OWN_KEYS_ATTRIBUTE]: "" }}
          onKeyDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Enter" && !hasModifier(e)) return accept();
            if (e.key === "Escape" && !hasModifier(e)) return close();
            const recorded = recordKey(e);
            if (!recorded) return;
            // Two chords at most; a third key starts again.
            setChords((prev) => (prev.length >= 2 ? [recorded] : [...prev, recorded]));
          }}
          onBlur={close}
        />
        {conflicts.length > 0 && (
          <div class="keybinding-recorder-conflicts">
            {conflicts.length === 1 ? "1 existing command has this keybinding" : `${conflicts.length} existing commands have this keybinding`}
          </div>
        )}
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
  const finish = (value: string | undefined) => {
    if (done.current) return;
    done.current = true;
    editing.value = undefined;
    if (value === undefined || value.trim() === (row.when ?? "")) return;
    void change((text) => changeWhen(text, row, value.trim() || undefined));
  };
  return (
    <input
      ref={input}
      class="input keybinding-when-input"
      defaultValue={row.when ?? ""}
      aria-label="When expression"
      {...{ [OWN_KEYS_ATTRIBUTE]: "" }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish((e.currentTarget as HTMLInputElement).value);
        else if (e.key === "Escape") finish(undefined);
      }}
      onBlur={(e) => finish((e.currentTarget as HTMLInputElement).value)}
    />
  );
}

function Row({ row, focused }: { row: KeybindingRow; focused: boolean }) {
  const edit = editing.value;
  return (
    <div
      class={`keybinding-row${focused ? " focused" : ""}${row.source === "User" ? " user" : ""}`}
      onMouseDown={() => (focusedId.value = row.id)}
      onDblClick={() => keybindingsEditor.define(row)}
      onContextMenu={(e) => {
        e.preventDefault();
        focusedId.value = row.id;
        rowMenu(row);
      }}
    >
      <span class="keybinding-cell command" title={row.command}>
        <span class="keybinding-edit" title={row.key ? "Change Keybinding" : "Add Keybinding"} onClick={() => keybindingsEditor.define(row)}>
          <Codicon name={row.key ? "edit" : "add"} />
        </span>
        <span class="keybinding-title">{row.title}</span>
        {row.title !== row.command && <span class="keybinding-id">{row.command}</span>}
      </span>
      <span class="keybinding-cell key">{row.chords.length > 0 && <Keys chords={row.chords} />}</span>
      <span class="keybinding-cell when" title={row.when}>
        {edit?.kind === "when" && edit.row.id === row.id ? <WhenEditor row={row} /> : (row.when ?? (row.key ? "—" : ""))}
      </span>
      <span class="keybinding-cell source">{row.source}</span>
    </div>
  );
}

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
    const mod = isMac() ? e.metaKey : e.ctrlKey;
    if (e.key === "ArrowDown") move(index + 1);
    else if (e.key === "ArrowUp") move(index - 1);
    else if (e.key === "PageDown") move(index + page);
    else if (e.key === "PageUp") move(index - page);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(items.length - 1);
    else if (e.key === "Enter") keybindingsEditor.define();
    else if (e.key === "Delete" || (isMac() && mod && e.key === "Backspace")) keybindingsEditor.remove();
    else if (mod && e.key === "c") keybindingsEditor.copy();
    else if ((mod && e.key === "f") || (vimActive.peek() && e.key === "/")) keybindingsEditor.search();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(items.length, Math.ceil((scrollTop + height) / ROW_HEIGHT) + OVERSCAN);
  return (
    <div
      ref={list}
      class="keybindings-list"
      tabIndex={0}
      role="grid"
      aria-label="Keybindings"
      data-vim-keys
      {...{ [OWN_KEYS_ATTRIBUTE]: "" }}
      onScroll={(e) => setScrollTop((e.currentTarget as HTMLElement).scrollTop)}
      onKeyDown={onKeyDown}
      onFocus={() => {
        if (index < 0 && items[0]) focusedId.value = items[0].id;
      }}
    >
      <div class="keybindings-spacer" style={{ height: `${items.length * ROW_HEIGHT}px` }}>
        {items.slice(first, last).map((row, i) => (
          <div key={row.id} class="keybinding-row-slot" style={{ top: `${(first + i) * ROW_HEIGHT}px` }} role="row">
            <Row row={row} focused={row.id === focus} />
          </div>
        ))}
      </div>
    </div>
  );
}

function SearchBox() {
  const input = useRef<HTMLInputElement>(null);
  const recording = recordingSearch.value;
  useLayoutEffect(() => {
    if (searchFocusRequest.value === 0) return;
    input.current?.focus();
    input.current?.select();
  }, [searchFocusRequest.value]);
  return (
    <div class="keybindings-search">
      <input
        ref={input}
        class="input keybindings-search-input"
        spellcheck={false}
        placeholder={recording ? "Recording Keys. Press Escape to exit" : "Type to search in keybindings"}
        aria-label="Search keybindings"
        value={query.value}
        data-autofocus
        {...(recording ? { [OWN_KEYS_ATTRIBUTE]: "" } : {})}
        onInput={(e) => (query.value = (e.currentTarget as HTMLInputElement).value)}
        onKeyDown={(e) => {
          const mod = isMac() ? e.metaKey : e.ctrlKey;
          if (mod && e.altKey && e.key.toLowerCase() === "k") {
            e.preventDefault();
            keybindingsEditor.toggleRecordSearch();
            return;
          }
          if (recording) {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Escape" && !hasModifier(e)) {
              recordingSearch.value = false;
              return;
            }
            const recorded = recordKey(e);
            if (!recorded) return;
            // A second key makes a chord with the first, as in VS Code.
            const current = query.peek().match(/^"([^"]*)"$/)?.[1];
            query.value = current && !current.includes(" ") ? `"${current} ${recorded.key}"` : `"${recorded.key}"`;
            return;
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            (e.currentTarget.closest(".keybindings-editor")?.querySelector(".keybindings-list") as HTMLElement | null)?.focus();
          }
        }}
      />
      {shown.value.length !== rows.value.length && <span class="keybindings-count">{shown.value.length === 1 ? "1 result" : `${shown.value.length} results`}</span>}
      <button
        type="button"
        class={`search-toggle${recording ? " checked" : ""}`}
        title={`Record Keys (${isMac() ? "⌥⌘K" : "Alt+Ctrl+K"})`}
        aria-label="Record Keys"
        aria-pressed={recording}
        onClick={() => keybindingsEditor.toggleRecordSearch()}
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
        <button type="button" class="action-button" title="Open Keyboard Shortcuts (JSON)" aria-label="Open Keyboard Shortcuts (JSON)" onClick={() => void executeCommand("workbench.action.openGlobalKeybindingsFile")}>
          <Codicon name="go-to-file" />
        </button>
      </div>
      {problems.length > 0 && (
        <div class="keybindings-problems" role="status">
          <Codicon name="warning" /> {problems.length === 1 ? problems[0] : `${problems.length} problems in keybindings.json: ${problems.join(" ")}`}
        </div>
      )}
      <div class="keybinding-row header" role="row">
        <span class="keybinding-cell command">Command</span>
        <span class="keybinding-cell key">Keybinding</span>
        <span class="keybinding-cell when">When</span>
        <span class="keybinding-cell source">Source</span>
      </div>
      <List />
      {edit && edit.kind !== "when" && <Recorder target={edit as { kind: "define" | "add"; row: KeybindingRow }} />}
    </div>
  );
}
