// Comments in the editor (SRS EXT-6): a mark at each line that has some, a
// "+" where new ones can begin, and the open threads between the lines.

import { effect, signal } from "@preact/signals";
import { render } from "preact";
import { t } from "../../base/l10n";
import { monaco } from "../../editor-core/monaco";
import { settingValue } from "../config/settingValue";
import { configuration } from "../config/configuration";
import { activeEditorTick, trackActiveEditor } from "../editor/activeEditor";
import { editors } from "../editor/editors";
import { EditorZone } from "../editor/editorZone";
import { notifications } from "../notifications/notifications";
import { quickInput } from "../quickinput/quickinput";
import { plainText } from "../ui/hover";
import { compareThreads, controllers, lineOf, threads, threadsVersion, type Commentable, type CommentController, type CommentThread } from "./comments";
import { ThreadBox, titleOf } from "./parts";

const MARK = "comment-mark";
const ADD = "comment-add";
/** After the user has typed, in ms, before the extension is asked again where comments can be. */
const PAUSE = 500;

/** Whether the editor shows where comments can be made. */
export const commenting = signal(true);

const shows = (): boolean => settingValue<boolean>("comments.visible", true);

/** Lines without those that have a mark, as ranges. */
export function without(range: monaco.IRange, lines: ReadonlySet<number>): monaco.Range[] {
  const found: monaco.Range[] = [];
  let start = range.startLineNumber;
  const add = (end: number) => end >= start && found.push(new monaco.Range(start, 1, end, 1));
  for (const line of [...lines].filter((one) => one >= range.startLineNumber && one <= range.endLineNumber).sort((a, b) => a - b)) {
    add(line - 1);
    start = line + 1;
  }
  add(range.endLineNumber);
  return found;
}

/** Whether a comment can be made on these lines. */
export const allows = ({ ranges }: Commentable, lines: monaco.IRange): boolean => ranges.some((range) => range.startLineNumber <= lines.startLineNumber && range.endLineNumber >= lines.endLineNumber);

const sameRange = (a: monaco.IRange | undefined, b: monaco.IRange | undefined) => a === b || (!!a && !!b && monaco.Range.equalsRange(a, b));

/** A thread in one editor. */
interface Shown {
  /** Follows the text while the user types. */
  mark: monaco.editor.IEditorDecorationsCollection;
  /** Where the extension said it is. */
  given: monaco.IRange | undefined;
  look: string;
  zone?: EditorZone;
}

const all = new Map<monaco.editor.ICodeEditor, EditorComments>();
/** Counts what changes in where comments can be made. */
const commentableVersion = signal(0);

