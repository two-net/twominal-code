// Inline assist (SRS AP-8): what the user wants changed in some lines of a
// file, what the agent proposes, and taking it over. The conversation is in
// src/agent-host/assist.ts, the box in the editor in AssistBox.tsx.

import { signal } from "@preact/signals";
import type { AssistSession } from "../../../agent-host/assist";
import type { Part } from "../../../agent-host/assistText";
import { t } from "../../../base/l10n";
import { hunksOf, merge3, type Hunk } from "../../../base/lines";
import { basename, dirname, isEqualOrParent } from "../../../base/paths";
import { monaco } from "../../../editor-core/monaco";
import { minimalLineEdit } from "../../../editor-core/textEdits";
import { textFiles } from "../../../editor-core/textFiles";
import { errorMessage } from "../../../platform/ipc";
import { configuration } from "../../config/configuration";
import { settingValue } from "../../config/settingValue";
import { editors } from "../../editor/editors";
import { notifications } from "../../notifications/notifications";
import { product } from "../../product";
import { documentSymbols } from "../../quickinput/editorQuickAccess";
import { workspaceFolders } from "../../workspace";
import { agentHost, openAgentsPage, shownThread } from "../agentsService";

export const ASSIST_AGENT_SETTING = "twominal.inlineAssist.agent";

/** How soon the diff follows what the user types. */
const DELAY = 100;
/** A symbol of more lines than this is not taken whole because the cursor is in it. */
const SYMBOL_LINES = 100;

const textOf = (model: monaco.editor.ITextModel) => model.getValue(monaco.editor.EndOfLinePreference.LF);

export interface Lines {
  start: number;
  end: number;
}

/** The lines that a selection marks; for a cursor, its line. */
export function linesOfSelection(selection: monaco.IRange): Lines {
  const { startLineNumber: start, endLineNumber: end, endColumn } = selection;
  // Nothing of the last line is selected.
  return { start, end: endColumn === 1 && end > start ? end - 1 : end };
}

/** The function, class or other symbol of several lines that a line is in: the smallest one, if it is not too long. */
export function symbolAround(symbols: readonly { range: monaco.IRange }[], line: number): Lines | undefined {
  const around = symbols
    .map(({ range }) => ({ start: range.startLineNumber, end: range.endLineNumber }))
    .filter(({ start, end }) => end > start && start <= line && end >= line && end - start < SYMBOL_LINES)
    .sort((a, b) => a.end - a.start - (b.end - b.start));
  return around[0];
}

/** One box in one file. */
export class InlineAssist {
  /** What the user is writing. */
  readonly text = signal("");
  /** What was asked last. */
  readonly asked = signal("");
  readonly busy = signal(false);
  readonly session: ReturnType<typeof signal<AssistSession>>;
  /** What the agent said beside its proposal, or instead of one. */
  readonly said = signal("");
  /** Set once there is a proposal. */
  readonly proposal = signal<{ from: string; text: string } | undefined>(undefined);
  /** What the proposal changes in the text as it is now. */
  readonly hunks = signal<readonly Hunk[]>([]);
  /** Changes of the proposal in lines that the user has changed since. */
  readonly leftOut = signal(0);
  readonly lines = signal<Lines>({ start: 1, end: 1 });
  /** Set to bring the keyboard to the box. */
  readonly focus = signal(true);

  private marks: string[] = [];
  private turn = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners: monaco.IDisposable[];

