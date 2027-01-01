// Text editors and tabs between the window and the extension host (SRS
// EXT-6). The host knows every editor that is on the screen: both sides of a
// diff count, and an editor that shows another file is another one.

import { effect } from "@preact/signals";
import { until } from "../../../base/until";
import { SnippetController2 } from "monaco-editor/editor/contrib/snippet/browser/snippetController2";
import { DisposableStore } from "../../../base/event";
import { applyModelOptions, monaco } from "../../../editor-core/monaco";
import { changeLineEnds } from "../../../editor-core/textEdits";
import { textFiles } from "../../../editor-core/textFiles";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { EditorData, EditorOptionsData, RangeData, SelectionData, TabGroupData, TabInputData, WindowServices } from "../../../extension-host/protocol/services";
import { errorMessage } from "../../../platform/ipc";
import { agentEdits } from "../../agents/agentEdits";
import { closeEntries } from "../../editor/editorActions";
import { editors, inputName, isDirty, ownEditorFor, type EditorEntry, type EditorGroup, type EditorInput } from "../../editor/editors";
import { comparesCells } from "../../notebook/NotebookDiffPage";
import { NotebookInput } from "../../notebook/notebookInput";
import { notebooks } from "../../notebook/notebooks";
import { mainLog } from "../../output/output";
import { clipboardFor } from "../../snippets/snippets";
import { Decorations } from "./decorations";
import { monacoRange, monacoUri, rangeData, type HostDocuments } from "./documents";

type CodeEditor = monaco.editor.ICodeEditor;

/** The API's numbers for what moved the cursor. */
const KINDS: Record<string, number> = { keyboard: 1, mouse: 2 };
const COMMAND = 3;
const CURSORS = ["line", "block", "underline", "line-thin", "block-outline", "underline-thin"] as const;
const LINE_NUMBERS = ["off", "on", "relative", "interval"] as const;
/** The API's places for a new editor. */
export const ACTIVE = -1;
const BESIDE = -2;
/** How long an editor may take until it is on the screen. */
const SHOW_LIMIT = 3000;

/** The decorations of VS Code's own extension for conflicts. It goes by the markers in a text. */
const OF_CONFLICTS = "vscode.merge-conflict-";

const selectionData = (selection: monaco.Selection): SelectionData => [selection.selectionStartLineNumber - 1, selection.selectionStartColumn - 1, selection.positionLineNumber - 1, selection.positionColumn - 1];
const monacoSelection = ([line, character, activeLine, activeCharacter]: SelectionData) => new monaco.Selection(line + 1, character + 1, activeLine + 1, activeCharacter + 1);

const idOf = (editor: CodeEditor, model: monaco.editor.ITextModel) => `${editor.getId()},${model.id}`;
const tabId = (group: EditorGroup, input: EditorInput) => `${group.id}/${input.id}`;

function optionsData(editor: CodeEditor, model: monaco.editor.ITextModel): EditorOptionsData {
  const { tabSize, indentSize, insertSpaces } = model.getOptions();
  const cursor = editor.getOption(monaco.editor.EditorOption.cursorStyle);
  const lines = editor.getOption(monaco.editor.EditorOption.lineNumbers).renderType;
  return { tabSize, indentSize: indentSize === tabSize ? undefined : indentSize, insertSpaces, cursorStyle: cursor, lineNumbers: Math.min(lines, LINE_NUMBERS.length - 1) };
}

function inputData(input: EditorInput): TabInputData {
  switch (input.kind) {
    case "text":
      return { kind: "text", uri: input.file.resource };
    case "diff": {
      const sides = { original: input.original.uri, modified: (input.modifiedModel ?? input.modified.model).uri };
      const type = comparesCells(input);
      return type === undefined ? { kind: "diff", ...sides } : { kind: "notebookDiff", ...sides, type };
    }
    case "imageDiff":
      return { kind: "diff", original: input.original, modified: input.modified };
    case "image":
    case "binary":
      return { kind: "text", uri: monaco.Uri.file(input.path) };
    default: {
      if (input.type === "terminalEditor") return { kind: "terminal" };
      if (input instanceof NotebookInput) return { kind: "notebook", uri: input.resource, type: input.editorType };
      if (input.editorType && input.resource) return { kind: "custom", uri: input.resource, viewType: input.editorType };
      // As an image: the API has no name for the app's own editors.
      if (input.resource && ownEditorFor(input.resource.path)) return { kind: "text", uri: input.resource };
      const viewType = input.context?.activeWebviewPanelId;
      return typeof viewType === "string" ? { kind: "webview", viewType } : { kind: "other" };
    }
  }
}

