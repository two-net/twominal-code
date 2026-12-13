// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import program from "./outputProgram.js?raw";

type Message = { type: string; [key: string]: unknown };
const bytes = (text: string) => new TextEncoder().encode(text);
type Renderer = { renderOutputItem(item: { id: string; text(): string; appendedText(): string | undefined }, element: HTMLElement): void; disposeOutputItem?(id?: string): void; [own: string]: unknown };
type Context = { settings: { lineLimit: number }; onDidChangeSettings(listener: (settings: { lineLimit: number }) => void): void; onDidReceiveMessage?(listener: (message: unknown) => void): void; postMessage?(message: unknown): void; getRenderer(id: string): Promise<{ add(word: string): void }> };
/** The programs of renderers, by their addresses. */
const modules: Record<string, (context: Context) => Renderer | Promise<void>> = {
  log: (context) => {
    heard.push(["start", Object.keys(context).sort(), context.settings.lineLimit]);
    context.onDidChangeSettings(({ lineLimit }) => heard.push(["settings", lineLimit]));
    context.onDidReceiveMessage?.((message) => {
      heard.push(["message", message]);
      context.postMessage!("back");
    });
    return {
      renderOutputItem: (item, element) => {
        heard.push(["draw", item.id, item.text(), item.appendedText() ?? null]);
        if (item.text() === "bad") throw new Error("No.");
        element.textContent = `drawn ${item.text()}`;
      },
      disposeOutputItem: (id) => heard.push(["drop", id ?? null]),
    };
  },
  base: () => {
    const added: string[] = [];
    return { add: (word: string) => added.push(word), renderOutputItem: (item, element) => void (element.textContent = [item.text(), ...added].join(" ")) };
  },
  more: async (context) => (await context.getRenderer("base")).add("more"),
  none: () => {
    throw new Error("No start.");
  },
};
let heard: unknown[] = [];
beforeEach(() => void (heard = []));
const settled = { timeout: 2000, interval: 5 };

let told: Message[];
let observed: Set<Element>;
let grow: (target: Element, height: number) => void;
let stop: AbortController;

/** Starts the page's program, as the window does. */
function start(renderers: object[] = [], settings: object = {}) {
  document.body.innerHTML = '<div id="container"></div>';
  told = [];
  observed = new Set();
  let state: unknown;
  Object.assign(window, { acquireVsCodeApi: () => ({ postMessage: (message: Message) => told.push(message), getState: () => state, setState: (next: unknown) => (state = next) }) });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(tell: (entries: { target: Element }[]) => void) {
        grow = (target, height) => {
          target.getBoundingClientRect = () => ({ top: 0, height }) as DOMRect;
          tell([{ target }]);
        };
      }
      observe = (target: Element) => void observed.add(target);
      unobserve = (target: Element) => void observed.delete(target);
    },
  );
  // Each start listens to the same window.
  stop?.abort();
  stop = new AbortController();
  const listen = window.addEventListener.bind(window);
  const added = vi.spyOn(window, "addEventListener").mockImplementation(((type: string, listener: EventListener, options?: boolean | object) => listen(type, listener, { ...(typeof options === "object" ? options : { capture: !!options }), signal: stop.signal })) as never);
  const given = { renderers, settings, variables: { "--notebook-left": "56px" }, trusted: true };
  // What is made of a text here has no "import".
  const written = program.replace("import(/* @vite-ignore */ ", "importFrom(");
  (new Function("importFrom", `return (${written}\n)`)(async (address: string) => ({ activate: modules[address] })) as (given: object) => void)(given);
  added.mockRestore();
}
const say = (data: object) => window.dispatchEvent(new MessageEvent("message", { data, source: window }));
const show = (zone: string, items: object[], more: object = {}) => say({ type: "show", zones: [{ zone, top: 10, text: false, items, ...more }] });
const place = (zone: string) => document.querySelector<HTMLElement>(`[data-zone="${zone}"]`)!;

