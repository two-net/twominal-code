// Next to the pages of a PDF: its outline, or all pages in small.

import { signal } from "@preact/signals";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { t } from "../../base/l10n";
import { errorMessage } from "../../platform/ipc";
import { mainLog } from "../output/output";
import { openForeignLink } from "../ui/externalLink";
import { drawnRows, placeOf, rowId } from "../ui/rowKeys";
import { moveBetweenTabs, tabContentProps, tabProps } from "../ui/tabStrip";
import { Tree } from "../ui/Tree";
import { TreeModel } from "../ui/treeModel";
import type { PdfDocument } from "./pdfEngine";
import type { PdfInput, PdfPane as Pane } from "./pdfInput";
import type { PdfPages } from "./pdfPages";

const PARTS: readonly [Pane["part"], string][] = [
  ["outline", t("Outline")],
  ["pages", t("Pages")],
];

export function PdfPane({ input, pages }: { input: PdfInput; pages: PdfPages }) {
  const { part } = input.pane.value;
  const strip = `pdf-pane-${input.id}`;
  return (
    <>
      <div class="pdf-pane-tabs" role="tablist" aria-label={t("Beside the PDF")} onKeyDown={moveBetweenTabs}>
        {PARTS.map(([id, label]) => (
          <button key={id} type="button" class={`pdf-pane-tab${id === part ? " active" : ""}`} {...tabProps(strip, id, id === part)} onClick={() => (input.pane.value = { ...input.pane.peek(), part: id })}>
            {label}
          </button>
        ))}
      </div>
      <div class="pdf-pane-content" {...tabContentProps(strip, part)}>
        {part === "outline" ? <Outline key={pages.element} pages={pages} /> : <SmallPages key={pages.element} pages={pages} />}
      </div>
    </>
  );
}

// ---- The outline ----

type OutlineItem = NonNullable<Awaited<ReturnType<PdfDocument["getOutline"]>>>[number];
interface Item {
  /** Where it is in the outline, as titles can be there twice. */
  id: string;
  data: OutlineItem;
}
const itemsOf = (list: readonly OutlineItem[] | null, within = ""): Item[] => (list ?? []).map((data, i) => ({ id: `${within}${i}`, data }));

function Outline({ pages }: { pages: PdfPages }) {
  const model = useMemo(() => {
    const { document } = pages.reading;
    const made = new TreeModel<Item>(
      {
        children: async (parent) => (parent ? itemsOf(parent.data.items as OutlineItem[], `${parent.id}.`) : itemsOf(await document.getOutline())),
        idOf: ({ id }) => id,
        // A negative count: its author wants it folded.
        stateOf: ({ data }) => (!data.items.length ? "leaf" : (data.count ?? 0) > 0 ? "open" : "folded"),
      },
      { onError: (error) => mainLog.warn(`Cannot read the outline of a PDF: ${errorMessage(error)}`) },
    );
    void made.load();
    return made;
  }, [pages]);
  if (model.loaded.value && model.isEmpty) return <p class="pdf-pane-empty">{t("This PDF has no outline.")}</p>;
  return (
    <Tree
      model={model}
      label={t("Outline")}
      foldsOnClick={() => false}
      row={({ value: { data } }) => ({ label: data.title, text: data.title, hover: () => data.title })}
      onOpen={({ value: { data } }, keep) => {
        if (data.dest) void pages.goToDestination(data.dest);
        else if (data.url) void openForeignLink(data.url);
        if (data.dest && !keep) pages.focus();
      }}
    />
  );
}

// ---- All pages in small ----

/** How large a page can be here, and the row that it is in, with its number. */
const [WIDTH, HEIGHT, ROW] = [120, 150, 184];
/** Pictures of so many pages are kept. */
const KEPT = 100;

/** Draws one page after the other, those first that are wanted now. */
class SmallPictures {
  readonly drawn = signal<ReadonlyMap<number, HTMLCanvasElement>>(new Map());
  private wanted: readonly number[] = [];
  private drawing = false;
  private ended = false;

  constructor(private readonly pages: PdfPages) {}

