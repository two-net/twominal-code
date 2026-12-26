// The pages of a PDF on the screen, drawn by the viewer that PDF.js has: one
// below the other, with the text to select and the fields to fill in. It is
// loaded together with pdfEngine.ts.

import { signal } from "@preact/signals";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { DisposableStore } from "../../base/event";
import { t } from "../../base/l10n";
// It puts PDF.js where the module below takes it from, so it comes first.
import { pdfjs } from "./pdfEngine";
import * as parts from "pdfjs-dist/legacy/web/pdf_viewer.mjs";
import type { PageSelection } from "../editor/editors";
import type { PdfFile, PdfReading } from "./pdfFile";
import { nameOfField, setField, valueInFile, type FieldData } from "./pdfFields";
import type { FieldValue } from "./formHistory";
import { pdfTexts, translatePdf } from "./pdfL10n";

/** Where somebody is in a PDF. */
export interface PdfPlace {
  /** From 1 on. */
  page: number;
  /** On that page, in the PDF's own measure. */
  left?: number;
  top?: number;
}
/** How large the pages are: a factor, or as they fit. */
export type PdfZoom = number | "auto" | "page-width" | "page-fit";

export interface PdfQuery {
  text: string;
  matchCase: boolean;
  wholeWord: boolean;
}
export interface PdfMatches {
  /** Which one is shown, from 1 on; 0 if none is. */
  current: number;
  total: number;
  /** Not all pages are searched yet. */
  searching: boolean;
}

/** If a page takes longer than this to draw, it is shown as far as it is. */
const DRAW_LIMIT = 2000;
/** Zooming with the fingers or the wheel draws the pages again when it stops for so long. */
const ZOOM_PAUSE = 300;

/** The pictures of notes. Their names go through an address that loads nothing. */
const NOTE = "data:,";
const pictures = import.meta.glob<string>("/node_modules/pdfjs-dist/web/images/annotation-*.svg", { query: "?url", import: "default", eager: true });

/** All that are on the screen: see pdfFields.ts. */
const shown = new Set<PdfPages>();
const setAllFields = () => shown.forEach((pages) => pages.setFields());

interface PageView {
  div: HTMLElement;
  pdfPage?: pdfjs.PDFPageProxy;
}
type Location = { pageNumber: number; left: number; top: number };

export class PdfPages {
  readonly page = signal(1);
  readonly zoom = signal<PdfZoom>("auto");
  /** 1 is the size on paper. */
  readonly scale = signal(1);
  readonly matches = signal<PdfMatches | undefined>(undefined);
  /** The first page is there. */
  readonly drawn: Promise<void>;
  /** What was selected last. It stays while the user is elsewhere, such as in a message to an agent. */
  selection: PageSelection | undefined;
  /** A form of its own: radio buttons with the same name belong together in one, and not beyond it. */
  readonly element = document.createElement("form");
  private readonly container = document.createElement("div");
  private readonly bus = new parts.EventBus();
  private readonly links;
  private readonly viewer;
  private readonly ended = new AbortController();
  private readonly store = new DisposableStore();
  /** What the fields of the pages that were drawn have in the file. */
  private readonly inFile = new Map<string, FieldValue>();
  private location: Location | undefined;
  /** The user has gone somewhere since it was opened. */
  private moved = false;

