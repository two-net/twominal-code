// @vitest-environment happy-dom
// What reaches everything without a mouse (SRS WB-12): lists, menus, hovers,
// sizes and notifications by key, with the real key table and dispatcher.
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ popup: vi.fn(async (_at?: { x: number; y: number }) => undefined) }));
vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: async () => ({ popup: native.popup, close: async () => undefined }) } }));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), invoke: async () => undefined }));
Object.defineProperty(navigator, "clipboard", { value: undefined });
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => undefined, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } } });

const { setOS } = await import("../../base/os");
setOS("macos");
const { startServices } = await import("../services");
const { monacoNotificationBridge, notificationList, notifications } = await import("../notifications/notifications");
startServices({ notificationService: monacoNotificationBridge });
const { executeCommand, registerCommand } = await import("../commands");
const { startGlobalContextKeys } = await import("../context");
const { startMenus, paletteCommands } = await import("../menus");
const { startFocusKeys } = await import("../views/focus");
const { registerDefaultKeybindings } = await import("../keybindings/defaults");
const { default: table } = await import("../keybindings/defaultKeybindings.json");
const { startKeyboardDispatcher } = await import("../keybindings/dispatcher");
const { startCommandsQuickAccess } = await import("../quickinput/commandsQuickAccess");
const { contextBeforeQuickInput, hideQuickInput, quickInput } = await import("../quickinput/quickinput");
const { startNotifications } = await import("../notifications/notificationsContribution");
const { notificationCenterVisible, Notifications } = await import("../notifications/NotificationToasts");
const { Sash } = await import("../layout/Sash");
const { startLayout } = await import("../layout/layoutContribution");
const { showContextMenu, startContextMenus } = await import("./contextMenu");
const { hover, HoverLayer, startHovers } = await import("./hover");
const { startListCommands } = await import("./listCommands");
const { drawnRows, moveBetweenRows } = await import("./rowKeys");
const { rowKind, startRowKinds } = await import("./rowKind");
const { Tree } = await import("./Tree");
const { TreeModel } = await import("./treeModel");

startGlobalContextKeys();
startMenus();
startFocusKeys();
startListCommands();
startRowKinds();
startContextMenus();
startHovers();
startCommandsQuickAccess();
startLayout();
startNotifications();
registerDefaultKeybindings(table);
startKeyboardDispatcher();

let root: HTMLElement;
const draw = (what: preact.ComponentChildren) => act(() => render(what, root));
/** Presses a key where the focus is. Monaco reads the number of it. */
const CODES: Record<string, number> = { Enter: 13, Escape: 27, " ": 32, ArrowUp: 38, ArrowDown: 40, F10: 121, Backspace: 8, k: 75, i: 73, a: 65 };
const press = (key: string, more: KeyboardEventInit = {}) =>
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, code: key, keyCode: CODES[key], bubbles: true, cancelable: true, ...more })));
const frame = () => act(async () => void (await new Promise((done) => setTimeout(done, 30))));

beforeEach(() => {
  root = document.body.appendChild(document.createElement("div"));
  native.popup.mockClear();
});
afterEach(() => {
  hideQuickInput();
  act(() => render(null, root));
  root.remove();
});

describe("commands about a row", () => {
  const things = rowKind<string>("thingFocused");
  const took = vi.fn();
  registerCommand({ id: "test.copyThing", title: "Copy Thing", precondition: "thingFocused", run: things.on(took) });
  const offered = () => paletteCommands(contextBeforeQuickInput()).some(({ id }) => id === "test.copyThing");

  it("take the one with the focus, or the one that a menu names", async () => {
    draw(
      <>
        <div id="first" tabIndex={0} ref={things.row("first")}>
          <button id="inside" />
        </div>
        <input id="elsewhere" />
      </>,
    );
    const go = async (id: string) => (act(() => document.getElementById(id)!.focus()), await frame());
    took.mockClear();
    await go("elsewhere");
    expect(offered()).toBe(false);
    await executeCommand("test.copyThing");
    expect(took).not.toHaveBeenCalled();
    await go("first");
    expect(offered()).toBe(true);
    await executeCommand("test.copyThing");
    expect(took).toHaveBeenLastCalledWith("first");
    await executeCommand("test.copyThing", "second");
    expect(took).toHaveBeenLastCalledWith("second");
    // A button of the row is in the row.
    await go("inside");
    expect(things.focused()).toBe("first");
  });

  it("are in the palette while the row had the focus, and run on it", async () => {
    draw(
      <>
        <div id="first" tabIndex={0} ref={things.row("first")} />
        <input id="box" />
      </>,
    );
    act(() => document.getElementById("first")!.focus());
    await frame();
    took.mockClear();
    void act(() => void quickInput.show(">Copy Thing"));
    // Its box takes the focus.
    act(() => document.getElementById("box")!.focus());
    await frame();
    expect(things.focused()).toBeUndefined();
    expect(offered()).toBe(true);
    await act(() => executeCommand("workbench.action.acceptSelectedQuickOpenItem"));
    await frame();
    expect(took).toHaveBeenCalledWith("first");
  });
});

