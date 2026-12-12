// @vitest-environment happy-dom
import { render } from "preact";
import { useRef } from "preact/hooks";
import { signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allowAnimation, motionLevel } from "../../base/motion";
import { sideOf, useGlide, usePresence } from "./motion";

/** An animation that ends when the test says so. */
class FakeAnimation {
  static all: FakeAnimation[] = [];
  onfinish?: () => void;
  oncancel?: () => void;
  playbackRate = 1;
  turns = 0;
  cancelled = false;
  constructor(
    readonly element: Element,
    readonly frames: Keyframe[],
  ) {
    FakeAnimation.all.push(this);
  }
  updatePlaybackRate(rate: number) {
    this.playbackRate = rate;
    this.turns++;
  }
  cancel() {
    this.cancelled = true;
  }
}
Element.prototype.animate = function (this: Element, frames: Keyframe[]) {
  return new FakeAnimation(this, frames);
} as never;

const items = signal<string[]>([]);
function List() {
  return (
    <>
      {usePresence(items.value, String, { translate: "-100% 0" }).map(({ key, item, ref }) => (
        <button key={key} ref={ref} data-item={item}>
          {item}
        </button>
      ))}
    </>
  );
}

let root: HTMLElement;
const drawn = () => new Promise((resolve) => setTimeout(resolve, 5));
const set = async (...next: string[]) => {
  items.value = next;
  await drawn();
};
const element = (item: string) => root.querySelector<HTMLElement>(`[data-item="${item}"]`);
const shown = () => [...root.children].map((e) => e.textContent);
const last = () => FakeAnimation.all[FakeAnimation.all.length - 1];

allowAnimation();

beforeEach(async () => {
  motionLevel.value = "full";
  items.value = ["a", "b", "c"];
  root = document.body.appendChild(document.createElement("div"));
  FakeAnimation.all = [];
  render(<List />, root);
  await drawn();
});

afterEach(() => {
  render(null, root);
  root.remove();
});

describe("usePresence", () => {
  it("does not animate what is there at the start", () => {
    expect(shown()).toEqual(["a", "b", "c"]);
    expect(FakeAnimation.all).toEqual([]);
  });

  it("animates what comes, and lets go of it after", async () => {
    await set("a", "b", "c", "d");
    expect(FakeAnimation.all).toHaveLength(1);
    expect(last().element).toBe(element("d"));
    expect(last().frames[0].translate).toBe("-100% 0");
    last().onfinish!();
    // A frame held for good would keep a transform on the element.
    expect(last().cancelled).toBe(true);
  });

  it("puts what goes out of reach at once, where it was, and then removes it (ANI-5)", async () => {
    const b = element("b")!;
    b.focus();
    expect(document.activeElement).toBe(b);
    await set("a", "c");
    expect(shown()).toEqual(["a", "b", "c"]);
    expect(b.inert).toBe(true);
    expect(b.hasAttribute("data-leaving")).toBe(true);
    expect(document.activeElement).not.toBe(b);
    expect(last().frames[1].translate).toBe("-100% 0");
    last().onfinish!();
    await drawn();
    expect(shown()).toEqual(["a", "c"]);
  });

  it("turns around what comes back on its way out, as often as it does", async () => {
    const b = element("b")!;
    await set("a", "c");
    await set("a", "b", "c");
    expect(element("b")).toBe(b);
    expect(b.inert).toBe(false);
    expect(b.hasAttribute("data-leaving")).toBe(false);
    await set("a", "c");
    expect(b.inert).toBe(true);
    expect(FakeAnimation.all).toHaveLength(1);
    expect([last().turns, last().playbackRate]).toEqual([2, 1]);
    await set("a", "b", "c");
    last().onfinish!();
    await drawn();
    expect(shown()).toEqual(["a", "b", "c"]);
  });

  it("only fades under Reduced", async () => {
    motionLevel.value = "reduced";
    await set("a", "c");
    expect(last().frames).toEqual([{ opacity: 1 }, { opacity: 0 }]);
  });

  it("removes at once under Off", async () => {
    motionLevel.value = "off";
    await set("a", "c", "d");
    expect(shown()).toEqual(["a", "c", "d"]);
    expect(FakeAnimation.all).toEqual([]);
  });
});

describe("useGlide", () => {
  /** happy-dom has no layout: each child is 10 wide, in order. */
  const layout = function (this: Element) {
    const index = this.parentElement === root.firstElementChild ? [...this.parentElement!.children].indexOf(this) : 0;
    return new DOMRect(index * 10, 0, 10, 10);
  };
  const order = signal<string[]>([]);
  function Strip() {
    const strip = useRef<HTMLDivElement>(null);
    useGlide(strip, order.value.join());
    return (
      <div ref={strip}>
        {order.value.map((item) => (
          <i key={item}>{item}</i>
        ))}
      </div>
    );
  }

  it("slides what changed places from where it was", async () => {
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = layout;
    try {
      order.value = ["a", "b", "c"];
      render(<Strip />, root);
      await drawn();
      expect(FakeAnimation.all).toEqual([]);
      order.value = ["c", "a", "b", "new"];
      await drawn();
      const from = Object.fromEntries(FakeAnimation.all.map((a) => [a.element.textContent, a.frames[0].translate]));
      expect(from).toEqual({ c: "20px 0px", a: "-10px 0px", b: "-10px 0px" });
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }
  });
});

describe("sideOf", () => {
  it("is where one part lies in another", () => {
    const whole = new DOMRect(10, 10, 100, 60);
    expect(sideOf(new DOMRect(60, 10, 50, 60), whole)).toBe("right");
    expect(sideOf(new DOMRect(10, 10, 50, 60), whole)).toBe("left");
    expect(sideOf(new DOMRect(10, 40, 100, 30), whole)).toBe("bottom");
    expect(sideOf(new DOMRect(10, 10, 100, 30), whole)).toBe("top");
  });
});