  constructor(
    parent: HTMLElement,
    private readonly file: PdfFile,
    /** Held by who made this, and released with it. */
    readonly reading: PdfReading,
    label: string,
    start: { place: PdfPlace; zoom: PdfZoom },
    openLink: (href: string) => void,
  ) {
    const { signal } = this.ended;
    this.element.className = "pdf-pages";
    this.container.className = "pdf-scroll";
    // PDF.js wants this, whatever the style sheet says.
    this.container.style.position = "absolute";
    this.container.tabIndex = 0;
    this.container.setAttribute("role", "document");
    this.container.setAttribute("aria-label", label);
    const pages = document.createElement("div");
    pages.className = "pdfViewer";
    this.container.append(pages);
    this.element.append(this.container);
    parent.append(this.element);

    const { bus: eventBus, container } = this;
    this.links = new parts.PDFLinkService({ eventBus, ignoreDestinationZoom: true });
    this.links.addLinkAttributes = (link: HTMLAnchorElement, url: string) => {
      link.href = url;
      link.title = url;
      link.onclick = () => (openLink(url), false);
    };
    const findController = new parts.PDFFindController({ eventBus, linkService: this.links });
    this.viewer = new parts.PDFViewer({
      container,
      eventBus,
      linkService: this.links,
      findController,
      l10n: pdfTexts as never,
      annotationMode: reading.canFill ? pdfjs.AnnotationMode.ENABLE_FORMS : pdfjs.AnnotationMode.ENABLE,
      annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
      imageResourcesPath: NOTE,
      enableSelectionRendering: false,
      supportsPinchToZoom: false,
      // Its types leave it out.
      ...{ abortSignal: signal },
    });
    this.links.setViewer(this.viewer);
    translatePdf(this.element, signal);

    this.drawn = new Promise((done) => {
      eventBus.on("pagerendered", () => done(), { signal });
      setTimeout(done, DRAW_LIMIT);
    });
    this.follow(start);
    this.followFields();
    this.followSelection();
    this.followFind();
    this.followZoom();
    // Only `onclick` above may open something. The page of the app itself never goes elsewhere.
    for (const type of ["click", "auxclick"]) container.addEventListener(type, (e) => (e.target as Element).closest("a") && e.preventDefault());

    shown.add(this);
    const { document: pdf } = reading;
    this.viewer.setDocument(pdf);
    this.links.setDocument(pdf);
  }

  dispose(): void {
    if (this.ended.signal.aborted) return;
    shown.delete(this);
    this.store.dispose();
    this.viewer.setDocument(null as never);
    this.links.setDocument(null);
    this.ended.abort();
    this.element.remove();
    this.reading.release();
  }

  // ---- Where the user is ----

  private follow({ place, zoom }: { place: PdfPlace; zoom: PdfZoom }): void {
    const { signal } = this.ended;
    const { bus, viewer, container } = this;
    const goThere = () => {
      viewer.currentScaleValue = String(zoom);
      this.goTo(place);
    };
    bus.on("pagesinit", goThere, { signal });
    // Until all pages are known, those that are not count as large as the first one.
    bus.on("pagesloaded", () => this.moved || goThere(), { signal });
    for (const type of ["wheel", "pointerdown", "keydown"]) container.addEventListener(type, () => (this.moved = true), { signal, passive: true });
    bus.on("pagechanging", ({ pageNumber }: { pageNumber: number }) => (this.page.value = pageNumber), { signal });
    bus.on("scalechanging", ({ scale, presetValue }: { scale: number; presetValue?: PdfZoom }) => {
      this.scale.value = scale;
      this.zoom.value = presetValue ?? scale;
    }, { signal });
    bus.on("updateviewarea", ({ location }: { location: Location }) => (this.location = location), { signal });
    // Pages that fit go on fitting.
    const observer = new ResizeObserver(() => {
      if (!container.clientWidth || !viewer.pdfDocument) return;
      if (typeof this.zoom.peek() === "string") viewer.currentScaleValue = String(this.zoom.peek());
      viewer.update();
    });
    observer.observe(container);
    this.store.add({ dispose: () => observer.disconnect() });
  }

  get count(): number {
    return this.reading.document.numPages;
  }
  get place(): PdfPlace {
    const { location } = this;
    return location ? { page: location.pageNumber, left: location.left, top: location.top } : { page: this.page.peek() };
  }
  goTo({ page, left, top }: PdfPlace): void {
    const pageNumber = Math.max(1, Math.min(page, this.count));
    // A page that is not there any more has no such place.
    const destArray = top === undefined || pageNumber !== page ? undefined : [null, { name: "XYZ" }, left ?? 0, top, null];
    this.viewer.scrollPageIntoView({ pageNumber, destArray, allowNegativeOffset: true });
  }
  goToPage(page: number): void {
    this.moved = true;
    this.goTo({ page });
  }
  /** Goes to where an item of the outline leads. */
  async goToDestination(destination: string | unknown[]): Promise<void> {
    this.moved = true;
    await this.links.goToDestination(destination);
  }
  setZoom(zoom: PdfZoom): void {
    this.moved = true;
    this.viewer.currentScaleValue = String(zoom);
  }
  zoomBy(steps: 1 | -1): void {
    this.moved = true;
    this.viewer.updateScale({ steps });
  }
  focus(): void {
    this.container.focus({ preventScroll: true });
  }

