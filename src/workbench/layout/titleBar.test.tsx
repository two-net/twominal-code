// @vitest-environment happy-dom
// The title bar (SRS WB-1): what it shows, what its buttons do, and what it
// leaves to the system.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const system = vi.hoisted(() => ({ fullScreen: false, resized: () => {}, focused: (_: { payload: boolean }) => {} }));
vi.mock("@tauri-apps/api/window", async (original) => ({
  ...(await original<object>()),
  getCurrentWindow: () => ({
    isFullscreen: async () => system.fullScreen,
    onResized: async (run: () => void) => void (system.resized = run),
    onFocusChanged: async (run: typeof system.focused) => void (system.focused = run),
  }),
}));
const run = vi.hoisted(() => vi.fn());
vi.mock("../commands", async (original) => ({ ...(await original<object>()), executeCommand: run }));
const menu = vi.hoisted(() => vi.fn());
vi.mock("../ui/contextMenu", async (original) => ({ ...(await original<object>()), showContextMenu: menu }));
vi.mock("../keybindings/defaults", async (original) => ({ ...(await original<object>()), keybindingLabel: (id: string) => (id === "workbench.action.quickOpen" ? "⌘P" : undefined) }));

const { setOS } = await import("../../base/os");
const { configuration } = await import("../config/configuration");
const { product } = await import("../product");
const { notificationCenterVisible, Notifications } = await import("../notifications/NotificationToasts");
const { startWindowState } = await import("../window/windowState");
const { layout, titleBarVisible } = await import("./layout");
const { TitleBar } = await import("./TitleBar");

let settings: Record<string, unknown> = {};
const set = (next: Record<string, unknown>) =>
  act(() => {
    settings = next;
    configuration.version.value++;
  });
const root = document.body.appendChild(document.createElement("div"));
const bar = () => root.querySelector<HTMLElement>(".titlebar")!;
const button = (label: string) => root.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
const icon = (label: string) => button(label)!.querySelector(".codicon")!.className;

beforeEach(() => {
  setOS("macos");
  settings = {};
  vi.spyOn(configuration, "get").mockImplementation(((key: string) => settings[key]) as never);
  configuration.version.value++;
  product.target = { kind: "folder", path: "/w/twominal-code", name: "twominal-code" } as never;
  Object.assign(system, { fullScreen: false });
  layout.sideBarVisible.value = true;
  layout.panelVisible.value = layout.auxiliaryBarVisible.value = false;
  act(() => render(h(TitleBar, {}), root));
});
afterEach(() => {
  act(() => render(null, root));
  vi.restoreAllMocks();
  run.mockClear();
  menu.mockClear();
});

