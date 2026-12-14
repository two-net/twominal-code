// Text editors, their decorations, and the tabs (SRS EXT-6).

import type * as vscode from "vscode";
import type { DecorationData, EditorData, EditorOptionsData, HostServices, TabGroupData, TabInputData } from "../../protocol/services";
import { eolText, fromIcon, fromMarkdowns, fromRange, fromSelection, snippetText, toRange, toSelection } from "../convert";
import { currentWork, type Extension } from "../extension";
import type { Host } from "../host";
import { isUri, Position, Range, Selection } from "./basics";
import type { Document, Documents } from "./documents";
import { TextEditorRevealType, type EndOfLine, type TextEditorCursorStyle, type TextEditorLineNumbersStyle } from "./enums";
import { EventEmitter } from "./events";
import { TabInputCustom, TabInputNotebook, TabInputNotebookDiff, TabInputTerminal, TabInputText, TabInputTextDiff, TabInputWebview } from "./objects";

interface SentEdit {
  range: Range;
  text: string;
  forceMoveMarkers: boolean;
}

/** Collects what `TextEditor.edit` is to do. */
class EditBuilder implements vscode.TextEditorEdit {
  readonly edits: SentEdit[] = [];
  eol: EndOfLine | undefined;
  open = true;

  constructor(private readonly document: Document) {}

  private add(range: vscode.Range, text: string, forceMoveMarkers: boolean): void {
    if (!this.open) throw new Error("Edit is only valid while callback runs");
    this.edits.push({ range: this.document.validRange(range), text, forceMoveMarkers });
  }
  replace(location: vscode.Position | vscode.Range | vscode.Selection, value: string): void {
    if (Position.is(location)) this.add(new Range(location, location), value, false);
    else if (Range.is(location)) this.add(location, value, false);
    else throw new Error("Unrecognized location");
  }
  insert(location: vscode.Position, value: string): void {
    this.add(new Range(location, location), value, true);
  }
  delete(location: vscode.Range | vscode.Selection): void {
    if (!Range.is(location)) throw new Error("Unrecognized location");
    this.add(location, "", true);
  }
  setEndOfLine(eol: EndOfLine): void {
    if (!eolText(eol)) throw new Error("Illegal argument: endOfLine");
    this.eol = eol;
  }
}

const TYPE_OPTIONS = ["before", "after"] as const;
const PICTURES = new Set(["gutterIconPath", "contentIconPath"]);

/** The looks of a decoration, with pictures as addresses and colours of the theme by name. */
function looks(extension: Extension, options: object): Record<string, unknown> {
  const found: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined || value === null) continue;
    if (PICTURES.has(key)) {
      const icon = fromIcon(extension, value);
      if (icon && "light" in icon) found[key] = icon.light;
    } else if (["light", "dark", ...TYPE_OPTIONS].includes(key) && typeof value === "object") {
      found[key] = looks(extension, value as object);
    } else {
      found[key] = value;
    }
  }
  return found;
}

class Editor {
  readonly api: vscode.TextEditor;
  closed = false;
  selections: Selection[];
  visibleRanges: Range[];
  options: EditorOptionsData;
  column: number | undefined;

  constructor(
    readonly id: string,
    readonly document: Document,
    data: EditorData,
    private readonly owner: Editors,
  ) {
    this.selections = data.selections.map(toSelection);
    this.visibleRanges = data.visibleRanges.map(toRange);
    this.options = data.options;
    this.column = data.column;
    this.api = this.createApi();
  }