interface Visible {
  editor: CodeEditor;
  model: monaco.editor.ITextModel;
  group: EditorGroup;
  store: DisposableStore;
}

export class HostEditors {
  private visible = new Map<string, Visible>();
  readonly decorations = new Decorations();
  private sentTabs = "";

  constructor(
    private readonly run: HostRun,
    private readonly documents: HostDocuments,
  ) {}

  start(): void {
    const { store } = this.run;
    store.add({
      dispose: effect(() => {
        for (const group of editors.groups.value) void [group.viewVersion.value, group.active.value];
        void editors.activeGroup.value;
        this.sync();
      }),
    });
    let waiting = false;
    let ended = false;
    const sendSoon = () => {
      if (waiting) return;
      waiting = true;
      // Several things change together when an editor opens.
      queueMicrotask(() => {
        waiting = false;
        if (!ended) this.sendTabs();
      });
    };
    store.add({
      dispose: effect(() => {
        this.tabs();
        sendSoon();
      }),
    });
    store.add({
      dispose: () => {
        ended = true;
        for (const { store } of this.visible.values()) store.dispose();
        this.decorations.dispose();
      },
    });
  }

  get(id: string): Visible | undefined {
    return this.visible.get(id);
  }

  /** The id of the editor that a group shows. */
  shownBy(group: EditorGroup, model: monaco.editor.ITextModel): string | undefined {
    return [...this.visible].find(([, one]) => one.group === group && one.model === model)?.[0];
  }

  /** Tells the host which editors there are. Also for whoever cannot wait until the page has drawn them. */
  sync(): void {
    const groups = editors.groups.peek();
    const found: { editor: CodeEditor; model: monaco.editor.ITextModel; group: EditorGroup }[] = [];
    for (const group of groups) {
      for (const editor of group.view?.codeEditors() ?? []) {
        const model = editor.getModel();
        if (model && !model.isDisposed()) found.push({ editor, model, group });
      }
    }
    this.documents.show(found.map(({ model }) => model));
    const known = found.filter(({ model }) => this.documents.has(model));

    const next = new Map<string, Visible>();
    for (const one of known) {
      const id = idOf(one.editor, one.model);
      const before = this.visible.get(id);
      next.set(id, before ? Object.assign(before, { group: one.group }) : { ...one, store: this.follow(id, one.editor, one.model) });
    }
    for (const [id, { store }] of this.visible) {
      if (next.has(id)) continue;
      store.dispose();
      this.decorations.forget(id);
    }
    this.visible = next;
    const data = [...next].map(([id, { editor, model, group }]): EditorData => ({
      id,
      uri: model.uri,
      selections: (editor.getSelections() ?? [new monaco.Selection(1, 1, 1, 1)]).map(selectionData),
      visibleRanges: editor.getVisibleRanges().map(rangeData),
      options: optionsData(editor, model),
      column: groups.indexOf(group) + 1,
    }));
    const input = editors.activeGroup.value.active.value?.input;
    const active = editors.activeCodeEditor() ?? (input instanceof NotebookInput ? input.focusedEditor() : undefined);
    const model = active?.getModel();
    const activeId = active && model ? idOf(active, model) : undefined;
    this.run.host.editors.onEditors(data, activeId !== undefined && next.has(activeId) ? activeId : undefined);
  }

  private follow(id: string, editor: CodeEditor, model: monaco.editor.ITextModel): DisposableStore {
    const store = new DisposableStore();
    const { host } = this.run;
    store.add(editor.onDidChangeCursorSelection(({ selection, secondarySelections, source }) => host.editors.onSelections(id, [selection, ...secondarySelections].map(selectionData), KINDS[source] ?? COMMAND)));
    let sent = "";
    let frame = 0;
    const ranges = () => {
      frame = 0;
      const list = editor.getVisibleRanges().map(rangeData);
      if (JSON.stringify(list) === sent) return;
      sent = JSON.stringify(list);
      host.editors.onVisibleRanges(id, list);
    };
    // Scrolling tells of every frame; one message for each is enough.
    const later = () => void (frame ||= requestAnimationFrame(ranges));
    store.add(editor.onDidScrollChange(later));
    store.add(editor.onDidLayoutChange(later));
    store.add({ dispose: () => cancelAnimationFrame(frame) });
    let options = JSON.stringify(optionsData(editor, model));
    const changed = () => {
      // The editor may hear of something else before it lets go of a text that is closed.
      if (model.isDisposed()) return;
      const now = optionsData(editor, model);
      if (JSON.stringify(now) === options) return;
      options = JSON.stringify(now);
      host.editors.onOptions(id, now);
    };
    store.add(model.onDidChangeOptions(changed));
    store.add(editor.onDidChangeConfiguration(changed));
    return store;
  }