class EditorComments {
  private readonly shown = new Map<CommentThread, Shown>();
  private readonly places: monaco.editor.IEditorDecorationsCollection;
  private readonly commentable = new Map<CommentController, Commentable>();
  /** The thread that the user began here. Its box gets the focus, but not where the same file is beside. */
  private readonly begun = signal<CommentThread | undefined>(undefined);
  private readonly listeners: monaco.IDisposable[];
  /** Counts the questions, as only the last one's answers are used. */
  private asked = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly editor: monaco.editor.ICodeEditor) {
    this.places = editor.createDecorationsCollection();
    this.listeners = [
      editor.onDidChangeModel(() => {
        this.clear();
        void this.ask();
        this.sync();
      }),
      editor.onDidChangeModelContent(() => {
        for (const { zone } of this.shown.values()) zone?.move();
        clearTimeout(this.timer);
        if (this.commentable.size) this.timer = setTimeout(() => void this.ask(), PAUSE);
      }),
      editor.onMouseDown((e) => this.onMouseDown(e)),
      editor.onDidDispose(() => this.dispose()),
    ];
    void this.ask();
    this.sync();
  }

  /** The line that a thread stands under, with what was typed since. */
  private lineOf(thread: CommentThread): number {
    return this.shown.get(thread)?.mark.getRange(0)?.endLineNumber ?? lineOf(thread.info.peek());
  }

  /** Asks the extensions where comments can be made in this file. */
  async ask(): Promise<void> {
    const turn = ++this.asked;
    const uri = this.editor.getModel()?.uri;
    const asked = uri && shows() && commenting.peek() ? controllers.peek().filter(({ ranges }) => ranges) : [];
    const found = await Promise.all(asked.map(async (controller) => [controller, await controller.commentable(uri!)] as const));
    if (turn !== this.asked || this.editor.getModel()?.uri !== uri) return;
    const before = this.commentable.size;
    this.commentable.clear();
    for (const [controller, places] of found) if (places && (places.ranges.length || places.file)) this.commentable.set(controller, places);
    if (!before && !this.commentable.size) return;
    this.drawPlaces();
    commentableVersion.value++;
  }

  /** The controllers that take comments on lines, or on the file. */
  takers(lines: monaco.IRange | undefined): CommentController[] {
    return [...this.commentable].filter(([, places]) => (lines ? allows(places, lines) : places.file)).map(([controller]) => controller);
  }
  get isCommentable(): boolean {
    return this.commentable.size > 0;
  }

  private drawPlaces(): void {
    const marked = new Set([...this.shown.keys()].map((thread) => Math.max(1, this.lineOf(thread))));
    this.places.set(
      [...this.commentable.values()]
        .flatMap(({ ranges }) => ranges)
        .flatMap((range) => without(range, marked))
        .map((range) => ({ range, options: { glyphMarginClassName: `codicon codicon-add glyph-button ${ADD}`, glyphMargin: { position: monaco.editor.GlyphMarginLane.Center }, glyphMarginHoverMessage: { value: t("Add a comment") } } })),
    );
  }

  /** Draws the threads of the file as they are now. */
  sync(): void {
    const address = this.editor.getModel()?.uri.toString();
    const wanted = address && shows() ? threads.peek().filter((thread) => thread.info.peek().uri.toString() === address) : [];
    for (const [thread, shown] of this.shown) {
      if (wanted.includes(thread)) continue;
      this.close(shown);
      shown.mark.clear();
      this.shown.delete(thread);
    }
    for (const thread of wanted) {
      let shown = this.shown.get(thread);
      if (!shown) this.shown.set(thread, (shown = { mark: this.editor.createDecorationsCollection(), given: undefined, look: "" }));
      this.drawMark(thread, shown);
      if (!thread.open.peek()) this.close(shown);
      else if (!shown.zone) this.open(thread, shown);
      else shown.zone.move();
    }
    this.drawPlaces();
  }

  private drawMark(thread: CommentThread, shown: Shown): void {
    const { range, resolved } = thread.info.peek();
    const open = thread.open.peek();
    const look = `${resolved} ${open} ${titleOf(thread)}`;
    if (shown.mark.length && sameRange(range, shown.given) && shown.look === look) return;
    // What the extension says counts only when it is new: the text may have moved since.
    const at = (sameRange(range, shown.given) && shown.mark.getRange(0)) || range || new monaco.Range(1, 1, 1, 1);
    Object.assign(shown, { given: range, look });
    const line = at.endLineNumber;
    const options: monaco.editor.IModelDecorationOptions = { stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges };
    shown.mark.set([
      { range: at, options: { ...options, className: open && range ? "comment-range" : undefined } },
      {
        range: new monaco.Range(line, 1, line, 1),
        options: {
          ...options,
          glyphMarginClassName: `codicon codicon-${resolved ? "comment" : "comment-unresolved"} glyph-button ${MARK}`,
          glyphMargin: { position: monaco.editor.GlyphMarginLane.Center },
          glyphMarginHoverMessage: { value: titleOf(thread), supportThemeIcons: false },
          overviewRuler: { color: { id: resolved ? "editorOverviewRuler.commentForeground" : "editorOverviewRuler.commentUnresolvedForeground" }, position: monaco.editor.OverviewRulerLane.Center },
        },
      },
    ]);
  }

  private open(thread: CommentThread, shown: Shown): void {
    const zone = new EditorZone(this.editor, { class: "comment-zone", after: () => (thread.info.peek().range ? this.lineOf(thread) : 0), ordinal: thread.id, height: 120 });
    shown.zone = zone;
    render(
      <ThreadBox
        thread={thread}
        begun={this.begun}
        onWrite={() => zone.revealEnd()}
        onLeave={() => this.editor.focus()}
        onClose={() => {
          thread.setOpen(false);
          this.editor.focus();
        }}
      />,
      zone.node,
    );
    if (this.begun.peek() === thread) requestAnimationFrame(() => shown.zone === zone && zone.reveal());
  }

  private close(shown: Shown): void {
    if (!shown.zone) return;
    render(null, shown.zone.node);
    shown.zone.dispose();
    shown.zone = undefined;
  }

  private onMouseDown(e: monaco.editor.IEditorMouseEvent): void {
    const classes = e.target.element?.classList;
    const line = e.target.position?.lineNumber;
    if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !classes || !line || !e.event.leftButton) return;
    if (classes.contains(MARK)) {
      e.event.preventDefault();
      const here = [...this.shown.keys()].filter((thread) => Math.max(1, this.lineOf(thread)) === line);
      const open = here.some((thread) => !thread.open.peek());
      for (const thread of here) thread.setOpen(open);
    } else if (classes.contains(ADD)) {
      e.event.preventDefault();
      const selection = this.editor.getSelection();
      const selected = selection && !selection.isEmpty() && selection.startLineNumber <= line && selection.endLineNumber >= line;
      const model = this.editor.getModel()!;
      const lines = selected ? selection : new monaco.Range(line, 1, line, model.getLineMaxColumn(line));
      void this.begin(this.takers(lines).length ? lines : new monaco.Range(line, 1, line, model.getLineMaxColumn(line)));
    }
  }

  /** Begins a thread on lines, or on the file. */
  async begin(lines: monaco.IRange | undefined): Promise<void> {
    const uri = this.editor.getModel()?.uri;
    const takers = this.takers(lines);
    if (!uri) return;
    if (!takers.length) return void notifications.status(lines ? t("This line takes no comments.") : t("This file takes no comments."), 5000);
    const controller = takers.length === 1 ? takers[0] : (await quickInput.pick(takers.map((one) => ({ label: one.label, controller: one })), { placeholder: t("Who is the comment for?") }))?.controller;
    const thread = await controller?.begin(uri, lines);
    if (!thread) return;
    this.begun.value = thread;
    thread.setOpen(true);
    this.shown.get(thread)?.zone?.reveal();
  }

  /** The thread on the cursor's line, else the next one. */
  nearest(): CommentThread | undefined {
    const here = [...this.shown.keys()].sort(compareThreads);
    const line = this.editor.getPosition()?.lineNumber ?? 1;
    return here.find((thread) => Math.max(1, this.lineOf(thread)) >= line) ?? here.at(-1);
  }

  /** Into a thread, to read it or to answer. */
  enter(thread: CommentThread, answer: boolean): void {
    if (answer && thread.info.peek().canReply !== false) this.begun.value = thread;
    thread.setOpen(true);
    this.sync();
    const zone = this.shown.get(thread)?.zone;
    zone?.reveal();
    if (answer) return;
    // It can only take the focus once the editor has placed it.
    requestAnimationFrame(() => zone?.node.querySelector<HTMLElement>(".comment-list")?.focus({ preventScroll: true }));
  }

  /** The next thread from the cursor on, or the one before. */
  go(step: 1 | -1): void {
    const here = [...this.shown.keys()].sort(compareThreads);
    if (!here.length) return;
    const line = this.editor.getPosition()?.lineNumber ?? 1;
    const next = step === 1 ? (here.find((thread) => this.lineOf(thread) > line) ?? here[0]!) : (here.findLast((thread) => this.lineOf(thread) < line) ?? here.at(-1)!);
    const at = Math.max(1, this.lineOf(next));
    this.editor.setPosition({ lineNumber: at, column: 1 });
    next.setOpen(true);
    this.shown.get(next)?.zone?.reveal();
    this.editor.revealLineInCenterIfOutsideViewport(at);
  }

  private clear(): void {
    for (const shown of this.shown.values()) {
      this.close(shown);
      shown.mark.clear();
    }
    this.shown.clear();
    this.commentable.clear();
    this.places.clear();
  }

  dispose(): void {
    this.asked++;
    clearTimeout(this.timer);
    for (const listener of this.listeners) listener.dispose();
    for (const { zone } of this.shown.values()) if (zone) render(null, zone.node);
    this.shown.clear();
    all.delete(this.editor);
  }
}

