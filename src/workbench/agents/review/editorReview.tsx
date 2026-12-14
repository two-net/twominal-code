// The changes of agents in the editor (SRS AP-4): each open file shows what is
// not reviewed yet as a diff, with buttons for every change and a bar for the
// file. The same is there as commands for the keyboard.

import { effect, signal, untracked, type ReadonlySignal } from "@preact/signals";
import { render } from "preact";
import { openChanges, type ChangedFile } from "../../../agent-host/changes";
import type { AgentSession } from "../../../agent-host/session";
import { plural, t } from "../../../base/l10n";
import type { Hunk } from "../../../base/lines";
import { monaco } from "../../../editor-core/monaco";
import { basename } from "../../../base/paths";
import { announce } from "../../accessibility/announce";
import { registerReadable } from "../../accessibility/readable";
import { createContextKey } from "../../context";
import { activeEditorTick, trackActiveEditor } from "../../editor/activeEditor";
import { editors, type EditorGroup } from "../../editor/editors";
import { keybindingLabel } from "../../keybindings/defaults";
import { Codicon } from "../../ui/labels";
import { accept, lineOf, neighbour, openChange, openReview, pageFocus, reject, reviewFor } from "./reviewService";
import { InlineDiff } from "./inlineDiff";
import { changesAsText, spokenChange } from "./spokenChange";

/** How soon the diff follows what the user types. */
const DELAY = 100;

const withKey = (title: string, command: string) => {
  const key = keybindingLabel(command);
  return key ? `${title} (${key})` : title;
};

/** Whether a 1-based line is in a change or, where lines were only taken out, beside it. */
const touches = (hunk: Hunk, line: number) => (hunk.modifiedLength ? line > hunk.modifiedStart && line <= hunk.modifiedStart + hunk.modifiedLength : line === hunk.modifiedStart || line === hunk.modifiedStart + 1);

/** The review of one file in one editor. */
export class FileReview {
  private readonly diff: InlineDiff;
  private readonly bar = document.createElement("div");
  private readonly widget: monaco.editor.IOverlayWidget;
  private readonly listeners: monaco.IDisposable[];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly hunkList = signal<readonly Hunk[]>([]);
  /** The change the cursor is in, or the next one; for "2 of 5". */
  private readonly at = signal(0);
  /** The change that was announced last, while the cursor is in it. */
  private told: Hunk | undefined;

  constructor(
    readonly editor: monaco.editor.ICodeEditor,
    readonly model: monaco.editor.ITextModel,
    readonly path: string,
    readonly thread: AgentSession,
    private file: ChangedFile,
  ) {
    this.diff = new InlineDiff(editor, "after");
    this.bar.className = "agent-review-bar";
    this.bar.addEventListener("mousedown", (e) => e.preventDefault());
    const id = `twominal.agentReview.${editor.getId()}`;
    this.widget = { getId: () => id, getDomNode: () => this.bar, getPosition: () => ({ preference: monaco.editor.OverlayWidgetPositionPreference.BOTTOM_RIGHT_CORNER }) };
    editor.addOverlayWidget(this.widget);
    this.listeners = [
      model.onDidChangeContent(() => {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.draw(), DELAY);
      }),
      editor.onDidChangeCursorPosition(() => this.follow()),
    ];
    render(<ReviewBar review={this} hunks={this.hunkList} at={this.at} />, this.bar);
    this.draw();
  }

  get hunks(): readonly Hunk[] {
    return this.hunkList.peek();
  }

  /** The agent or the user's review went on. */
  update(file: ChangedFile): void {
    if (file === this.file) return;
    this.file = file;
    this.draw();
  }

  private draw(): void {
    clearTimeout(this.timer);
    if (this.model.isDisposed() || this.editor.getModel() !== this.model) return;
    const { hunks } = openChanges(this.file, this.model.getValue(monaco.editor.EndOfLinePreference.LF));
    this.hunkList.value = hunks;
    this.diff.show(hunks, (hunk) => this.buttons(hunk));
    // Its height is known once it has something in it.
    requestAnimationFrame(() => this.editor.getModel() === this.model && this.editor.layoutOverlayWidget(this.widget));
    this.follow();
    activeEditorTick.value++;
  }

  private follow(): void {
    const line = this.editor.getPosition()?.lineNumber ?? 1;
    const index = this.hunks.findIndex((hunk) => touches(hunk, line) || lineOf(hunk) > line);
    this.at.value = index < 0 ? Math.max(0, this.hunks.length - 1) : index;
    // The cursor came to a change, whose other text is only drawn.
    const here = this.hunks[index];
    const inside = here && touches(here, line) ? here : undefined;
    if (inside && inside !== this.told && this.editor.hasTextFocus()) announce(spokenChange(inside, index, this.hunks.length, lineOf(inside)), { about: "change" });
    this.told = inside;
  }

  private buttons(hunk: Hunk): HTMLElement {
    const row = document.createElement("div");
    row.className = "agent-review-buttons";
    const button = (text: string, title: string, run: () => void) => {
      const element = document.createElement("button");
      element.textContent = text;
      element.title = title;
      // The same is there as commands, so the Tab key need not stop at every change.
      element.tabIndex = -1;
      element.addEventListener("click", run);
      row.append(element);
    };
    button(t("Accept"), withKey(t("Accept this change"), "twominal.agents.acceptChange"), () => void accept(this.thread, this.path, hunk));
    button(t("Reject"), withKey(t("Reject this change"), "twominal.agents.rejectChange"), () => void reject(this.thread, this.path, hunk));
    return row;
  }

  /** The change at the cursor. */
  current(): Hunk | undefined {
    const line = this.editor.getPosition()?.lineNumber;
    return line === undefined ? undefined : this.hunks.find((hunk) => touches(hunk, line));
  }

  /** Goes to the next change, or the one before; past the last one, to the next file. */
  go(step: 1 | -1): void {
    const line = this.editor.getPosition()?.lineNumber ?? 1;
    const here = this.current();
    const hunk = step > 0 ? this.hunks.find((other) => other !== here && lineOf(other) > line) : this.hunks.findLast((other) => other !== here && lineOf(other) < line);
    if (hunk) return this.reveal(hunk);
    const next = neighbour(this.thread, this.path, step);
    if (next !== undefined && next !== this.path) return void openChange(this.thread, next, step > 0 ? "first" : "last");
    const wrapped = step > 0 ? this.hunks[0] : this.hunks.at(-1);
    if (wrapped) this.reveal(wrapped);
  }

  private reveal(hunk: Hunk): void {
    const line = Math.min(lineOf(hunk), this.model.getLineCount());
    this.editor.setPosition({ lineNumber: line, column: 1 });
    this.editor.revealLineInCenterIfOutsideViewport(line, monaco.editor.ScrollType.Smooth);
    this.editor.focus();
  }

  dispose(): void {
    clearTimeout(this.timer);
    for (const listener of this.listeners) listener.dispose();
    this.diff.dispose();
    this.editor.removeOverlayWidget(this.widget);
    render(null, this.bar);
  }
}