  /** Read in an effect, it follows everything that tabs show. */
  private tabs(): TabGroupData[] {
    const active = editors.activeGroup.value;
    return editors.groups.value.map((group, index) => {
      const shown = group.active.value;
      return {
        id: group.id,
        column: index + 1,
        active: group === active,
        activeTab: shown && tabId(group, shown.input),
        tabs: group.editors.value.map(({ input, preview }) => ({ id: tabId(group, input), label: inputName(input), input: inputData(input), dirty: isDirty(input), pinned: false, preview })),
      };
    });
  }

  private sendTabs(): void {
    const tabs = this.tabs();
    const text = JSON.stringify(tabs);
    if (text === this.sentTabs) return;
    this.sentTabs = text;
    this.run.host.editors.onTabs(tabs);
  }
}

/** The group for the API's number of a column, made if there is none. The active one is passed over if it is locked, unless it has the editor. */
export function groupFor(column: number | undefined, has: (group: EditorGroup) => boolean = () => false): EditorGroup {
  const groups = editors.groups.peek();
  const active = editors.activeGroup.peek();
  if (column === undefined || column === ACTIVE || column === 0) return editors.groupToOpenIn(has);
  if (column === BESIDE) return editors.neighbourOf(active, "right") ?? editors.splitGroup(active, "right", false);
  return groups[column - 1] ?? editors.splitGroup(groups[groups.length - 1]!, "right", false);
}

const entriesOf = (ids: readonly string[]): Map<EditorGroup, EditorEntry[]> => {
  const found = new Map<EditorGroup, EditorEntry[]>();
  for (const group of editors.groups.peek()) {
    const entries = group.editors.peek().filter(({ input }) => ids.includes(tabId(group, input)));
    if (entries.length) found.set(group, entries);
  }
  return found;
};

async function closeAll(byGroup: Map<EditorGroup, EditorEntry[]>): Promise<boolean> {
  for (const [group, entries] of byGroup) if (!(await closeEntries(group, entries))) return false;
  return true;
}