  want(numbers: readonly number[]): void {
    this.wanted = numbers;
    void this.draw();
  }
  private async draw(): Promise<void> {
    if (this.drawing) return;
    this.drawing = true;
    for (;;) {
      const number = this.wanted.find((one) => !this.drawn.peek().has(one));
      if (this.ended || number === undefined) break;
      const canvas = document.createElement("canvas");
      await this.drawOne(number, canvas).catch((error: unknown) => this.ended || mainLog.warn(`Cannot draw page ${number} of a PDF in small: ${errorMessage(error)}`));
      if (this.ended) break;
      const all = [...this.drawn.peek(), [number, canvas] as const];
      this.drawn.value = new Map(all.filter(([one], i) => i >= all.length - KEPT || this.wanted.includes(one)));
    }
    this.drawing = false;
  }
  private async drawOne(number: number, canvas: HTMLCanvasElement): Promise<void> {
    const page = await this.pages.reading.document.getPage(number);
    const { width, height } = page.getViewport({ scale: 1 });
    const scale = Math.min(WIDTH / width, HEIGHT / height);
    const viewport = page.getViewport({ scale: scale * devicePixelRatio });
    [canvas.width, canvas.height] = [Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height))];
    canvas.style.width = `${Math.round(width * scale)}px`;
    canvas.style.height = `${Math.round(height * scale)}px`;
    await page.render({ canvas, viewport }).promise;
    if (!this.ended) this.pages.smallDrawn(number, page);
  }
  dispose(): void {
    this.ended = true;
  }
}

function SmallPages({ pages }: { pages: PdfPages }) {
  const list = useRef<HTMLDivElement>(null);
  const pictures = useMemo(() => new SmallPictures(pages), [pages]);
  useEffect(() => () => pictures.dispose(), [pictures]);
  const [{ top, height }, setView] = useState({ top: 0, height: 600 });
  const now = pages.page.value;
  const rows = useMemo(() => Array.from({ length: pages.count }, (_, i) => i + 1), [pages]);
  const id = `pdf-small-${pages.reading.document.fingerprints[0]}`;

  useLayoutEffect(() => {
    const element = list.current!;
    const look = () => setView({ top: element.scrollTop, height: element.clientHeight });
    const observer = new ResizeObserver(look);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // The page that is read stays in view here.
  useLayoutEffect(() => {
    const element = list.current!;
    const at = (now - 1) * ROW;
    if (at < element.scrollTop) element.scrollTop = at;
    else if (at + ROW > element.scrollTop + element.clientHeight) element.scrollTop = at + ROW - element.clientHeight;
  }, [now]);

  const first = Math.max(0, Math.floor(top / ROW));
  const last = Math.min(rows.length, Math.ceil((top + height) / ROW));
  useEffect(() => pictures.want(rows.slice(first, last)), [pictures, first, last]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const screen = Math.max(1, Math.floor(height / ROW));
    const current = pages.page.peek();
    const to = { ArrowDown: current + 1, ArrowUp: current - 1, PageDown: current + screen, PageUp: current - screen, Home: 1, End: rows.length }[e.key];
    if (e.key === "Enter") pages.focus();
    else if (to !== undefined) pages.goToPage(Math.max(1, Math.min(rows.length, to)));
    else return;
    e.preventDefault();
  };
  return (
    <div ref={list} class="pdf-small-pages" role="listbox" tabIndex={0} data-vim-keys aria-label={t("Pages")} aria-activedescendant={rowId(id, now)} onKeyDown={onKeyDown} onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
      <div style={{ height: `${rows.length * ROW}px` }}>
        {drawnRows(rows, first, last, now - 1).map(([index, page]) => {
          const picture = pictures.drawn.value.get(page);
          return (
            <div key={page} id={rowId(id, page)} class={`pdf-small-page${page === now ? " active" : ""}`} role="option" aria-selected={page === now} aria-label={t("Page {0}", page)} {...placeOf(index, rows)} style={{ top: `${index * ROW}px`, height: `${ROW}px` }} onClick={() => pages.goToPage(page)}>
              <span class="pdf-small-picture" style={{ height: `${HEIGHT}px` }} ref={(element) => void (element && picture && picture.parentElement !== element && element.replaceChildren(picture))} />
              {page}
            </div>
          );
        })}
      </div>
    </div>
  );
}