  private createApi(): vscode.TextEditor {
    const editor = this;
    const { window } = this.owner.host;
    const setSelections = (selections: readonly vscode.Selection[]) => {
      if (!Array.isArray(selections) || !selections.every((one) => Selection.is(one))) throw new Error("Illegal argument: selections must be an array of Selection");
      editor.selections = selections.map((one) => (one instanceof Selection ? one : new Selection(one.anchor, one.active)));
      // There is always a cursor.
      if (!editor.selections.length) editor.selections = [new Selection(0, 0, 0, 0)];
      if (!editor.closed) window.editors.onSetSelections(editor.id, editor.selections.map(fromSelection));
    };
    const setOptions = (options: vscode.TextEditorOptions) => {
      const { document, ...own } = { document: undefined, ...editor.options };
      void document;
      for (const key of ["tabSize", "insertSpaces", "cursorStyle", "lineNumbers"] as const) {
        const value = options[key];
        // "auto" leaves it to the window, which then says what it is.
        if (value !== undefined && value !== "auto") Object.assign(own, { [key]: key === "tabSize" ? Number(value) || own.tabSize : value });
      }
      if (options.indentSize !== undefined) own.indentSize = options.indentSize === "tabSize" ? undefined : Number(options.indentSize) || own.indentSize;
      editor.options = own;
      if (!editor.closed) void window.editors.setOptions(editor.id, { ...options }).catch(() => undefined);
    };
    const options: vscode.TextEditorOptions = {};
    const option = <T>(key: keyof vscode.TextEditorOptions, get: () => T) => Object.defineProperty(options, key, { enumerable: true, get, set: (value: T) => setOptions({ [key]: value }) });
    option("tabSize", () => editor.options.tabSize);
    option("indentSize", () => editor.options.indentSize ?? editor.options.tabSize);
    option("insertSpaces", () => editor.options.insertSpaces);
    option("cursorStyle", () => editor.options.cursorStyle as TextEditorCursorStyle);
    option("lineNumbers", () => editor.options.lineNumbers as TextEditorLineNumbersStyle);

    return Object.freeze<vscode.TextEditor>({
      get document() {
        return editor.document.api;
      },
      get selection() {
        return editor.selections[0]!;
      },
      set selection(value) {
        setSelections([value]);
      },
      get selections() {
        return editor.selections;
      },
      set selections(value) {
        setSelections(value);
      },
      get visibleRanges() {
        return editor.visibleRanges;
      },
      get options() {
        return options;
      },
      set options(value) {
        setOptions(value);
      },
      get viewColumn() {
        return editor.column;
      },
      edit: (callback, undo = { undoStopBefore: true, undoStopAfter: true }) => editor.edit(callback, undo),
      insertSnippet: async (snippet, location, undo) => {
        if (editor.closed) return false;
        const places = location === undefined ? editor.selections : Array.isArray(location) ? location : [location];
        const ranges = (places as (vscode.Position | vscode.Range)[]).map((place) => fromRange(Position.is(place) ? new Range(place, place) : editor.document.validRange(place as vscode.Range)));
        if (!ranges.length) return false;
        return window.editors.insertSnippet(editor.id, editor.document.version, snippetText(snippet), ranges, { undoStopBefore: undo?.undoStopBefore ?? true, undoStopAfter: undo?.undoStopAfter ?? true, keepWhitespace: undo?.keepWhitespace ?? false, work: currentWork() });
      },
      setDecorations: (type, ranges) => {
        if (!editor.closed) window.editors.onDecorations(editor.id, type.key, editor.owner.decorations(type.key, ranges));
      },
      revealRange: (range, type = TextEditorRevealType.Default) => {
        if (!editor.closed) window.editors.onReveal(editor.id, fromRange(editor.document.validRange(range)), type);
      },
      show: (column) => void editor.owner.show(editor.document.api, { viewColumn: column }).catch(() => undefined),
      hide: () => window.editors.onHide(editor.id),
    });
  }

