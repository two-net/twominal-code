// Where the cells of a notebook's editor are (SRS EXT-15). What is in them
// gets its height from somewhere else: texts from their editors, outputs
// from their page. This keeps what one reads in its place when something
// above it grows.

import type { CellRange } from "../../extension-host/protocol/notebooks";
import { REVEAL, type Reveal } from "./notebookView";

/** What stays visible around a cell that is gone to. */
const MARGIN = 24;

export class CellLayout {
  private scroller: HTMLElement | undefined;
  private content: HTMLElement | undefined;
  /** What has a height from elsewhere, by name. */
  private readonly places = new Map<string, HTMLElement>();
  private readonly cells = new Map<number, HTMLElement>();
  private frame = 0;

  constructor(
    /** Called after something has moved, with the places' tops in the content. */
    private readonly onMoved: (tops: Map<string, number>) => void,
    private readonly onVisible: () => void,
  ) {}

  attach(scroller: HTMLElement, content: HTMLElement): () => void {
    this.scroller = scroller;
    this.content = content;
    // Widths change with the window, and toolbars come and go.
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => this.changed());
    observer?.observe(scroller);
    observer?.observe(content);
    scroller.addEventListener("scroll", this.changed, { passive: true });
    return () => {
      observer?.disconnect();
      scroller.removeEventListener("scroll", this.changed);
      cancelAnimationFrame(this.frame);
      this.frame = 0;
      this.scroller = this.content = undefined;
    };
  }
  setCell(handle: number, element: HTMLElement | null): void {
    if (element) this.cells.set(handle, element);
    else this.cells.delete(handle);
    this.changed();
  }
  setPlace(name: string, element: HTMLElement | null): void {
    if (element) this.places.set(name, element);
    else this.places.delete(name);
    this.changed();
  }

  /** Something may have moved. */
  readonly changed = (): void => {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      const { content } = this;
      if (!content) return;
      const start = content.getBoundingClientRect().top;
      this.onMoved(new Map([...this.places].map(([name, element]) => [name, Math.round(element.getBoundingClientRect().top - start)])));
      this.onVisible();
    });
  };

  /** Gives elements their heights. What is in view does not move by that. */
  resize(heights: readonly (readonly [HTMLElement | undefined, number])[]): void {
    const { scroller } = this;
    const all = heights.flatMap(([element, height]) => (element ? [{ element, height }] : []));
    if (!scroller) {
      for (const { element, height } of all) element.style.height = `${height}px`;
      return;
    }
    const top = scroller.getBoundingClientRect().top;
    let grown = 0;
    for (const { element, height } of all) {
      const { bottom, height: before } = element.getBoundingClientRect();
      if (bottom <= top) grown += height - before;
    }
    for (const { element, height } of all) element.style.height = `${height}px`;
    if (grown) scroller.scrollTop += grown;
    this.changed();
  }
  resizePlaces(heights: readonly (readonly [string, number])[]): void {
    this.resize(heights.map(([name, height]) => [this.places.get(name), height]));
  }

  // ---- What is in view ----

  /** How far a cell is from what is in view: 0 in it. */
  distance(handle: number): number {
    const view = this.scroller?.getBoundingClientRect();
    const cell = this.cells.get(handle)?.getBoundingClientRect();
    if (!view || !cell) return Infinity;
    return cell.bottom < view.top ? view.top - cell.bottom : cell.top > view.bottom ? cell.top - view.bottom : 0;
  }
  /** Which of these, in order, are in view. */
  visible(handles: readonly number[]): CellRange {
    const first = handles.findIndex((handle) => this.distance(handle) === 0);
    if (first < 0) return [0, 0];
    let end = first + 1;
    while (end < handles.length && this.distance(handles[end]!) === 0) end++;
    return [first, end];
  }

  reveal(handle: number, how: Reveal): void {
    const { scroller } = this;
    const view = scroller?.getBoundingClientRect();
    const cell = this.cells.get(handle)?.getBoundingClientRect();
    if (!scroller || !view || !cell) return;
    const above = cell.top < view.top;
    const inside = !above && cell.bottom <= view.bottom;
    // One that is higher than the view is seen if all that is in view is it.
    const fills = cell.top <= view.top && cell.bottom >= view.bottom;
    if (how !== REVEAL.center && how !== REVEAL.top && (inside || fills)) return;
    const toTop = cell.top - view.top - MARGIN;
    const center = cell.top - view.top - Math.max(MARGIN, (view.height - cell.height) / 2);
    const nearest = above || cell.height > view.height ? toTop : cell.bottom - view.bottom + MARGIN;
    scroller.scrollTop += how === REVEAL.top ? toTop : how === REVEAL.default ? nearest : center;
  }
  /** A line of a text that has the cursor. */
  revealLine(top: number, height: number): void {
    const { scroller } = this;
    const view = scroller?.getBoundingClientRect();
    if (!scroller || !view?.height) return;
    if (top < view.top + MARGIN) scroller.scrollTop += top - view.top - MARGIN;
    else if (top + height > view.bottom - MARGIN) scroller.scrollTop += top + height - view.bottom + MARGIN;
  }
  /** Something in a place: `top` is from where that starts. */
  revealIn(name: string, top: number): void {
    const { scroller } = this;
    const place = this.places.get(name)?.getBoundingClientRect();
    if (scroller && place) scroller.scrollTop += place.top + top - scroller.getBoundingClientRect().top - MARGIN;
  }
}
