// @vitest-environment happy-dom
// Views of extensions, from their manifest to the screen.
import { computed, signal } from "@preact/signals";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ shown: [] as Record<string, unknown>[] }));
vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: async ({ items }: { items: Record<string, unknown>[] }) => ((native.shown = items), { popup: async () => undefined, close: async () => undefined }) } }));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), invoke: async () => undefined }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(async () => undefined) }));
// Monaco's way around a limit of Safari writes to it at every click.
Object.defineProperty(navigator, "clipboard", { value: undefined });
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => undefined, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } } });

const { setOS } = await import("../../base/os");
setOS("macos");
const { startServices } = await import("../services");
const { monacoNotificationBridge } = await import("../notifications/notifications");
startServices({ notificationService: monacoNotificationBridge });
const { createContextKey } = await import("../context");
const { executeCommand } = await import("../commands");
const { startMenus } = await import("../menus");
const { layout } = await import("../layout/layout");
const { containersIn, isViewContainer, panelViews, registerViewContainer } = await import("../views/views");
const { commandOfLink, isHidden, onDidShowPane, paneBusy, paneOf, panesIn, paneStates, parseWelcome, revealPane, setPaneContent, setPaneState, shownPanes } = await import("../views/paneRegistry");
const { Panes } = await import("../views/Panes");
const { registerCommandPoints, setCommandRunner } = await import("./commandPoints");
const { registerViewPoints } = await import("./viewPoints");
const { startContributions } = await import("./contributions");
startMenus();
registerCommandPoints();
registerViewPoints();
registerViewContainer({ id: "workbench.view.explorer", title: "Explorer", icon: "files", order: 0, render: () => null });

const entry = {
  id: "pub.ext",
  name: "Ext",
  builtin: false,
  installed: { path: "/x/pub.ext" },
  manifest: {
    contributes: {
      commands: [{ command: "ext.refresh", title: "Refresh", icon: "$(refresh)" }, { command: "ext.start", title: "Start" }],
      menus: { "view/title": [{ command: "ext.refresh", when: "view == ext.tree", group: "navigation" }] },
      viewsContainers: { activitybar: [{ id: "ext-box", title: "Box", icon: "media/box.svg" }], panel: [{ id: "ext-low", title: "Low", icon: "$(beaker)" }], nowhere: [{ id: "no" }] },
      views: {
        "ext-box": [
          { id: "ext.tree", name: "Tree", when: "ext.ready" },
          { id: "ext.list", name: "List", when: "ext.ready && ext.more", visibility: "collapsed", initialSize: 3 },
          { id: "ext.extra", name: "Extra", when: "ext.ready", visibility: "hidden" },
        ],
        "ext-low": [{ id: "ext.low", name: "Low", type: "webview" }],
        explorer: [{ id: "ext.files", name: "Other Files", initialSize: 2 }],
      },
      viewsWelcome: [
        { view: "ext.tree", contents: "Nothing yet, see [the guide](https://example.com).\n[$(play) Start](command:ext.start?%5B1%5D)", when: "!ext.busy" },
        { view: "ext.tree", contents: "Busy", when: "ext.busy" },
      ],
    },
  },
};

const enabled = signal<unknown[]>([]);
startContributions(computed(() => enabled.value as never));
const ready = createContextKey("ext.ready", false);
const more = createContextKey("ext.more", false);
const busy = createContextKey("ext.busy", false);
const ran = vi.fn(async () => undefined);
const BOX = "workbench.view.extension.ext-box";

let root: HTMLElement;
const draw = (what: preact.ComponentChild) => act(() => render(what, root));
beforeEach(() => {
  document.body.append((root = document.createElement("div")));
  paneStates.value = {};
  for (const key of [ready, more, busy]) key.set(false);
});
afterEach(() => {
  act(() => render(null, root));
  root.remove();
});