function ReviewBar({ review, hunks, at }: { review: FileReview; hunks: ReadonlySignal<readonly Hunk[]>; at: ReadonlySignal<number> }) {
  const count = hunks.value.length;
  const others = review.thread.transcript.changes.files.value.length - 1;
  const icon = (name: string, title: string, command: string, run: () => void) => (
    <button class="action-button" title={withKey(title, command)} aria-label={title} onClick={run}>
      <Codicon name={name} />
    </button>
  );
  if (!count) return null;
  return (
    <div class="agent-review-bar-content" role="toolbar" aria-label={t("Changes by {0}", review.thread.agentName)}>
      <span class="agent-review-count">
        {t("{0} of {1}", at.value + 1, count)}
      </span>
      {icon("arrow-up", t("Previous Change"), "twominal.agents.previousChange", () => review.go(-1))}
      {icon("arrow-down", t("Next Change"), "twominal.agents.nextChange", () => review.go(1))}
      <button class="button" title={withKey(t("Accept all changes in this file"), "twominal.agents.acceptFile")} onClick={() => void accept(review.thread, review.path)}>
        {t("Accept File")}
      </button>
      <button class="button secondary" title={withKey(t("Reject all changes in this file"), "twominal.agents.rejectFile")} onClick={() => void reject(review.thread, review.path)}>
        {t("Reject File")}
      </button>
      {others > 0 && (
        <button class="button secondary" title={plural(others, "Review all changes: 1 more file", "Review all changes: {0} more files")} onClick={() => openReview(review.thread, review.path)}>
          {t("Review All")}
        </button>
      )}
    </div>
  );
}

// ---- All editors ----

const reviews = new Map<EditorGroup, FileReview>();

/** The review in the active editor. */
export function activeReview(): FileReview | undefined {
  const editor = editors.activeCodeEditor();
  return editor && [...reviews.values()].find((review) => review.editor === editor);
}

/** Keeps every group's editor showing the review of its file. */
export function startEditorReview(): void {
  trackActiveEditor();
  registerReadable(() => {
    const review = activeReview();
    return review?.hunks.length ? { name: t("Changes in {0}", basename(review.path)), text: changesAsText(review.hunks, lineOf) } : undefined;
  });
  const sync = () => {
    const groups = editors.groups.peek();
    for (const [group, review] of reviews) {
      if (groups.includes(group)) continue;
      review.dispose();
      reviews.delete(group);
    }
    for (const group of groups) {
      const entry = group.active.peek();
      const path = entry?.input.kind === "text" ? entry.input.file.path : undefined;
      const editor = path === undefined ? undefined : group.view?.codeEditor();
      const model = editor?.getModel();
      const wanted = path === undefined || !model ? undefined : untracked(() => reviewFor(path));
      const review = reviews.get(group);
      if (review && wanted && review.editor === editor && review.model === model && review.thread === wanted.thread && review.path === path) {
        review.update(wanted.file);
        continue;
      }
      review?.dispose();
      reviews.delete(group);
      if (editor && model && path !== undefined && wanted && !wanted.file.opaque) reviews.set(group, new FileReview(editor, model, path, wanted.thread, wanted.file));
    }
    activeEditorTick.value++;
  };
  effect(() => {
    for (const group of editors.groups.value) {
      void group.viewVersion.value;
      const input = group.active.value?.input;
      if (input?.kind === "text" && input.file.path) void reviewFor(input.file.path);
    }
    // The group's view sets its editor's model in its own effect: look after it.
    queueMicrotask(sync);
  });

  const hasChanges = createContextKey("twominal.agents.changesInEditor", false);
  const pageFocused = createContextKey("twominal.agents.reviewPageFocus", false);
  const inChange = createContextKey("twominal.agents.cursorInChange", false);
  effect(() => {
    void activeEditorTick.value;
    const page = pageFocus.value;
    const review = activeReview();
    pageFocused.set(!!page);
    hasChanges.set(!!page || !!review?.hunks.length);
    inChange.set(page ? !!page.hunk : review?.current() !== undefined);
  });
}