  /** Two fingers, or the wheel with a key held, which is what the web view makes of the fingers on Windows and Linux. */
  private followZoom(): void {
    const { signal } = this.ended;
    const by = (scaleFactor: number, e: { clientX: number; clientY: number }) => this.viewer.updateScale({ scaleFactor, origin: [e.clientX, e.clientY], drawingDelay: ZOOM_PAUSE });
    this.container.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        by(Math.exp(-e.deltaY / 100), e);
      },
      { signal, passive: false },
    );
    let from = 1;
    const gesture = (e: Event) => {
      e.preventDefault();
      const { scale, clientX, clientY } = e as Event & { scale: number; clientX: number; clientY: number };
      if (e.type === "gesturestart") from = this.viewer.currentScale;
      else by((from * scale) / this.viewer.currentScale, { clientX, clientY });
    };
    for (const type of ["gesturestart", "gesturechange"]) this.container.addEventListener(type, gesture, { signal, passive: false });
  }

  // ---- Selecting ----

  private followSelection(): void {
    const { signal } = this.ended;
    const pageOf = (node: Node | null) => Number((node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>(".page")?.dataset.pageNumber ?? 0);
    document.addEventListener(
      "selectionchange",
      () => {
        const selection = document.getSelection();
        if (!selection?.anchorNode || !this.container.contains(selection.anchorNode)) return;
        const text = pdfjs.normalizeUnicode(selection.toString()).replaceAll("\0", "");
        const [start, end] = [pageOf(selection.anchorNode), pageOf(selection.focusNode)].sort((a, b) => a - b) as [number, number];
        this.selection = text.trim() ? { text, pages: { start: start || end || 1, end: end || start || 1 } } : undefined;
      },
      { signal },
    );
    // Only pages near by have their text on the page, so for all of it PDF.js reads the file. It cannot put that into the clipboard so late; the app can.
    document.addEventListener(
      "copy",
      (e) => {
        const selection = document.getSelection();
        if (!this.isAllSelected(selection)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        void this.copyAll();
      },
      { signal, capture: true },
    );
  }
  private isAllSelected(selection: Selection | null): boolean {
    return !!selection?.rangeCount && selection.containsNode(this.container.querySelector(".pdfViewer")!, false);
  }
  private async copyAll(): Promise<void> {
    const text = await this.viewer.getAllText();
    if (text) await writeText(text);
  }
  selectAll(): void {
    document.getSelection()?.selectAllChildren(this.container);
  }
  copy(): void {
    if (this.isAllSelected(document.getSelection())) void this.copyAll();
    else if (this.selection) void writeText(this.selection.text);
  }

  // ---- Finding ----

  private followFind(): void {
    const { signal } = this.ended;
    type Counts = { matchesCount: { current: number; total: number } };
    const set = ({ current, total }: Counts["matchesCount"], searching: boolean) => this.matches.peek() && (this.matches.value = { current, total, searching });
    this.bus.on("updatefindmatchescount", ({ matchesCount }: Counts) => set(matchesCount, !!this.matches.peek()?.searching), { signal });
    this.bus.on("updatefindcontrolstate", ({ matchesCount, state }: Counts & { state: number }) => set(matchesCount, state === parts.FindState.PENDING), { signal });
  }
  /** Looks for a text and goes to the next one from here on. `step`: to the one after or before the last one. */
  find({ text, matchCase, wholeWord }: PdfQuery, step?: 1 | -1): void {
    this.moved = true;
    this.matches.value = text ? { current: 0, total: 0, ...(step && this.matches.peek()), searching: true } : undefined;
    this.bus.dispatch("find", { source: this, type: step ? "again" : "", query: text, caseSensitive: matchCase, entireWord: wholeWord, highlightAll: true, findPrevious: step === -1, matchDiacritics: false });
  }
  stopFinding(): void {
    this.matches.value = undefined;
    this.bus.dispatch("findbarclose", { source: this });
  }

  // ---- Fields ----

  private followFields(): void {
    const { signal } = this.ended;
    const { bus, element, file } = this;
    // Only by its fields. "Enter" in one would send it.
    element.addEventListener("submit", (e) => e.preventDefault());
    bus.on("annotationlayerrendered", ({ source }: { source: PageView }) => void this.pageDrawn(source), { signal });
    if (!this.reading.canFill) return;
    for (const type of ["input", "change", "click"]) {
      // Before the field gets it, and after it.
      element.addEventListener(type, () => file.settle(), true);
      element.addEventListener(type, ({ target }) => {
        // PDF.js reads a tick with "change", which comes last. Until then the storage has the old one.
        if (type !== "change" && target instanceof HTMLInputElement && ["checkbox", "radio"].includes(target.type)) return;
        const field = target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !["checkbox", "radio"].includes(target.type)) ? target : undefined;
        file.filledIn(type === "input" ? field?.dataset.elementId : undefined);
        setAllFields();
      });
    }
    element.addEventListener("focusout", () => {
      file.leftField();
      // A field that was drawn again shows what the file has when it is left.
      queueMicrotask(setAllFields);
    });
    this.store.add(file.onDidChange(setAllFields));
  }

  private async pageDrawn({ div, pdfPage }: PageView): Promise<void> {
    for (const picture of div.querySelectorAll<HTMLImageElement>(`img[src^="${NOTE}"]`)) {
      const address = pictures[`/node_modules/pdfjs-dist/web/images/${picture.getAttribute("src")!.slice(NOTE.length)}`];
      if (address) picture.src = address;
    }
    // Links on the page itself have no text. Those to the web have their address as the title.
    for (const link of div.querySelectorAll<HTMLAnchorElement>(".linkAnnotation a:not([title], [aria-label])")) link.setAttribute("aria-label", t("Link in the PDF"));
    if (!this.reading.canFill || !pdfPage) return;
    // What was filled in is known already.
    this.setFields();
    for (const data of (await pdfPage.getAnnotations({ intent: "display" }).catch(() => [])) as FieldData[]) {
      const name = nameOfField(data);
      if (name) div.querySelector(`[data-element-id="${CSS.escape(data.id)}"]:not([aria-label])`)?.setAttribute("aria-label", name);
      const value = valueInFile(data);
      if (value !== undefined) this.inFile.set(data.id, value);
    }
    this.setFields();
  }

  /** Shows in every field what was filled in, or what the file has. */
  setFields(): void {
    if (!this.reading.canFill || this.ended.signal.aborted) return;
    const { annotationStorage } = this.reading.document;
    for (const field of this.element.querySelectorAll<HTMLElement>("[data-element-id]")) {
      const id = field.dataset.elementId!;
      const value = (annotationStorage.getRawValue(id) as { value?: FieldValue } | undefined)?.value ?? this.inFile.get(id);
      if (value !== undefined) setField(field, value);
    }
  }

  /** A small picture of a page was drawn. If the page itself is not on the screen, what it took can go. */
  smallDrawn(pageNumber: number, pdfPage: pdfjs.PDFPageProxy): void {
    this.bus.dispatch("thumbnailrendered", { source: this, pageNumber, pdfPage });
  }

  /** Shows the user a field that has changed out of sight. */
  async showField(id: string): Promise<void> {
    const here = () => this.element.querySelector<HTMLElement>(`[data-element-id="${CSS.escape(id)}"]`);
    if (!here()) {
      const fields = (await this.reading.document.getFieldObjects()) as unknown as Map<string, { id: string; page: number }[]> | null;
      const page = [...(fields?.values() ?? [])].flat().find((one) => one.id === id)?.page ?? -1;
      if (page < 0) return;
      this.goToPage(page + 1);
    }
    here()?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}