describe("views of extensions (EXT-5)", () => {
  it("are left out while no program can run", () => {
    enabled.value = [entry];
    expect(paneOf("ext.tree")).toBeUndefined();
    expect(isViewContainer(BOX)).toBe(false);
    enabled.value = [];
    setCommandRunner(ran);
    enabled.value = [entry];
  });

  it("have a container that is there while it has something to show", () => {
    const ids = () => containersIn("sideBar").map((c) => c.id);
    expect(ids()).toEqual(["workbench.view.explorer"]);
    expect(isViewContainer(BOX)).toBe(true);
    ready.set(true);
    expect(ids()).toEqual(["workbench.view.explorer", BOX]);
    expect(containersIn("sideBar")[1]).toMatchObject({ title: "Box", icon: { image: "/x/pub.ext/media/box.svg" } });
    expect(containersIn("sideBar")[1]!.subtitle?.()).toBe("Tree");
    more.set(true);
    expect(panesIn(BOX).map((p) => p.id)).toEqual(["ext.tree", "ext.list"]);
    expect(containersIn("sideBar")[1]!.subtitle?.()).toBeUndefined();
    expect(panelViews.value.map((v) => [v.id, v.title])).toEqual([["workbench.view.extension.ext-low", "Low"]]);
  });

  it("show what the extension says while they are empty, and tell that they are seen", async () => {
    ready.set(true);
    const seen: string[] = [];
    const listener = onDidShowPane((id) => seen.push(id));
    draw(<Panes container={BOX} />);
    expect(seen).toEqual(["ext.tree"]);
    expect(root.querySelector(".pane-header")).toBeNull(); // the only one
    expect(root.textContent).toContain("Nothing yet, see the guide.");
    act(() => root.querySelector<HTMLButtonElement>("button.button")!.click());
    expect(ran).toHaveBeenCalledWith("pub.ext", "ext.start", [1]);
    act(() => busy.set(true));
    expect(root.textContent).toBe("Busy");
    listener.dispose();
  });

  it("can be seen from the moment that they are asked for", () => {
    ready.set(true);
    more.set(true);
    const shown = () => [...shownPanes.peek()];
    expect(shown()).toEqual([]);
    revealPane("ext.list", false);
    expect(shown()).toEqual(["ext.list"]); // before anything is drawn
    layout.activeViewContainer.value = "workbench.view.explorer";
    expect(shown()).toEqual([]);
    revealPane("ext.tree", false);
    draw(<Panes container={BOX} />);
    expect(shown()).toEqual(["ext.tree", "ext.list"]);
    act(() => render(null, root));
    expect(shown()).toEqual([]);
    ready.set(false);
    revealPane("ext.tree", false); // its `when` does not hold
    expect(shown()).toEqual([]);
    layout.activeViewContainer.value = "workbench.view.explorer";
  });

  it("show their content, title and actions", () => {
    ready.set(true);
    more.set(true);
    const title = signal<string | undefined>(undefined);
    const isEmpty = signal(false);
    const message = signal<string | undefined>("Careful");
    draw(<Panes container={BOX} />);
    const headers = () => [...root.querySelectorAll(".pane-header h3")].map((h) => h.textContent);
    expect(headers()).toEqual(["Tree", "List"]);
    let filled = { dispose: () => undefined as void };
    act(() => void (filled = setPaneContent("ext.tree", { render: () => <i>rows</i>, title, isEmpty, message, description: signal("(2)") })));
    expect(headers()).toEqual(["Tree (2)", "List"]);
    expect(root.querySelector(".pane-body")!.textContent).toBe("Carefulrows");
    act(() => void ((title.value = "Other"), (message.value = undefined), (isEmpty.value = true)));
    expect(headers()[0]).toBe("Other (2)");
    expect(root.querySelector(".pane-body")!.textContent).toContain("Nothing yet");
    const panes = [...root.querySelectorAll<HTMLElement>(".pane")];
    expect(panes.map((p) => p.classList.contains("expanded"))).toEqual([true, false]);
    // As in VS Code, an open one keeps its header and 120px under it; a folded one is only its header.
    expect(panes.map((p) => p.style.minHeight)).toEqual(["142px", ""]);
    expect(panes[0]!.querySelector(".pane-actions button")?.getAttribute("title")).toBe("Refresh");
    act(() => panes[1]!.querySelector<HTMLElement>(".pane-header")!.click());
    expect(root.querySelectorAll(".pane.expanded")).toHaveLength(2);
    expect(root.querySelectorAll(".sash")).toHaveLength(1);
    // In its own container, the size an extension gives a view counts.
    expect(panes.map((p) => p.style.flexGrow)).toEqual(["1", "3"]);
    // Something goes on in it, for two reasons.
    const work = [paneBusy("ext.tree"), paneBusy("ext.tree")];
    act(() => work[0]!.dispose());
    expect(root.querySelectorAll(".pane-progress")).toHaveLength(1);
    act(() => work[1]!.dispose());
    expect(root.querySelectorAll(".pane-progress")).toHaveLength(0);
    act(() => filled.dispose());
    expect(headers()[0]).toBe("Tree");
  });

  it("can be hidden and brought back, but not all of them", async () => {
    ready.set(true);
    more.set(true);
    draw(<Panes container={BOX} />);
    act(() => void root.querySelector(".pane-header")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    await vi.waitFor(() => expect(native.shown).toHaveLength(3));
    expect(native.shown.map((i) => [i.text, i.checked, i.enabled])).toEqual([["Tree", true, true], ["List", true, true], ["Extra", false, true]]);
    await act(() => executeCommand("ext.list.removeView"));
    expect(isHidden(paneOf("ext.list")!)).toBe(true);
    expect(panesIn(BOX).map((p) => p.id)).toEqual(["ext.tree"]);
    layout.activeViewContainer.value = "workbench.view.explorer";
    await act(() => executeCommand("ext.list.focus"));
    expect(panesIn(BOX).map((p) => p.id)).toEqual(["ext.tree", "ext.list"]);
    expect(layout.activeViewContainer.value).toBe(BOX);
    expect(root.querySelectorAll(".pane.expanded")).toHaveLength(2);
  });

  it("stand beside the app's own", () => {
    const expanded = signal(true);
    draw(<Panes container="workbench.view.explorer" own={[{ id: "own", title: "Files", expanded, body: () => <b>tree</b> }]} />);
    expect([...root.querySelectorAll(".pane-header h3")].map((h) => h.textContent)).toEqual(["Files", "Other Files"]);
    // As in VS Code, it starts as small as it gets: its size counts only in a container of its own extension.
    const panes = () => [...root.querySelectorAll<HTMLElement>(".pane")];
    expect(panes().map((p) => [p.style.flexGrow, p.style.minHeight])).toEqual([["1", "142px"], ["0", "142px"]]);
    act(() => void (expanded.value = false));
    expect(panes()[1]!.style.flexGrow).toBe("1"); // alone open, it fills the height
    act(() => void ((expanded.value = true), setPaneState("ext.files", { size: 300 })));
    expect(panes().map((p) => p.style.flexGrow)).toEqual(["1", "300"]); // as the user left it
    act(() => void (enabled.value = []));
    expect(root.innerHTML).toBe("<b>tree</b>"); // alone again, without a title
    expect(containersIn("panel")).toEqual([]);
    expect(isViewContainer(BOX)).toBe(false);
  });
});

describe("welcome texts", () => {
  it("have a button where a link is alone on its line", () => {
    expect(parseWelcome("Open [a](command:a) or [b](https://b.example \"B\").\n\n[$(add) New](command:new)\r\nplain")).toEqual([
      { text: ["Open ", { label: "a", target: "command:a" }, " or ", { label: "b", target: "https://b.example" }, "."] },
      { button: { label: "$(add) New", target: "command:new" } },
      { text: ["plain"] },
    ]);
  });

  it("run commands with their arguments", () => {
    expect(commandOfLink("command:a.b")).toEqual({ id: "a.b", args: [] });
    expect(commandOfLink("command:a.b?%5B1%2C%22x%22%5D")).toEqual({ id: "a.b", args: [1, "x"] });
    expect(commandOfLink("command:a.b?%7B%22c%22%3A1%7D")).toEqual({ id: "a.b", args: [{ c: 1 }] });
    expect(commandOfLink("command:a.b?oops")).toEqual({ id: "a.b", args: [] });
    expect(commandOfLink("https://a.example")).toBeUndefined();
  });
});

