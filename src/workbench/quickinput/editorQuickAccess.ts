// Quick access in the active editor: go to line (":", ⌃G), go to symbol
// in the editor ("@", ⌘⇧O) and in the workspace ("#", ⌘T). Moving through
// the list previews the place; Escape goes back to where the cursor was.

import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { ILanguageFeaturesService } from "monaco-editor/editor/common/services/languageFeatures";
import { fuzzyMatch } from "../../base/filters";
import { t } from "../../base/l10n";
import { parseLine } from "./queries";
import { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { registerCommand } from "../commands";
import { editors, inputPath } from "../editor/editors";
import { relativeLabel } from "../workspace";
import { currentQuickInput, quickInput, registerQuickAccessProvider, type CancellationToken, type QuickPickItem } from "./quickinput";
import { registerCommandSource } from "./commandsQuickAccess";

// ---- Previewing in the active editor ----

interface Preview {
  editor: monaco.editor.ICodeEditor;
  state: monaco.editor.ICodeEditorViewState | null;
  decorations: monaco.editor.IEditorDecorationsCollection;
}

let preview: Preview | undefined;

function activeEditor(): monaco.editor.ICodeEditor | undefined {
  const editor = editors.activeCodeEditor();
  return editor?.getModel() ? editor : undefined;
}

function startPreview(editor: monaco.editor.ICodeEditor): Preview {
  if (preview?.editor !== editor) {
    endPreview(false);
    preview = { editor, state: editor.saveViewState(), decorations: editor.createDecorationsCollection() };
  }
  return preview;
}

function showRange(editor: monaco.editor.ICodeEditor, range: monaco.IRange): void {
  const p = startPreview(editor);
  editor.revealRangeInCenter(range, monaco.editor.ScrollType.Smooth);
  p.decorations.set([
    { range, options: { className: "rangeHighlight", isWholeLine: range.startLineNumber === range.endLineNumber && range.startColumn === range.endColumn } },
    { range, options: { overviewRuler: { color: { id: "editorOverviewRuler.rangeHighlightForeground" }, position: monaco.editor.OverviewRulerLane.Full } } },
  ]);
}

/** Ends the preview; `restore` puts the view back where it was. */
function endPreview(restore: boolean): void {
  if (!preview) return;
  preview.decorations.clear();
  if (restore && preview.state) preview.editor.restoreViewState(preview.state);
  preview = undefined;
}

function moveTo(editor: monaco.editor.ICodeEditor, range: monaco.IRange): void {
  endPreview(false);
  const start = { lineNumber: range.startLineNumber, column: range.startColumn };
  editor.setSelection({ startLineNumber: start.lineNumber, startColumn: start.column, endLineNumber: start.lineNumber, endColumn: start.column });
  editor.revealRangeInCenterIfOutsideViewport(range, monaco.editor.ScrollType.Smooth);
  editor.focus();
}

// ---- Go to line ----

interface LineItem extends QuickPickItem {
  range?: monaco.IRange;
}

function provideLine(filter: string): LineItem[] {
  const editor = activeEditor();
  if (!editor) return [{ label: t("Open a text editor first to go to a line.") }];
  const model = editor.getModel()!;
  const lines = model.getLineCount();
  const target = parseLine(filter, lines);
  if (!target) {
    const position = editor.getPosition();
    return [{ label: t("Current Line: {0}, Character: {1}. Type a line number between 1 and {2} to navigate to.", position?.lineNumber ?? 1, position?.column ?? 1, lines) }];
  }
  const column = Math.min(target.column ?? 1, model.getLineMaxColumn(target.line));
  return [
    {
      label: target.column ? t("Go to line {0} and character {1}.", target.line, column) : t("Go to line {0}.", target.line),
      range: { startLineNumber: target.line, startColumn: column, endLineNumber: target.line, endColumn: column },
    },
  ];
}

// ---- Symbols in the editor ----

const SYMBOL_KINDS = [
  "file", "module", "namespace", "package", "class", "method", "property", "field", "constructor", "enum", "interface",
  "function", "variable", "constant", "string", "number", "boolean", "array", "object", "key", "null", "enumMember",
  "struct", "event", "operator", "typeParameter",
] as const;

const KIND_GROUPS: Record<string, string> = {
  file: t("files"), module: t("modules"), namespace: t("namespaces"), package: t("packages"), class: t("classes"), method: t("methods"),
  property: t("properties"), field: t("fields"), constructor: t("constructors"), enum: t("enumerations"), interface: t("interfaces"),
  function: t("functions"), variable: t("variables"), constant: t("constants"), string: t("strings"), number: t("numbers"),
  boolean: t("booleans"), array: t("arrays"), object: t("objects"), key: t("keys"), null: t("null"), enumMember: t("enumeration members"),
  struct: t("structs"), event: t("events"), operator: t("operators"), typeParameter: t("type parameters"),
};

const kindName = (kind: number) => SYMBOL_KINDS[kind] ?? "variable";
const kindIcon = (kind: number) => `symbol-${kindName(kind).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

interface FlatSymbol {
  name: string;
  detail?: string;
  kind: number;
  range: monaco.IRange;
  selectionRange: monaco.IRange;
  container?: string;
}

interface SymbolItem extends QuickPickItem {
  symbol?: FlatSymbol;
  found?: WorkspaceSymbol;
}

/** The document's symbols, flattened in document order. */
export async function documentSymbols(model: monaco.editor.ITextModel, token?: monaco.CancellationToken): Promise<FlatSymbol[] | undefined> {
  const providers = StandaloneServices.get(ILanguageFeaturesService).documentSymbolProvider.ordered(model);
  if (providers.length === 0) return undefined;
  const result: FlatSymbol[] = [];
  const add = (symbols: readonly monaco.languages.DocumentSymbol[], container?: string) => {
    for (const s of symbols) {
      result.push({ name: s.name, detail: s.detail, kind: s.kind, range: s.range, selectionRange: s.selectionRange, container });
      if (s.children?.length) add(s.children, s.name);
    }
  };
  for (const provider of providers) {
    try {
      const symbols = await provider.provideDocumentSymbols(model, token ?? new monaco.CancellationTokenSource().token);
      if (symbols?.length) {
        add(symbols);
        break;
      }
    } catch (err) {
      console.error(err);
    }
  }
  result.sort((a, b) => a.range.startLineNumber - b.range.startLineNumber || a.range.startColumn - b.range.startColumn);
  return result;
}

let waiting: monaco.IDisposable | undefined;

/** Asks again once something knows the document's language: that may come after the first file that is in it. */
export function askOnceKnown(model: monaco.editor.ITextModel, token: CancellationToken): void {
  waiting?.dispose();
  const registry = StandaloneServices.get(ILanguageFeaturesService).documentSymbolProvider;
  const mine = registry.onDidChange(() => {
    const over = token.cancelled || model.isDisposed();
    if (!over && !registry.has(model)) return;
    mine.dispose();
    const session = currentQuickInput.peek();
    if (!over) session?.onValueChange(session.value.peek());
  });
  waiting = mine;
}

async function provideSymbols(filter: string, token: CancellationToken): Promise<SymbolItem[]> {
  const editor = activeEditor();
  if (!editor) return [{ label: t("To go to a symbol, first open a text editor with symbol information.") }];
  const model = editor.getModel()!;
  const symbols = await documentSymbols(model);
  if (token.cancelled) return [];
  if (!symbols) {
    askOnceKnown(model, token);
    return [{ label: t("The active text editor does not provide symbol information.") }];
  }
  // "@:" groups by kind.
  const byKind = filter.startsWith(":");
  const query = (byKind ? filter.slice(1) : filter).trim();
  let items: { item: SymbolItem; score: number; index: number }[] = [];
  symbols.forEach((symbol, index) => {
    const match = query ? fuzzyMatch(query, symbol.name) : undefined;
    if (query && !match) return;
    items.push({
      item: { label: symbol.name, description: symbol.container, icon: kindIcon(symbol.kind), symbol, highlights: match ? { label: match.ranges } : undefined },
      score: match?.score ?? 0,
      index,
    });
  });
  if (query) items.sort((a, b) => b.score - a.score || a.index - b.index);
  if (byKind) {
    items = items.sort((a, b) => kindName(a.item.symbol!.kind).localeCompare(kindName(b.item.symbol!.kind)) || a.index - b.index);
    const counts = new Map<number, number>();
    for (const i of items) counts.set(i.item.symbol!.kind, (counts.get(i.item.symbol!.kind) ?? 0) + 1);
    let last = -1;
    for (const i of items) {
      const kind = i.item.symbol!.kind;
      if (kind !== last) {
        i.item = { ...i.item, separator: `${KIND_GROUPS[kindName(kind)] ?? kindName(kind)} (${counts.get(kind)})` };
        last = kind;
      }
    }
  } else if (items.length) {
    items[0].item = { ...items[0].item, separator: t("symbols ({0})", items.length) };
  }
  if (items.length === 0) return [{ label: t("No matching editor symbols") }];
  return items.map((i) => i.item);
}

// ---- Symbols in the workspace ----

export interface WorkspaceSymbol {
  name: string;
  kind: number;
  container?: string;
  uri: monaco.Uri;
  /** Its name in the file. */
  range: monaco.IRange;
  /** Finds out where it is, if that is not known yet. */
  locate?(): Promise<monaco.IRange | undefined>;
  /** All of it, if that is known. */
  extent?: monaco.IRange;
}

export interface WorkspaceSymbolProvider {
  provideWorkspaceSymbols(query: string, token: CancellationToken): Promise<WorkspaceSymbol[]>;
}

const workspaceProviders: WorkspaceSymbolProvider[] = [];

/** Extensions add theirs here (SRS EXT-6). */
export function registerWorkspaceSymbolProvider(provider: WorkspaceSymbolProvider): () => void {
  workspaceProviders.push(provider);
  return () => {
    const i = workspaceProviders.indexOf(provider);
    if (i >= 0) workspaceProviders.splice(i, 1);
  };
}

/** The symbols of the files that are open here, which no extension may know. */
const openFilesProvider: WorkspaceSymbolProvider = {
  async provideWorkspaceSymbols(query, token) {
    const result: WorkspaceSymbol[] = [];
    for (const file of textFiles.files.value) {
      if (!file.path || token.cancelled) continue;
      const symbols = await documentSymbols(file.model);
      for (const s of symbols ?? []) {
        if (!query || fuzzyMatch(query, s.name)) result.push({ name: s.name, kind: s.kind, container: s.container, uri: file.resource, range: s.selectionRange, extent: s.range });
      }
    }
    return result;
  },
};

/** Each symbol once: what is open here is known to its extension as well. */
async function provided(query: string, token: CancellationToken): Promise<WorkspaceSymbol[]> {
  const all = await Promise.all([...workspaceProviders, openFilesProvider].map((p) => p.provideWorkspaceSymbols(query, token).catch(() => [])));
  const seen = new Set<string>();
  return all.flat().filter(({ uri, name, range, locate }) => {
    const key = `${uri.toString()}#${range.startLineNumber}#${name}`;
    if (seen.has(key) && !locate) return false;
    return seen.add(key);
  });
}