  private async edit(callback: (builder: vscode.TextEditorEdit) => void, undo: { readonly undoStopBefore: boolean; readonly undoStopAfter: boolean }): Promise<boolean> {
    if (this.closed) throw new Error("TextEditor#edit not possible on closed editors");
    const builder = new EditBuilder(this.document);
    const { version } = this.document;
    callback(builder);
    builder.open = false;
    if (!builder.edits.length && builder.eol === undefined) return true;
    const sorted = [...builder.edits].sort((a, b) => a.range.start.compareTo(b.range.start) || a.range.end.compareTo(b.range.end));
    for (const [i, edit] of sorted.entries()) if (i > 0 && edit.range.start.isBefore(sorted[i - 1]!.range.end)) throw new Error("Overlapping ranges are not allowed!");
    return this.owner.host.window.editors.edit(
      this.id,
      version,
      builder.edits.map(({ range, text, forceMoveMarkers }) => ({ range: fromRange(range), text, forceMoveMarkers })),
      { eol: eolText(builder.eol), undoStopBefore: undo.undoStopBefore, undoStopAfter: undo.undoStopAfter, work: currentWork() },
    );
  }
}

function tabInput(input: TabInputData): unknown {
  const uri = (value: { toString(): string }) => value as vscode.Uri;
  switch (input.kind) {
    case "text":
      return new TabInputText(uri(input.uri));
    case "diff":
      return new TabInputTextDiff(uri(input.original), uri(input.modified));
    case "custom":
      return new TabInputCustom(uri(input.uri), input.viewType);
    case "webview":
      return new TabInputWebview(input.viewType);
    case "notebook":
      return new TabInputNotebook(uri(input.uri), input.type);
    case "notebookDiff":
      return new TabInputNotebookDiff(uri(input.original), uri(input.modified), input.type);
    case "terminal":
      return new TabInputTerminal();
    default:
      return undefined;
  }
}

interface KnownTab {
  id: string;
  api: vscode.Tab;
  /** What it looked like, to see whether it has changed. */
  kind: TabInputData["kind"];
  seen: string;
}
interface KnownGroup {
  data: TabGroupData;
  api: vscode.TabGroup;
  tabs: KnownTab[];
  seen: string;
}

class Tabs {
  private groups: KnownGroup[] = [];
  readonly tabsChanged = new EventEmitter<vscode.TabChangeEvent>();
  readonly groupsChanged = new EventEmitter<vscode.TabGroupChangeEvent>();

  constructor(private readonly host: Host) {}

  update(list: TabGroupData[]): void {
    const before = new Map(this.groups.map((group) => [group.data.id, group]));
    const groups = { opened: [] as vscode.TabGroup[], closed: [] as vscode.TabGroup[], changed: [] as vscode.TabGroup[] };
    const tabs = { opened: [] as vscode.Tab[], closed: [] as vscode.Tab[], changed: [] as vscode.Tab[] };
    this.groups = list.map((data) => {
      const known = before.get(data.id);
      before.delete(data.id);
      const group = known ?? this.createGroup(data);
      const seen = JSON.stringify([data.active, data.column]);
      if (!known) groups.opened.push(group.api);
      else if (known.seen !== seen) groups.changed.push(group.api);
      Object.assign(group, { data, seen });

      const old = new Map(group.tabs.map((tab) => [tab.id, tab]));
      group.tabs = data.tabs.map((tab) => {
        // One that shows its files in another way is another tab: what a tab has cannot change.
        const same = old.get(tab.id);
        const was = same?.kind === tab.input.kind ? same : undefined;
        if (was) old.delete(tab.id);
        const now = was ?? { id: tab.id, kind: tab.input.kind, api: this.createTab(group, tab.id, tabInput(tab.input)), seen: "" };
        const look = JSON.stringify([tab.label, tab.dirty, tab.pinned, tab.preview, tab.id === data.activeTab]);
        if (!was) tabs.opened.push(now.api);
        else if (was.seen !== look) tabs.changed.push(now.api);
        now.seen = look;
        return now;
      });
      tabs.closed.push(...[...old.values()].map((tab) => tab.api));
      return group;
    });
    for (const group of before.values()) {
      groups.closed.push(group.api);
      tabs.closed.push(...group.tabs.map((tab) => tab.api));
    }
    if (groups.opened.length || groups.closed.length || groups.changed.length) this.groupsChanged.fire(Object.freeze(groups));
    if (tabs.opened.length || tabs.closed.length || tabs.changed.length) this.tabsChanged.fire(Object.freeze(tabs));
  }