export function editorServices(hostEditors: HostEditors): WindowServices["editors"] {
  /** The editor that an extension means, if its text is still the one that it saw. */
  const at = (id: string, version?: number): Visible | undefined => {
    const found = hostEditors.get(id);
    if (!found || found.editor.getModel() !== found.model) return undefined;
    return version === undefined || found.model.getVersionId() === version ? found : undefined;
  };
  const canEdit = ({ editor }: Visible) => !editor.getOption(monaco.editor.EditorOption.readOnly);
  const { decorations } = hostEditors;
  /** What an extension types into an editor for an agent is saved and recorded as what the agent writes itself. */
  const type = async (id: string, work: number | undefined, edit: () => boolean): Promise<boolean> => {
    const file = textFiles.byUri(at(id)?.model.uri.toString() ?? "");
    const forAgent = agentEdits(work);
    if (!forAgent || file?.path === undefined) return edit();
    return forAgent([file.path], async () => {
      const done = edit();
      if (done) await file.save({ reason: "explicit", skipParticipants: true }).catch((error: unknown) => mainLog.warn(`Cannot save ${file.name.peek()}: ${errorMessage(error)}`));
      return done;
    });
  };

  return {
    show: async (given, { column, preserveFocus, preview, selection }) => {
      const cell = monaco.editor.getModel(monacoUri(given));
      if (cell && notebooks.withCell(cell)) {
        const group = column === undefined ? undefined : groupFor(column);
        await editors.openResource(cell.uri, { group, preserveFocus, preview, selection: selection && monacoRange(selection) });
        hostEditors.sync();
        return editors.groups.peek().map((one) => hostEditors.shownBy(one, cell)).find((id) => id !== undefined);
      }
      const file = await textFiles.openResource(monacoUri(given));
      const group = groupFor(column, (one) => !!one.find(file.resource.toString()));
      editors.openInput({ kind: "text", id: file.resource.toString(), file }, { group, preserveFocus, preview, selection: selection && monacoRange(selection) });
      await until(() => (group.view?.codeEditor()?.getModel() === file.model ? true : undefined), SHOW_LIMIT);
      hostEditors.sync();
      return hostEditors.shownBy(group, file.model);
    },
    edit: (id, version, edits, { eol, undoStopBefore, undoStopAfter, work }) =>
      type(id, work, () => {
        const found = at(id, version);
        if (!found || !canEdit(found)) return false;
        const { editor, model } = found;
        if (undoStopBefore) editor.pushUndoStop();
        if (edits.length) editor.executeEdits("extension", edits.map(({ range, text, forceMoveMarkers }) => ({ range: monacoRange(range), text, forceMoveMarkers })));
        if (eol) changeLineEnds(model, eol === "\r\n" ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF);
        if (undoStopAfter) editor.pushUndoStop();
        return true;
      }),
    insertSnippet: async (id, version, snippet, ranges, { undoStopBefore, undoStopAfter, keepWhitespace, work }) => {
      const clipboardText = await clipboardFor(snippet);
      return type(id, work, () => {
        const found = at(id, version);
        const controller = found && SnippetController2.get(found.editor);
        if (!found || !controller || !canEdit(found)) return false;
        found.editor.setSelections(ranges.map((range) => monaco.Selection.fromRange(monacoRange(range), monaco.SelectionDirection.LTR)));
        controller.insert(snippet, { overwriteBefore: 0, overwriteAfter: 0, undoStopBefore, undoStopAfter, adjustWhitespace: !keepWhitespace, clipboardText });
        found.editor.focus();
        return true;
      });
    },
    onSetSelections: (id, selections) => at(id)?.editor.setSelections(selections.map(monacoSelection), "api"),
    setOptions: async (id, options) => {
      const found = at(id);
      if (!found) return;
      const { editor, model } = found;
      const { tabSize, indentSize, insertSpaces, cursorStyle, lineNumbers } = options;
      // What the settings and the text itself say.
      if (tabSize === "auto" || insertSpaces === "auto") applyModelOptions(model, textFiles.byUri(model.uri.toString())?.path);
      model.updateOptions({
        ...(typeof tabSize === "number" && { tabSize, indentSize: tabSize }),
        ...(typeof indentSize === "number" && { indentSize }),
        ...(indentSize === "tabSize" && { indentSize: model.getOptions().tabSize }),
        ...(typeof insertSpaces === "boolean" && { insertSpaces }),
      });
      if (typeof cursorStyle === "number") editor.updateOptions({ cursorStyle: CURSORS[cursorStyle - 1] });
      if (typeof lineNumbers === "number") editor.updateOptions({ lineNumbers: LINE_NUMBERS[lineNumbers] });
    },
    onReveal: (id, data: RangeData, type) => {
      const editor = at(id)?.editor;
      const range = monacoRange(data);
      if (type === 1) editor?.revealRangeInCenter(range);
      else if (type === 2) editor?.revealRangeInCenterIfOutsideViewport(range);
      else if (type === 3) editor?.revealRangeAtTop(range);
      else editor?.revealRange(range);
    },
    onHide: (id) => {
      const found = at(id);
      const entry = found?.group.active.peek();
      if (found && entry) void closeEntries(found.group, [entry]);
    },
    onDecorationType: (key, options) => decorations.addType(key, options),
    onDecorationTypeGone: (key) => decorations.removeType(key),
    onDecorations: (id, key, list) => {
      const found = at(id);
      if (!found) return;
      // What is in conflict for Git opens as the file. What opens as a comparison is a change like any other.
      if (key.startsWith(OF_CONFLICTS) && found.editor.getOption(monaco.editor.EditorOption.inDiffEditor)) return;
      decorations.set(id, found.editor, key, list);
    },
    closeTabs: (ids) => closeAll(entriesOf(ids)),
    closeGroups: (ids) => closeAll(new Map(editors.groups.peek().filter(({ id }) => ids.includes(id)).map((group) => [group, [...group.editors.peek()]]))),
  };
}