/** The symbols with names like `query`, each with its icon. */
export async function workspaceSymbols(query: string): Promise<(WorkspaceSymbol & { icon: string })[]> {
  return (await provided(query, { cancelled: false })).map((symbol) => ({ ...symbol, icon: kindIcon(symbol.kind) }));
}

async function provideWorkspaceSymbols(filter: string, token: CancellationToken): Promise<SymbolItem[]> {
  const query = filter.trim();
  const results = await provided(query, token);
  if (token.cancelled) return [];
  const scored: { item: SymbolItem; score: number }[] = [];
  for (const symbol of results) {
    const match = query ? fuzzyMatch(query, symbol.name) : undefined;
    if (query && !match) continue;
    const place = symbol.uri.scheme === "file" ? relativeLabel(symbol.uri.fsPath) : symbol.uri.path;
    scored.push({
      item: {
        label: symbol.name,
        description: symbol.container ? `${symbol.container} • ${place}` : place,
        icon: kindIcon(symbol.kind),
        highlights: match ? { label: match.ranges } : undefined,
        found: symbol,
      },
      score: match?.score ?? 0,
    });
  }
  scored.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label));
  if (scored.length === 0) return [{ label: query ? t("No matching workspace symbols") : t("Type to search for workspace symbols") }];
  return scored.slice(0, 200).map((s) => s.item);
}