describe("the title bar (WB-1)", () => {
  it("has the workspace's name, which opens the search", () => {
    const search = button("Search twominal-code")!;
    expect(search.textContent).toBe("twominal-code");
    expect(search.title).toBe("Search twominal-code (⌘P)\n/w/twominal-code");
    search.click();
    expect(run).toHaveBeenCalledWith("workbench.action.quickOpen");
  });

  it("goes back and forward only where there is something", () => {
    expect([button("Go Back")!.disabled, button("Go Forward")!.disabled]).toEqual([true, true]);
  });

  it("shows which parts of the window are there", () => {
    expect(icon("Toggle Primary Side Bar")).toContain("codicon-layout-sidebar-left");
    expect(icon("Toggle Primary Side Bar")).not.toContain("-off");
    expect(icon("Toggle Panel")).toContain("codicon-layout-panel-off");
    expect(button("Toggle Panel")!.getAttribute("aria-pressed")).toBe("false");
    act(() => void (layout.panelVisible.value = true));
    expect(icon("Toggle Panel")).not.toContain("-off");
    expect(button("Toggle Panel")!.getAttribute("aria-pressed")).toBe("true");
    button("Toggle Panel")!.click();
    expect(run).toHaveBeenCalledWith("workbench.action.togglePanel");
  });

  it("has them where they are, also with the primary side bar at the right", () => {
    const order = () => [...root.querySelectorAll(".titlebar-right [aria-pressed]")].map((one) => one.getAttribute("aria-label"));
    expect(order()).toEqual(["Toggle Primary Side Bar", "Toggle Panel", "Toggle Secondary Side Bar"]);
    set({ "workbench.sideBar.location": "right" });
    expect(order()).toEqual(["Toggle Secondary Side Bar", "Toggle Panel", "Toggle Primary Side Bar"]);
    expect(icon("Toggle Primary Side Bar")).toContain("codicon-layout-sidebar-right");
    expect(icon("Toggle Secondary Side Bar")).toContain("codicon-layout-sidebar-left-off");
  });

  it("leaves out what a setting turns off", () => {
    set({ "workbench.navigationControl.enabled": false, "chat.commandCenter.enabled": false, "workbench.layoutControl.enabled": false });
    expect([...root.querySelectorAll("button")].map((one) => one.getAttribute("aria-label"))).toEqual(["Search twominal-code"]);
    set({ "window.commandCenter": false, "workbench.layoutControl.enabled": false });
    expect(root.querySelector("button")).toBeNull();
    // It is the only title that the window has on macOS.
    expect(bar().textContent).toBe("twominal-code");
  });

  it("goes when it is empty, where the system has a title bar as well", () => {
    const empty = { "window.commandCenter": false, "workbench.layoutControl.enabled": false };
    set(empty);
    expect(titleBarVisible.value).toBe(true);
    // The system is the same for as long as the app runs, so nothing follows it.
    set({});
    setOS("windows");
    set(empty);
    expect(titleBarVisible.value).toBe(false);
    set({ "window.commandCenter": false });
    expect(titleBarVisible.value).toBe(true);
  });

  it("keeps the focus where it is, moves the window, and has a menu of what it shows", () => {
    expect(bar().dataset.tauriDragRegion).toBe("deep");
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button("Toggle Panel")!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    set({ "window.commandCenter": false });
    bar().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    expect(menu.mock.calls[0]![0].map(({ label, checked, enabled }: { label: string; checked: boolean; enabled?: boolean }) => [label, checked, enabled ?? true])).toEqual([
      ["Command Center", false, true],
      ["Navigation Controls", true, false],
      ["Agent Controls", true, false],
      ["Layout Controls", true, true],
    ]);
  });
});

describe("the title bar on macOS", () => {
  const settled = () => act(async () => void (await new Promise((done) => setTimeout(done, 350))));

  it("has room for the system's buttons, except in full screen", async () => {
    startWindowState();
    await settled();
    expect(bar().classList).toContain("with-window-buttons");
    system.fullScreen = true;
    system.resized();
    await settled();
    expect(bar().classList).not.toContain("with-window-buttons");
    // The window has its size before it says that full screen is over.
    system.resized();
    await act(async () => void (await Promise.resolve()));
    system.fullScreen = false;
    await settled();
    expect(bar().classList).toContain("with-window-buttons");
    setOS("linux");
    act(() => system.focused({ payload: false }));
    expect(bar().className).toBe("titlebar inactive");
    act(() => system.focused({ payload: true }));
    expect(bar().className).toBe("titlebar");
  });

  it("is as high at every zoom as these buttons need", () => {
    set({ "window.zoomLevel": 1 });
    expect(Number(bar().style.getPropertyValue("zoom") || bar().getAttribute("style")!.match(/zoom: ([\d.]+)/)?.[1])).toBeCloseTo(1 / 1.2);
    setOS("windows");
    set({ "window.zoomLevel": 2 });
    expect(bar().getAttribute("style")).not.toContain("zoom");
  });

  it("is the only banner of the window, also beside the list of notifications", () => {
    notificationCenterVisible.value = true;
    act(() => render([h(TitleBar, {}), h(Notifications, {})], root));
    expect(root.querySelector(".notifications-center")).not.toBeNull();
    // A header in one of these is about that part only.
    const banners = [...root.querySelectorAll("header, [role=banner]")].filter((one) => !one.closest("article, aside, main, nav, section"));
    expect(banners).toEqual([bar()]);
    notificationCenterVisible.value = false;
  });
});