  private createGroup(data: TabGroupData): KnownGroup {
    const group: KnownGroup = {
      data,
      tabs: [],
      seen: "",
      api: Object.freeze<vscode.TabGroup>({
        get isActive() {
          return group.data.active;
        },
        get viewColumn() {
          return group.data.column;
        },
        get activeTab() {
          return group.tabs.find((tab) => tab.id === group.data.activeTab)?.api;
        },
        get tabs() {
          return Object.freeze(group.tabs.map((tab) => tab.api));
        },
      }),
    };
    return group;
  }

  private createTab(group: KnownGroup, id: string, input: unknown): vscode.Tab {
    let last = group.data.tabs.find((tab) => tab.id === id)!;
    const data = () => (last = group.data.tabs.find((tab) => tab.id === id) ?? last);
    return Object.freeze<vscode.Tab>({
      input,
      get label() {
        return data().label;
      },
      get group() {
        return group.api;
      },
      get isActive() {
        return group.data.activeTab === id;
      },
      get isDirty() {
        return data().dirty;
      },
      get isPinned() {
        return data().pinned;
      },
      get isPreview() {
        return data().preview;
      },
    });
  }

  private async close(what: unknown, preserveFocus = false): Promise<boolean> {
    const list = Array.isArray(what) ? what : [what];
    const ids: string[] = [];
    const groups: number[] = [];
    for (const one of list) {
      const group = this.groups.find(({ api }) => api === one);
      const tab = this.groups.flatMap((known) => known.tabs).find(({ api }) => api === one);
      if (group) groups.push(group.data.id);
      else if (tab) ids.push(tab.id);
      else throw new Error("Tab close: Invalid tab not found!");
    }
    const { editors } = this.host.window;
    const done = [ids.length ? await editors.closeTabs(ids, preserveFocus) : true, groups.length ? await editors.closeGroups(groups, preserveFocus) : true];
    return done.every(Boolean);
  }

  api(extension: Extension): vscode.TabGroups {
    const tabs = this;
    return Object.freeze({
      get all() {
        return Object.freeze(tabs.groups.map((group) => group.api));
      },
      get activeTabGroup() {
        return (tabs.groups.find((group) => group.data.active) ?? tabs.groups[0])!.api;
      },
      onDidChangeTabGroups: extension.event(this.groupsChanged.event),
      onDidChangeTabs: extension.event(this.tabsChanged.event),
      close: (what: unknown, preserveFocus?: boolean) => this.close(what, preserveFocus),
    }) as vscode.TabGroups;
  }
}

export class Editors {
  private readonly all = new Map<string, Editor>();
  private shown: Editor[] = [];
  private activeId: string | undefined;
  private nextType = 0;
  private readonly types = new Map<string, Extension>();
  readonly tabs: Tabs;

  readonly activeChanged = new EventEmitter<vscode.TextEditor | undefined>();
  readonly visibleChanged = new EventEmitter<readonly vscode.TextEditor[]>();
  readonly selectionChanged = new EventEmitter<vscode.TextEditorSelectionChangeEvent>();
  readonly rangesChanged = new EventEmitter<vscode.TextEditorVisibleRangesChangeEvent>();
  readonly optionsChanged = new EventEmitter<vscode.TextEditorOptionsChangeEvent>();
  readonly columnChanged = new EventEmitter<vscode.TextEditorViewColumnChangeEvent>();

  constructor(
    readonly host: Host,
    private readonly documents: Documents,
  ) {
    this.tabs = new Tabs(host);
  }

  get active(): vscode.TextEditor | undefined {
    return (this.activeId === undefined ? undefined : this.all.get(this.activeId))?.api;
  }
  get visible(): readonly vscode.TextEditor[] {
    return this.shown.map((editor) => editor.api);
  }