describe("the page of a notebook", () => {
  it("says that it is there, and draws simple things itself", async () => {
    start();
    expect(told).toEqual([{ type: "there" }]);
    show("o1", [{ id: "a", mime: "text/plain", data: bytes("<b>hello</b>") }, { id: "b", mime: "application/vnd.code.notebook.error", data: bytes(JSON.stringify({ name: "Oh", message: "no" })) }]);
    await vi.waitFor(() => expect([...place("o1").querySelectorAll(".output_container > .output > pre")].map((pre) => [pre.className, pre.textContent])).toEqual([["plain", "<b>hello</b>"], ["plain failure", "Oh: no"]]), settled);
    expect([place("o1").className, place("o1").style.top, document.documentElement.style.getPropertyValue("--notebook-left")]).toEqual(["cell_container outputs", "10px", "56px"]);
  });

  it("says how high its places are, each change once", async () => {
    start();
    show("o1", [{ id: "a", mime: "text/plain", data: bytes("x") }]);
    await vi.waitFor(() => expect(observed.has(place("o1"))).toBe(true), settled);
    grow(place("o1"), 40.2);
    grow(place("o1"), 41);
    expect(told.slice(1)).toEqual([{ type: "sizes", sizes: [["o1", 41]] }]);
    say({ type: "place", tops: [["o1", 99]] });
    expect(place("o1").style.top).toBe("99px");
    say({ type: "hide", zones: ["o1"] });
    expect(place("o1").classList.contains("hidden")).toBe(true);
    say({ type: "remove", zones: ["o1"] });
    expect([place("o1"), observed.size]).toEqual([null, 0]);
  });

  it("gives renderers what they draw, and only what is new at the end of it", async () => {
    start([{ id: "log", address: "log", messages: true }], { lineLimit: 30 });
    const item = { id: "a", mime: "x/y", renderer: "log" };
    show("o1", [{ ...item, data: bytes("one") }]);
    await vi.waitFor(() => expect(place("o1").querySelector(".output")!.textContent).toBe("drawn one"), settled);
    const element = place("o1").querySelector(".output");
    // The last letter comes in two parts.
    const word = bytes(" twö");
    show("o1", [{ ...item, data: new Uint8Array(), more: word.slice(0, -1) }]);
    show("o1", [{ ...item, data: new Uint8Array(), more: word.slice(-1) }]);
    await vi.waitFor(() => expect(place("o1").querySelector(".output")!.textContent).toBe("drawn one twö"), settled);
    expect(place("o1").querySelector(".output")).toBe(element);
    say({ type: "settings", settings: { lineLimit: 5 }, variables: {} });
    say({ type: "message", renderer: "log", message: "hi" });
    show("o1", []);
    await vi.waitFor(() => expect(heard).toContainEqual(["drop", "a"]), settled);
    expect(heard).toEqual([
      ["start", ["getRenderer", "getState", "onDidChangeSettings", "onDidReceiveMessage", "postMessage", "setState", "settings", "workspace"], 30],
      ["draw", "a", "one", null],
      ["draw", "a", "one tw", " tw"],
      ["draw", "a", "one twö", "ö"],
      ["settings", 5],
      ["message", "hi"],
      ["drop", "a"],
    ]);
    expect(told).toContainEqual({ type: "message", renderer: "log", message: "back" });
  });

  it("starts those that add to a renderer with it", async () => {
    start([{ id: "base", address: "base", messages: false }, { id: "more", address: "more", extends: "base", messages: false }]);
    show("t1", [{ id: "t1", mime: "text/markdown", renderer: "base", data: bytes("text") }], { text: true });
    await vi.waitFor(() => expect(place("t1").querySelector(".preview")!.textContent).toBe("text more"), settled);
  });

  it("says what went wrong in the place of an output, and goes on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    start([{ id: "log", address: "log", messages: false }, { id: "none", address: "none", messages: false }]);
    show("o1", [{ id: "a", mime: "x/y", renderer: "log", data: bytes("bad") }, { id: "b", mime: "x/y", renderer: "none", data: bytes("b") }, { id: "c", mime: "x/y", renderer: "log", data: bytes("c") }]);
    await vi.waitFor(() => expect([...place("o1").querySelectorAll(".output")].map((one) => one.textContent)).toEqual(["This output cannot be shown: No.", "This output cannot be shown: No start.", "drawn c"]), settled);
  });

  it("does not listen to frames in outputs", () => {
    start();
    window.dispatchEvent(new MessageEvent("message", { data: { type: "show", zones: [{ zone: "o1", top: 0, text: false, items: [] }] }, source: null }));
    expect(place("o1")).toBeNull();
  });

  it("tells what the user does with a place", async () => {
    start();
    show("t1", [{ id: "t1", mime: "text/plain", data: bytes("x") }], { text: true });
    await vi.waitFor(() => expect(place("t1").querySelector("pre")).not.toBeNull(), settled);
    const pre = place("t1").querySelector("pre")!;
    told = [];
    for (const type of ["pointerover", "pointerdown", "dblclick"]) pre.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, shiftKey: true }));
    expect(told).toEqual([{ type: "hover", zone: "t1" }, { type: "press", zone: "t1", extend: true, toggle: false }, { type: "open", zone: "t1" }]);
  });

  it("finds headings of other cells, which the window scrolls to", async () => {
    start();
    show("t1", [{ id: "t1", mime: "text/plain", data: bytes("x") }], { text: true });
    show("t2", [{ id: "t2", mime: "text/plain", data: bytes("x") }], { text: true });
    await vi.waitFor(() => expect(place("t2").querySelector("pre")).not.toBeNull(), settled);
    place("t1").querySelector(".preview")!.innerHTML = '<a href="#the-title">go</a>';
    place("t2").querySelector(".preview")!.innerHTML = '<h1 id="the-title">The title</h1>';
    told = [];
    place("t1").querySelector("a")!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true }));
    expect(told).toEqual([{ type: "reveal", zone: "t2", top: 0 }]);
  });
});