  constructor(
    readonly model: monaco.editor.ITextModel,
    lines: Lines,
    private readonly folder: string,
    agentId: string,
  ) {
    this.session = signal(agentHost().assist(agentId, folder));
    this.mark(lines);
    this.listeners = [
      model.onDidChangeContent(() => {
        this.readMark();
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.compare(), DELAY);
      }),
      model.onWillDispose(() => this.close()),
    ];
    void this.session.value!.start();
  }

  /** Marks other lines, if nothing was asked yet. */
  widen(lines: Lines): void {
    if (!this.asked.peek() && !this.model.isDisposed()) this.mark(lines);
  }

  private mark({ start, end }: Lines): void {
    this.marks = this.model.deltaDecorations(this.marks, [
      {
        range: new monaco.Range(start, 1, end, this.model.getLineMaxColumn(end)),
        options: { isWholeLine: true, linesDecorationsClassName: "inline-assist-mark", stickiness: monaco.editor.TrackedRangeStickiness.AlwaysGrowsWhenTypingAtEdges },
      },
    ]);
    this.lines.value = { start, end };
  }

  private readMark(): void {
    const range = this.model.getDecorationRange(this.marks[0]);
    const { start, end } = this.lines.peek();
    if (range && (range.startLineNumber !== start || range.endLineNumber !== end)) this.lines.value = { start: range.startLineNumber, end: range.endLineNumber };
  }

  private part(): Part {
    const file = textFiles.files.peek().find((one) => one.model === this.model);
    const path = file?.path;
    return { ...(path === undefined ? {} : { path }), uri: this.model.uri.toString(), name: path === undefined ? (file?.name.peek() ?? t("Untitled")) : basename(path), language: this.model.getLanguageId(), text: textOf(this.model), ...this.lines.peek() };
  }

  /** Asks the agent for what is written, or for something else than it proposed. */
  async send(): Promise<void> {
    const request = this.text.peek().trim();
    if (!request || this.busy.peek()) return;
    const turn = ++this.turn;
    const part = this.part();
    this.busy.value = true;
    this.asked.value = request;
    this.text.value = "";
    this.said.value = "";
    const reply = await this.session.peek()!.ask(part, request);
    // Stopped or closed meanwhile.
    if (turn !== this.turn) return;
    this.busy.value = false;
    if (!reply) {
      this.text.value ||= request;
      return;
    }
    if (reply.text !== undefined) this.proposal.value = { from: part.text, text: reply.text };
    this.said.value = reply.said;
    this.compare();
  }

  stop(): void {
    if (!this.busy.peek()) return;
    this.turn++;
    this.busy.value = false;
    this.text.value ||= this.asked.peek();
    this.session.peek()!.cancel();
  }

  /** Begins again with another agent, which the next box has too. */
  useAgent(id: string): void {
    const before = this.session.peek()!;
    if (id === before.agentId) return;
    this.stop();
    this.text.value ||= this.asked.peek();
    this.asked.value = "";
    this.said.value = "";
    this.proposal.value = undefined;
    this.compare();
    before.close();
    this.session.value = agentHost().assist(id, this.folder);
    void this.session.value.start();
    void configuration.update(ASSIST_AGENT_SETTING, id).catch((error) => notifications.error(t("Cannot keep the choice: {0}", errorMessage(error))));
  }

  /** The text with the proposal in it. What the user typed since stays. */
  private merged(): { now: string; text: string; conflicts: number } | undefined {
    const proposal = this.proposal.peek();
    if (!proposal || this.model.isDisposed()) return undefined;
    const now = textOf(this.model);
    const { text, conflicts } = merge3(proposal.from, now, proposal.text);
    return { now, text: text ?? now, conflicts };
  }

  private compare(): void {
    clearTimeout(this.timer);
    const merged = this.merged();
    this.leftOut.value = merged?.conflicts ?? 0;
    this.hunks.value = merged ? hunksOf(merged.now, merged.text) : [];
  }

  /** Puts the proposal into the file, as one step to undo. */
  accept(editor: monaco.editor.ICodeEditor): void {
    const merged = this.merged();
    if (this.busy.peek() || !merged || editor.getModel() !== this.model) return;
    const eol = this.model.getEOL();
    const edit = minimalLineEdit(merged.now.split("\n"), merged.text.split("\n"), eol);
    this.close();
    if (edit) {
      editor.pushUndoStop();
      const line = Math.min(edit.range.startLineNumber, merged.text.split("\n").length);
      editor.executeEdits("twominal.inlineAssist", [{ range: edit.range, text: edit.text, forceMoveMarkers: true }]);
      editor.pushUndoStop();
      const at = { lineNumber: line, column: this.model.getLineFirstNonWhitespaceColumn(line) || 1 };
      editor.setPosition(at);
      editor.revealPositionInCenterIfOutsideViewport(at);
    }
    editor.focus();
  }

  close(): void {
    if (!assists.peek().has(this.model)) return;
    this.turn++;
    clearTimeout(this.timer);
    for (const listener of this.listeners) listener.dispose();
    if (!this.model.isDisposed()) this.model.deltaDecorations(this.marks, []);
    this.session.peek()!.close();
    const rest = new Map(assists.peek());
    rest.delete(this.model);
    assists.value = rest;
  }
}

/** The boxes that are open: one for a file at most. */
export const assists = signal<ReadonlyMap<monaco.editor.ITextModel, InlineAssist>>(new Map());

/** The box in the active editor. */
export function activeAssist(): { assist: InlineAssist; editor: monaco.editor.ICodeEditor } | undefined {
  const editor = editors.activeCodeEditor();
  const model = editor?.getModel();
  const assist = model && assists.value.get(model);
  return assist && editor ? { assist, editor } : undefined;
}

/** The agent of the setting, or else the one used last, or any that can be started. */
function agentToUse(): string | undefined {
  const { catalog, threads } = agentHost();
  const ready = new Set(catalog.ready.peek().map((entry) => entry.id));
  return [settingValue<string>(ASSIST_AGENT_SETTING, ""), shownThread.peek()?.agentId, threads.peek()[0]?.agentId].find((id) => id !== undefined && ready.has(id)) ?? [...ready][0];
}

function folderFor(path: string | undefined): string | undefined {
  const folders = workspaceFolders.peek().map((folder) => folder.path);
  if (path === undefined) return folders[0] ?? product.paths.homeDir;
  return folders.filter((folder) => isEqualOrParent(path, folder)).sort((a, b) => b.length - a.length)[0] ?? dirname(path);
}

/** Opens the box at the selection or the cursor of the active editor, or goes to the one that is there. */
export async function startInlineAssist(): Promise<void> {
  const editor = editors.activeCodeEditor();
  const model = editor?.getModel();
  if (!editor || !model) return void notifications.info(t("Open a file first: inline assist changes the text at the cursor."));
  const there = assists.peek().get(model);
  if (there) return void (there.focus.value = true);
  if (editor.getOption(monaco.editor.EditorOption.readOnly)) return void notifications.info(t("This text cannot be changed."));
  const agent = agentToUse();
  if (agent === undefined) {
    openAgentsPage();
    return void notifications.info(t("Install an agent first: it does the work of inline assist."));
  }
  const folder = folderFor(textFiles.files.peek().find((file) => file.model === model)?.path);
  if (folder === undefined) return void notifications.info(t("Open a folder first: an agent works in a folder."));
  const selection = editor.getSelection() ?? new monaco.Selection(1, 1, 1, 1);
  const lines = linesOfSelection(selection);
  const assist = new InlineAssist(model, lines, folder, agent);
  assists.value = new Map(assists.peek()).set(model, assist);
  // With only a cursor, it is about what the cursor is in, or about an empty line to write in.
  if (!selection.isEmpty() || !model.getLineContent(lines.start).trim()) return;
  const around = symbolAround((await documentSymbols(model).catch(() => undefined)) ?? [], lines.start);
  if (around) assist.widen(around);
}