  readonly service: HostServices["editors"] = {
    onEditors: (visible, active) => {
      const [activeBefore, shownBefore] = [this.active, this.shown];
      const columns: Editor[] = [];
      this.shown = visible.flatMap((data) => {
        const document = this.documents.get(data.uri);
        if (!document) return [];
        let editor = this.all.get(data.id);
        if (!editor || editor.document !== document) {
          this.all.set(data.id, (editor = new Editor(data.id, document, data, this)));
        } else if (editor.column !== data.column) {
          editor.column = data.column;
          columns.push(editor);
        }
        return [editor];
      });
      for (const editor of [...this.all.values()]) {
        if (this.shown.includes(editor)) continue;
        editor.closed = true;
        if (this.all.get(editor.id) === editor) this.all.delete(editor.id);
      }
      this.activeId = active;
      if (shownBefore.length !== this.shown.length || shownBefore.some((editor, i) => editor !== this.shown[i])) this.visibleChanged.fire(this.visible);
      if (this.active !== activeBefore) this.activeChanged.fire(this.active);
      for (const editor of columns) this.columnChanged.fire({ textEditor: editor.api, viewColumn: editor.column! });
    },
    onSelections: (id, selections, kind) => {
      const editor = this.all.get(id);
      if (!editor) return;
      editor.selections = selections.map(toSelection);
      this.selectionChanged.fire({ textEditor: editor.api, selections: editor.selections, kind });
    },
    onVisibleRanges: (id, ranges) => {
      const editor = this.all.get(id);
      if (!editor) return;
      editor.visibleRanges = ranges.map(toRange);
      this.rangesChanged.fire({ textEditor: editor.api, visibleRanges: editor.visibleRanges });
    },
    onOptions: (id, options) => {
      const editor = this.all.get(id);
      if (!editor) return;
      editor.options = options;
      this.optionsChanged.fire({ textEditor: editor.api, options: { ...editor.api.options } });
    },
    onTabs: (groups) => this.tabs.update(groups),
  };

  async show(what: vscode.TextDocument | vscode.Uri, columnOrOptions?: number | vscode.TextDocumentShowOptions, preserveFocus?: boolean): Promise<vscode.TextEditor> {
    const uri = isUri(what) ? what : what.uri;
    if (isUri(what)) await this.documents.open(what);
    const options: vscode.TextDocumentShowOptions = typeof columnOrOptions === "object" && columnOrOptions !== null ? columnOrOptions : { viewColumn: columnOrOptions, preserveFocus };
    const id = await this.host.window.editors.show(uri, { column: options.viewColumn, preserveFocus: options.preserveFocus, preview: options.preview, selection: options.selection && fromRange(options.selection) });
    const editor = id === undefined ? undefined : this.all.get(id);
    if (!editor) throw new Error(`Could NOT open editor for "${uri.toString()}".`);
    return editor.api;
  }

  createDecorationType(extension: Extension, options: vscode.DecorationRenderOptions): vscode.TextEditorDecorationType {
    const key = `${extension.key}-${++this.nextType}`;
    this.types.set(key, extension);
    this.host.window.editors.onDecorationType(key, looks(extension, options));
    return Object.freeze({
      key,
      dispose: () => {
        if (this.types.delete(key)) this.host.window.editors.onDecorationTypeGone(key);
      },
    });
  }

  decorations(type: string, list: readonly vscode.Range[] | readonly vscode.DecorationOptions[]): DecorationData[] {
    const extension = this.types.get(type);
    return (list as readonly (vscode.Range | vscode.DecorationOptions)[]).map((one) => {
      if (Range.is(one)) return { range: fromRange(one) };
      const { range, hoverMessage, renderOptions } = one;
      return { range: fromRange(range), hover: fromMarkdowns(hoverMessage), options: renderOptions && extension && looks(extension, renderOptions) };
    });
  }
}