const active = (): EditorComments | undefined => {
  const editor = editors.activeCodeEditor();
  return editor && all.get(editor);
};

/** On what is selected, or on the cursor's line. */
export async function commentHere(): Promise<void> {
  const editor = editors.activeCodeEditor();
  const selection = editor?.getSelection();
  const model = editor?.getModel();
  if (!selection || !model) return;
  const { startLineNumber: line } = selection;
  await active()?.begin(selection.isEmpty() ? new monaco.Range(line, 1, line, model.getLineMaxColumn(line)) : selection);
}
export const commentOnFile = async (): Promise<void> => active()?.begin(undefined);
export const goToThread = (step: 1 | -1): void => active()?.go(step);

export function enterThread(answer: boolean, thread = active()?.nearest()): void {
  if (thread) active()?.enter(thread, answer);
}

export async function reactHere(): Promise<void> {
  const thread = active()?.nearest();
  if (!thread) return;
  const items = thread.info.peek().comments.flatMap((comment) =>
    comment.reactions.map((reaction, i) => ({ label: reaction.label, description: reaction.mine ? t("Yours") : undefined, separator: i ? undefined : `${comment.author.name}: ${plainText(comment.body).trim().split("\n")[0]!.slice(0, 80)}`, comment, reaction })),
  );
  if (!thread.controller.reactions || !items.length) return void notifications.info(t("These comments take no reactions."));
  const picked = await quickInput.pick(items, { placeholder: t("Choose a reaction, or one of yours to take it back"), keepOrder: true });
  if (picked) await thread.react(picked.comment, picked.reaction);
}

