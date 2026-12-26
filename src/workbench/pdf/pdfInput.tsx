// A PDF as a tab (SRS WB-17): it opens the file, keeps it as long as the tab
// is there, and comes back with the window where the user was.

import { batch, effect, signal, untracked } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { basename } from "../../base/paths";
import { monaco } from "../../editor-core/monaco";
import { errorMessage } from "../../platform/ipc";
import { otherDocuments } from "../editor/documents";
import { editors, registerEditorType, type CustomInput, type PageSelection } from "../editor/editors";
import { openForeignLink } from "../ui/externalLink";
import { PDF_EDITOR, PdfFile, pdfFiles, type PdfReading } from "./pdfFile";
import type { PdfPages, PdfPlace, PdfQuery, PdfZoom } from "./pdfPages";
import { PdfView } from "./PdfView";

/** The `activeEditor` context key. */
export const ACTIVE_EDITOR = "twominal.editor.pdf";

export interface PdfPane {
  shown: boolean;
  part: "outline" | "pages";
  width: number;
}
/** How somebody looks at a PDF. */
interface Look {
  place: PdfPlace;
  zoom: PdfZoom;
  pane: PdfPane;
}
interface SavedPdf {
  resource: string;
  look?: Look;
}
const FIRST_LOOK: Look = { place: { page: 1 }, zoom: "auto", pane: { shown: false, part: "outline", width: 200 } };
/** Longer texts are not what somebody looks for. */
const FIND_LIMIT = 200;

export class PdfInput implements CustomInput {
  readonly kind = "custom";
  readonly id: string;
  readonly type = ACTIVE_EDITOR;
  readonly file = signal<PdfFile | undefined>(undefined);
  /** Why there is no PDF. */
  readonly problem = signal<string | undefined>(undefined);
  /** It opens with a password. `again`: the last one was wrong. */
  readonly asking = signal<{ again: boolean; answer(password: string | undefined): void } | undefined>(undefined);
  /** While they are on the screen. */
  readonly pages = signal<PdfPages | undefined>(undefined);
  readonly pane;
  readonly find = signal<{ shown: boolean; query: PdfQuery }>({ shown: false, query: { text: "", matchCase: false, wholeWord: false } });
  /** Counts how often the user wanted to find something: the field gets the focus. */
  readonly findAsked = signal(0);
  /** Notes about the PDF that the user has read. */
  readonly read = signal<ReadonlySet<string>>(new Set());
  /** Where the tab is drawn. */
  element: HTMLElement | null = null;
  private look: { place: PdfPlace; zoom: PdfZoom };
  private opening: Promise<void> | undefined;
  private wantsFocus = false;
  private disposed = false;
  private stop: (() => void) | undefined;

  constructor(
    readonly resource: monaco.Uri,
    { place, zoom, pane }: Look = FIRST_LOOK,
    /** Opened before, and held for this tab. */
    file?: PdfFile,
  ) {
    this.id = PdfFile.keyOf(resource);
    this.look = { place, zoom };
    this.pane = signal<PdfPane>(pane);
    if (file) this.take(file);
  }

  get title(): string {
    return basename(this.resource.path);
  }
  get icon() {
    return { path: this.resource.path };
  }
  get document(): PdfFile | undefined {
    return this.file.value;
  }

  private take(file: PdfFile): void {
    this.file.value = file;
    // With changes, it is not only a preview.
    this.stop = effect(() => {
      if (!file.dirty.value) return;
      untracked(() => {
        for (const group of editors.groups.peek()) for (const entry of group.editors.peek()) if (entry.input === this) editors.pin(group, entry);
      });
    });
  }

  /** Opens the file, once. Done when it is there, or it is known why not. */
  open(): Promise<void> {
    if (this.file.peek()) return Promise.resolve();
    this.opening ??= this.load().finally(() => (this.opening = undefined));
    return this.opening;
  }
  private readonly askPassword = (again: boolean) =>
    new Promise<string | undefined>((done) => {
      if (this.disposed) return done(undefined);
      const answer = (password: string | undefined) => {
        this.asking.value = undefined;
        done(password);
      };
      this.asking.value = { again, answer };
    });
  private async load(): Promise<void> {
    this.problem.value = undefined;
    try {
      const file = await pdfFiles.open(this.resource, this.askPassword);
      if (this.disposed) pdfFiles.release(file);
      else this.take(file);
    } catch (error) {
      this.problem.value = errorMessage(error);
    }
  }

  // ---- On the screen ----

  render(): ComponentChildren {
    return <PdfView input={this} />;
  }

