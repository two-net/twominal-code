// @vitest-environment happy-dom
import { render } from "preact";
import { useRef } from "preact/hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scrollSideways, useActiveInView } from "./tabStrip";

const root = document.createElement("div");
document.body.append(root);
afterEach(() => render(null, root));

function Strip({ names, active }: { names: string[]; active: string }) {
  const strip = useRef<HTMLDivElement>(null);
  useActiveInView(strip, `${active} ${names.length}`);
  return (
    <div class="strip" ref={strip} onWheel={scrollSideways}>
      {names.map((name) => (
        <button key={name} role="tab" aria-selected={name === active}>
          {name}
        </button>
      ))}
    </div>
  );
}

describe("a row of tabs", () => {
  it("keeps the chosen one in view, also when others come", async () => {
    const seen: string[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
      seen.push(this.textContent!);
    });
    const draws = async (names: string[], active: string, expected: string[]) => {
      render(<Strip names={names} active={active} />, root);
      await vi.waitFor(() => expect(seen).toEqual(expected));
    };
    await draws(["a", "b"], "b", ["b"]);
    await draws(["a", "b"], "a", ["b", "a"]);
    await draws(["c", "a", "b"], "a", ["b", "a", "a"]);
  });

  it("keeps it in view when there is less room", async () => {
    const watched = new Map<Element, () => void>();
    vi.stubGlobal("ResizeObserver", class {
      constructor(private readonly changed: () => void) {}
      observe = (element: Element) => void watched.set(element, this.changed);
      disconnect = () => watched.clear();
    });
    const scrolls = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => undefined);
    render(<Strip names={["a", "b"]} active="b" />, root);
    await vi.waitFor(() => expect(watched.size).toBe(1));
    scrolls.mockClear();
    watched.get(root.querySelector(".strip")!)!();
    expect(scrolls.mock.contexts.map((tab) => (tab as Element).textContent)).toEqual(["b"]);
    render(null, root);
    await vi.waitFor(() => expect(watched.size).toBe(0));
    vi.unstubAllGlobals();
  });

  it("scrolls sideways with a vertical wheel, and leaves a horizontal one alone", () => {
    render(<Strip names={["a"]} active="a" />, root);
    const strip = root.querySelector(".strip")!;
    strip.dispatchEvent(new WheelEvent("wheel", { deltaY: 30 }));
    strip.dispatchEvent(new WheelEvent("wheel", { deltaX: 50, deltaY: 5 }));
    expect(strip.scrollLeft).toBe(30);
  });
});