/** For the context keys: what can be done in the active editor. */
export function activeFacts(): { commentable: boolean; file: boolean; commented: boolean } {
  void activeEditorTick.value;
  void commentableVersion.value;
  const address = editors.activeCodeEditor()?.getModel()?.uri.toString();
  const here = active();
  return { commentable: !!here?.isCommentable, file: !!here?.takers(undefined).length, commented: !!address && threads.value.some((thread) => thread.info.peek().uri.toString() === address) };
}

export function startCommentEditors(): void {
  trackActiveEditor();
  const follow = (editor: monaco.editor.ICodeEditor) => {
    if (!all.has(editor)) all.set(editor, new EditorComments(editor));
  };
  // Without comments, no editor has to know of them.
  let started = false;
  effect(() => {
    if (started || (!controllers.value.length && !threads.value.length)) return;
    started = true;
    queueMicrotask(() => {
      for (const editor of monaco.editor.getEditors()) follow(editor);
      monaco.editor.onDidCreateEditor(follow);
    });
  });
  effect(() => {
    void [threads.value, threadsVersion.value, configuration.version.value];
    queueMicrotask(() => all.forEach((one) => one.sync()));
  });
  effect(() => {
    void [controllers.value, commenting.value, configuration.version.value];
    queueMicrotask(() => all.forEach((one) => void one.ask()));
  });
}