/** Markdown headings as symbols, so "@" works in Markdown files. */
function registerMarkdownSymbols(): void {
  monaco.languages.registerDocumentSymbolProvider("markdown", {
    displayName: t("Markdown headings"),
    provideDocumentSymbols(model) {
      const roots: monaco.languages.DocumentSymbol[] = [];
      const stack: { level: number; symbol: monaco.languages.DocumentSymbol }[] = [];
      let fence: string | undefined;
      const lines = model.getLinesContent();
      lines.forEach((text, i) => {
        const fenceMatch = /^\s*(```|~~~)/.exec(text);
        if (fenceMatch) fence = fence === fenceMatch[1] ? undefined : (fence ?? fenceMatch[1]);
        if (fence) return;
        const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(text);
        if (!heading) return;
        const level = heading[1].length;
        const line = i + 1;
        const symbol: monaco.languages.DocumentSymbol = {
          name: heading[2],
          detail: "",
          kind: monaco.languages.SymbolKind.String,
          tags: [],
          range: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: text.length + 1 },
          selectionRange: { startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: text.length + 1 },
          children: [],
        };
        while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
        const parent = stack[stack.length - 1];
        if (parent) parent.symbol.children!.push(symbol);
        else roots.push(symbol);
        stack.push({ level, symbol });
      });
      // A heading's section runs to the next heading of its level or above.
      const close = (symbols: monaco.languages.DocumentSymbol[], end: number) => {
        symbols.forEach((s, i) => {
          const next = symbols[i + 1]?.range.startLineNumber;
          const last = next ? next - 1 : end;
          s.range = { ...s.range, endLineNumber: last, endColumn: model.getLineMaxColumn(last) };
          close(s.children ?? [], last);
        });
      };
      close(roots, lines.length);
      return roots;
    },
  });
}

export function startEditorQuickAccess(): void {
  registerMarkdownSymbols();
  registerQuickAccessProvider({
    prefix: ":",
    placeholder: "",
    help: t("Go to Line/Column"),
    provide: (filter) => provideLine(filter),
    onActive: (item) => {
      const editor = activeEditor();
      const range = (item as LineItem | undefined)?.range;
      if (editor && range) showRange(editor, range);
    },
    accept: (item) => {
      const editor = activeEditor();
      const range = (item as LineItem).range;
      if (editor && range) moveTo(editor, range);
      else endPreview(true);
    },
    onCancel: () => endPreview(true),
  });
  registerQuickAccessProvider({
    prefix: "@",
    placeholder: "",
    help: t("Go to Symbol in Editor"),
    provide: (filter, token) => provideSymbols(filter, token),
    onActive: (item) => {
      const editor = activeEditor();
      const symbol = (item as SymbolItem | undefined)?.symbol;
      if (editor && symbol) showRange(editor, symbol.range);
    },
    accept: (item, { sideways }) => {
      const editor = activeEditor();
      const symbol = (item as SymbolItem).symbol;
      if (!editor || !symbol) return endPreview(true);
      if (sideways) {
        endPreview(true);
        const input = editors.activeInput;
        const path = input ? inputPath(input) : undefined;
        if (path) {
          const group = editors.neighbourOf(editors.activeGroup.value, "right") ?? editors.splitGroup(editors.activeGroup.value, "right", false);
          void editors.openFile(path, { group, selection: symbol.selectionRange, preview: false });
        }
        return;
      }
      moveTo(editor, symbol.selectionRange);
    },
    onCancel: () => endPreview(true),
  });
  registerQuickAccessProvider({
    prefix: "#",
    placeholder: "",
    help: t("Go to Symbol in Workspace"),
    provide: (filter, token) => provideWorkspaceSymbols(filter, token),
    accept: (item, { sideways }) => {
      const { found } = item as SymbolItem;
      if (!found) return;
      let group = editors.activeGroup.value;
      if (sideways) group = editors.neighbourOf(group, "right") ?? editors.splitGroup(group, "right", false);
      void (async () => editors.openPlace(found.uri, { group, selection: (await found.locate?.()) ?? found.range, preview: false }))();
    },
  });

  // The active editor's own actions (Format Document, Fold All, ...) join the palette.
  const replaced = new Set(["editor.action.quickCommand", "editor.action.quickOutline", "editor.action.gotoLine"]);
  registerCommandSource(() =>
    (activeEditor()?.getSupportedActions() ?? [])
      .filter((a) => a.label && !replaced.has(a.id))
      .map((a) => ({ id: a.id, label: a.label })),
  );
  // Monaco's own palette, outline and go-to-line give way to these.
  monaco.editor.addKeybindingRules([...replaced].map((id) => ({ keybinding: 0, command: `-${id}` })));
  registerCommand({ id: "editor.action.quickCommand", title: t("Command Palette"), f1: false, run: () => quickInput.show(">") });
  registerCommand({ id: "editor.action.quickOutline", title: t("Quick Outline"), f1: false, run: () => quickInput.show("@") });
  registerCommand({ id: "editor.action.gotoLine", title: t("Go to Line/Column..."), f1: false, run: () => quickInput.show(":") });

  registerCommand({ id: "workbench.action.gotoLine", title: t("Go to Line/Column..."), category: t("Go"), run: () => quickInput.show(":") });
  registerCommand({ id: "workbench.action.gotoSymbol", title: t("Go to Symbol in Editor..."), category: t("Go"), run: () => quickInput.show("@") });
  registerCommand({ id: "workbench.action.showAllSymbols", title: t("Go to Symbol in Workspace..."), category: t("Go"), run: () => quickInput.show("#") });
}