describe("the keys of lists", () => {
  const took = vi.fn();
  const list = (
    <div data-vim-keys onKeyDown={(e) => (took(e.key), moveBetweenRows(e, ".row"))}>
      <div class="row" id="one" tabIndex={0} />
      <div class="row" id="two" tabIndex={0}>
        <button id="button" />
      </div>
    </div>
  );
  beforeEach(() => {
    took.mockClear();
    draw(list);
    document.getElementById("one")!.focus();
  });

  it("arrive once, although a command has them", () => {
    press("ArrowDown");
    expect(took.mock.calls).toEqual([["ArrowDown"]]);
    expect(document.activeElement?.id).toBe("two");
  });

  it("are pressed by commands, whatever their key is", async () => {
    await executeCommand("list.focusLast");
    expect(document.activeElement?.id).toBe("two");
    await executeCommand("list.focusAnyUp");
    expect(document.activeElement?.id).toBe("one");
  });

  it("are left to the buttons in the rows", async () => {
    document.getElementById("button")!.focus();
    press("Enter");
    // It went up from the button, and the list got no other.
    expect(took.mock.calls).toEqual([["Enter"]]);
    await executeCommand("list.focusFirst");
    expect(document.activeElement?.id).toBe("button");
  });
});

describe("a tree", () => {
  const model = new TreeModel<string>({ children: async (inside) => (inside ? [] : ["a", "b", "c"]), idOf: (id) => id, stateOf: () => "leaf" });

  it("keeps the selection while the focus moves, and adds to it", async () => {
    await act(async () => void (await model.load(undefined)));
    draw(<Tree model={model} label="Letters" many row={(node) => ({ label: node.id, text: node.id })} />);
    const ids = () => model.selection.value.map((node) => node.id);
    (root.querySelector(".tree") as HTMLElement).focus();
    press("ArrowDown");
    const start = ids();
    press("ArrowDown", { altKey: true });
    expect(ids()).toEqual(start);
    press("Enter", { metaKey: true, shiftKey: true });
    expect(ids()).toHaveLength(2);
  });
});

it("draws the row with the focus, wherever the list is", () => {
  const rows = ["a", "b", "c", "d"];
  expect(drawnRows(rows, 0, 2, 3)).toEqual([[0, "a"], [1, "b"], [3, "d"]]);
  expect(drawnRows(rows, 0, 2, 1)).toEqual([[0, "a"], [1, "b"]]);
  expect(drawnRows(rows, 0, 2, -1)).toEqual([[0, "a"], [1, "b"]]);
});

describe("a context menu", () => {
  const box = { left: 10, top: 20, right: 110, bottom: 42, width: 100, height: 22 } as DOMRect;
  const asked = vi.fn();

  it("opens at the row that the list means, not at the pointer", async () => {
    asked.mockClear();
    draw(
      <div id="list" tabIndex={0} aria-activedescendant="row">
        <div id="row" onContextMenu={() => (asked(), void showContextMenu([{ label: "One", choice: () => undefined }]))}>
          <span />
        </div>
      </div>,
    );
    document.getElementById("row")!.getBoundingClientRect = () => box;
    document.getElementById("list")!.getBoundingClientRect = () => ({ ...box, bottom: 400 }) as DOMRect;
    document.getElementById("list")!.focus();
    press("F10", { shiftKey: true });
    await frame();
    expect(asked).toHaveBeenCalledOnce();
    expect(native.popup.mock.calls[0]![0]).toMatchObject({ x: 10, y: 42 });
  });

  it("opens at the pointer after a click", async () => {
    draw(<button id="button" onClick={() => void showContextMenu([{ label: "One", choice: () => undefined }])} />);
    const button = document.getElementById("button")!;
    button.getBoundingClientRect = () => box;
    button.focus();
    button.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    button.click();
    await frame();
    expect(native.popup).toHaveBeenCalledWith(undefined);
  });
});