  /** Draws the pages in `parent`, until the result is called. When the file is read again, the old pages stay until the new ones are drawn. */
  show(parent: HTMLElement): () => void {
    const file = this.file.peek()!;
    let current: PdfPages | undefined;
    let next: PdfPages | undefined;
    let ended = false;
    const draw = async (reading: PdfReading) => {
      const held = reading.hold();
      const { PdfPages } = await import("./pdfPages");
      if (ended || file.reading.peek() !== reading) return held.release();
      const pages = new PdfPages(parent, file, held, this.title, current ? { place: current.place, zoom: current.zoom.peek() } : this.look, (href) => void openForeignLink(href));
      next?.dispose();
      next = pages;
      if (current) {
        pages.element.classList.add("pdf-coming");
        await pages.drawn;
        // Another one has come, or the tab has gone.
        if (next !== pages) return;
      }
      const hadFocus = !!current?.element.contains(document.activeElement);
      current?.dispose();
      next = undefined;
      current = pages;
      pages.element.classList.remove("pdf-coming");
      this.pages.value = pages;
      if (hadFocus || this.wantsFocus) this.focus();
      const { shown, query } = this.find.peek();
      if (shown && query.text) pages.find(query);
    };
    const stop = effect(() => {
      const reading = file.reading.value;
      untracked(() => void draw(reading).catch((error: unknown) => (this.problem.value = errorMessage(error))));
    });
    return () => {
      ended = true;
      stop();
      if (current) this.look = { place: current.place, zoom: current.zoom.peek() };
      this.pages.value = undefined;
      next?.dispose();
      current?.dispose();
      next = current = undefined;
    };
  }

  focus(): void {
    const pages = this.pages.peek();
    const first = pages ? undefined : this.element?.querySelector<HTMLElement>("[data-autofocus]");
    this.wantsFocus = !pages && !first;
    if (pages) pages.focus();
    else first?.focus();
  }
  /** A question or a problem is on the screen, and the user waits for it. */
  drawn(): void {
    if (this.wantsFocus) this.focus();
  }

  selection(): PageSelection | undefined {
    return this.pages.peek()?.selection;
  }
  showPage(page: number): void {
    const pages = this.pages.peek();
    if (pages) pages.goToPage(page);
    else this.look = { ...this.look, place: { page } };
  }

  undo(redo = false): void {
    const file = this.file.peek();
    const [first] = (redo ? file?.redo() : file?.undo()) ?? [];
    if (first !== undefined) void this.pages.peek()?.showField(first);
  }

  // ---- Finding ----

  showFind(): void {
    const selected = this.selection()?.text.trim();
    const { query } = this.find.peek();
    const text = selected && selected.length <= FIND_LIMIT && !selected.includes("\n") ? selected : query.text;
    batch(() => {
      this.find.value = { shown: true, query };
      this.findAsked.value++;
    });
    this.setQuery({ text });
  }
  hideFind(): void {
    this.find.value = { ...this.find.peek(), shown: false };
    this.pages.peek()?.stopFinding();
    this.focus();
  }
  setQuery(change: Partial<PdfQuery>): void {
    const { shown, query } = this.find.peek();
    const now = { ...query, ...change };
    this.find.value = { shown, query: now };
    if (now.text) this.pages.peek()?.find(now);
    else this.pages.peek()?.stopFinding();
  }
  findNext(step: 1 | -1): void {
    const { query } = this.find.peek();
    if (query.text) this.pages.peek()?.find(query, step);
  }

  // ---- As a tab ----

  /** Its file as a text, in its place. */
  async openAsText(): Promise<void> {
    for (const group of editors.groups.peek()) {
      const entry = group.editors.peek().find(({ input }) => input === this);
      if (entry && this.resource.scheme === "file") editors.replace(group, entry, await editors.inputFor(this.resource.fsPath, { forceText: true }));
    }
  }

  private lookNow(): Look {
    const pages = this.pages.peek();
    return { ...(pages ? { place: pages.place, zoom: pages.zoom.peek() } : this.look), pane: this.pane.peek() };
  }
  copy(): PdfInput {
    const file = this.file.peek();
    return new PdfInput(this.resource, this.lookNow(), file && pdfFiles.hold(file));
  }
  async moved(to: monaco.Uri, saved: boolean): Promise<PdfInput> {
    const file = this.file.peek();
    if (!file || saved || !file.dirty.peek()) return new PdfInput(to, this.lookNow());
    return new PdfInput(to, this.lookNow(), await pdfFiles.moved(file, to, this.askPassword));
  }
  save(): { type: string; data: SavedPdf } {
    return { type: PDF_EDITOR, data: { resource: this.resource.toString(), look: this.lookNow() } };
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop?.();
    this.asking.peek()?.answer(undefined);
    const file = this.file.peek();
    if (file) pdfFiles.release(file);
  }
}

/** The active editor, if it is a PDF. */
export function activePdf(): PdfInput | undefined {
  const input = editors.activeEntry.value?.input;
  return input instanceof PdfInput ? input : undefined;
}

/** Brings a tab back from what `save` gave. */
export function startPdfInputs(): void {
  registerEditorType(PDF_EDITOR, async (saved) => {
    const { resource, look } = saved as SavedPdf;
    const uri = monaco.Uri.parse(resource);
    const unsaved = otherDocuments.hasBackup(PdfFile.keyOf(uri));
    if (!unsaved) await editors.check(uri.fsPath);
    const input = new PdfInput(uri, look);
    // What was not saved is known at once, so that nobody closes it by mistake. A password can only be asked for when the window is there.
    if (unsaved) await Promise.race([input.open(), new Promise<void>((done) => input.asking.subscribe((asking) => asking && done()))]);
    return input;
  });
}
