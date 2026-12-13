// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CellLayout } from "./cellLayout";
import { REVEAL } from "./notebookView";

const VIEW = 100;
let scroller: HTMLElement;
let layout: CellLayout;
let moved: ReturnType<typeof vi.fn<(tops: Map<string, number>) => void>>;
let cells: HTMLElement[];

/** Cells one below the other, which is all that happy-dom has to know. */
function page(...heights: number[]) {
  scroller = document.createElement("div");
  const content = document.createElement("div");
  cells = heights.map((height) => Object.assign(document.createElement("div"), { style: `height: ${height}px` }));
  const height = (element: HTMLElement) => parseFloat(element.style.height);
  const rect = (top: number, height: number) => ({ top, height, bottom: top + height }) as DOMRect;
  scroller.getBoundingClientRect = () => rect(0, VIEW);
  content.getBoundingClientRect = () => rect(-scroller.scrollTop, 0);
  cells.forEach((cell, i) => (cell.getBoundingClientRect = () => rect(cells.slice(0, i).reduce((sum, one) => sum + height(one), 0) - scroller.scrollTop, height(cell))));
  moved = vi.fn<(tops: Map<string, number>) => void>();
  layout = new CellLayout(moved, () => undefined);
  layout.attach(scroller, content);
  cells.forEach((cell, i) => {
    layout.setCell(i, cell);
    layout.setPlace(`o${i}`, cell);
  });
}
beforeEach(() => page(50, 50, 200, 50));

describe("the layout of cells", () => {
  it("says where the places are, once for all that moved", async () => {
    layout.resizePlaces([["o0", 80]]);
    layout.resizePlaces([["o1", 60]]);
    await vi.waitFor(() => expect(moved).toHaveBeenCalled());
    expect(moved.mock.calls.map(([tops]) => [...tops.values()])).toEqual([[0, 80, 140, 340]]);
  });

  it("keeps what is read in its place when something above it grows", () => {
    scroller.scrollTop = 120;
    layout.resizePlaces([["o0", 90], ["o2", 300]]);
    expect(scroller.scrollTop).toBe(160);
    // One that is partly in view grows at its end.
    layout.resizePlaces([["o2", 500]]);
    expect(scroller.scrollTop).toBe(160);
  });

  it("knows which cells are in view", () => {
    expect(layout.visible([0, 1, 2, 3])).toEqual([0, 3]);
    scroller.scrollTop = 120;
    expect([layout.visible([0, 1, 2, 3]), layout.distance(0), layout.distance(3)]).toEqual([[2, 3], 70, 80]);
  });

  it.each([
    ["nothing for one in view", 0, 0, REVEAL.default, 0],
    ["as little as it needs", 0, 3, REVEAL.default, 274],
    ["up to one above", 300, 1, REVEAL.default, 26],
    ["nothing for one that fills the view", 150, 2, REVEAL.default, 150],
    ["to the top", 0, 1, REVEAL.top, 26],
    ["to the middle", 0, 3, REVEAL.center, 275],
    ["to the middle only if it is not in view", 0, 1, REVEAL.centerIfOutside, 0],
  ])("scrolls %s", (_, from, cell, how, to) => {
    scroller.scrollTop = from;
    layout.reveal(cell, how);
    expect(scroller.scrollTop).toBe(to);
  });

  it("follows the cursor in a long text", () => {
    scroller.scrollTop = 100;
    layout.revealLine(95, 20);
    expect(scroller.scrollTop).toBe(139);
    layout.revealLine(40, 20);
    expect(scroller.scrollTop).toBe(139);
  });
});