describe("what is told about something", () => {
  it("is shown by a command, has the focus, and gives it back", async () => {
    draw(
      <>
        <button id="thing" {...hover(() => "About it")} />
        <button id="plain" title="Plain" />
        <HoverLayer />
      </>,
    );
    for (const [id, text] of [["thing", "About it"], ["plain", "Plain"]] as const) {
      document.getElementById(id)!.focus();
      await act(() => executeCommand("workbench.action.showHover"));
      await frame();
      const shown = root.querySelector(".hover-box")!;
      expect(shown.textContent).toBe(text);
      expect(document.activeElement).toBe(shown);
      press("ArrowDown");
      expect(root.querySelector(".hover-box")).not.toBeNull();
      press("Escape");
      expect(root.querySelector(".hover-box")).toBeNull();
      expect(document.activeElement?.id).toBe(id);
    }
  });
});

describe("sizes", () => {
  it("change at the divider next to what has the focus", async () => {
    const [first, second] = [vi.fn(), vi.fn()];
    const nothing = () => undefined;
    draw(
      <div data-part="panel">
        <div>
          <button id="a" />
        </div>
        <Sash orientation="vertical" onDragStart={nothing} onDrag={first} />
        <div>
          <button id="b" />
        </div>
        <section>
          <Sash orientation="horizontal" onDragStart={nothing} onDrag={second} />
          <button id="c" />
        </section>
      </div>,
    );
    document.getElementById("a")!.focus();
    await executeCommand("workbench.action.increaseViewWidth");
    expect(first).toHaveBeenLastCalledWith(48);
    document.getElementById("b")!.focus();
    await executeCommand("workbench.action.increaseViewWidth");
    expect(first).toHaveBeenLastCalledWith(-48);
    expect(second).not.toHaveBeenCalled();
    await executeCommand("workbench.action.decreaseViewHeight");
    expect(second).toHaveBeenLastCalledWith(-48);
    document.getElementById("c")!.focus();
    await executeCommand("workbench.action.decreaseViewHeight");
    expect(second).toHaveBeenLastCalledWith(48);
  });
});

describe("the command palette", () => {
  it("lists commands about the place where the focus was", () => {
    const command = registerCommand({ id: "test.onRow", title: "On Row", precondition: "listFocus", run: () => undefined });
    draw(
      <>
        <div data-vim-keys>
          <div id="row" tabIndex={0} />
        </div>
        <input id="box" />
      </>,
    );
    document.getElementById("row")!.focus();
    quickInput.show(">");
    document.getElementById("box")!.focus();
    const listed = (context?: Readonly<Record<string, unknown>>) => paletteCommands(context).some(({ id }) => id === "test.onRow");
    expect(listed()).toBe(false);
    expect(listed(contextBeforeQuickInput())).toBe(true);
    hideQuickInput();
    expect(contextBeforeQuickInput()).toEqual({});
    command.dispose();
  });
});

describe("notifications", () => {
  beforeEach(() => void (notificationList.value = []));

  it("are gone to, cleared one after another, and left", async () => {
    draw(
      <>
        <button id="before" />
        <Notifications />
      </>,
    );
    document.getElementById("before")!.focus();
    act(() => ["One", "Two"].forEach((text) => notifications.info(text)));
    await act(() => executeCommand("notifications.showList"));
    await frame();
    expect(document.activeElement?.textContent).toContain("Two");
    press("ArrowDown");
    expect(document.activeElement?.textContent).toContain("One");
    press("Backspace", { metaKey: true });
    await frame();
    expect(notificationList.value.map(({ message }) => message)).toEqual(["Two"]);
    expect(document.activeElement?.textContent).toContain("Two");
    press("Escape");
    expect(notificationCenterVisible.value).toBe(false);
    expect(document.activeElement?.id).toBe("before");
  });

  it("have their first action run by a command", async () => {
    const run = vi.fn();
    draw(<Notifications />);
    act(() => void notifications.info("Ask", { actions: [{ label: "Yes", run }, { label: "No", run: () => undefined }] }));
    await act(() => executeCommand("notification.acceptPrimaryAction"));
    expect(run).toHaveBeenCalledOnce();
    expect(notificationList.value).toEqual([]);
  });
});
