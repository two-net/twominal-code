// @vitest-environment happy-dom
// What reaches everything without a mouse (SRS ACC-1): lists, menus, hovers,
// sizes and notifications by key, with the real key table and dispatcher.
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ made: vi.fn((_items: { text?: string }[]) => undefined), popup: vi.fn(async (_at?: { x: number; y: number }) => undefined), window: {} as Record<string, unknown> }));
vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: async ({ items }: { items: { text?: string }[] }) => (native.made(items), { popup: native.popup, close: async () => undefined }) } }));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), invoke: async (command: string) => native.window[command] }));
Object.defineProperty(navigator, "clipboard", { value: undefined });
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (command: string) => native.window[command], metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } } });

const { setOS } = await import("../../base/os");
setOS("macos");
const { startServices } = await import("../services");
const { monacoNotificationBridge, notificationList, notifications } = await import("../notifications/notifications");
startServices({ notificationService: monacoNotificationBridge });
const { executeCommand, registerCommand } = await import("../commands");
const { isEditable, startGlobalContextKeys } = await import("../context");
const { monacoPaletteCommands, startMenus, paletteCommands } = await import("../menus");
const { startFocusKeys } = await import("../views/focus");
const { registerDefaultKeybindings } = await import("../keybindings/defaults");
const { default: table } = await import("../keybindings/defaultKeybindings.json");
const { StandaloneServices } = await import("monaco-editor/editor/standalone/browser/standaloneServices");
const { IHoverService } = await import("monaco-editor/platform/hover/browser/hover");
const { startKeyboardDispatcher } = await import("../keybindings/dispatcher");
const { startCommandsQuickAccess } = await import("../quickinput/commandsQuickAccess");
const { contextBeforeQuickInput, hideQuickInput, quickInput } = await import("../quickinput/quickinput");
const { startNotifications } = await import("../notifications/notificationsContribution");
const { notificationCenterVisible, Notifications } = await import("../notifications/NotificationToasts");
const { Sash } = await import("../layout/Sash");
const { focusIn } = await import("../views/views");
const { layout } = await import("../layout/layout");
const { registerPane, revealPane, setPaneContent } = await import("../views/paneRegistry");
const { startLayout } = await import("../layout/layoutContribution");
const { registerSettings } = await import("../config/schema");
const { SettingsEditor, settingsQuery } = await import("../preferences/SettingsEditor");
const { showContextMenu, startContextMenus } = await import("./contextMenu");
const { hover, HoverLayer, startHovers } = await import("./hover");
const { startListCommands } = await import("./listCommands");
const { startKeepFocus } = await import("./keepFocus");
const { drawnRows, moveBetweenRows, startRowFocus } = await import("./rowKeys");
const { moveBetweenTabs } = await import("./tabStrip");
const { ThreadBox } = await import("../comments/parts");
const { commandTitles } = await import("../keybindings/keybindingsEditorModel");
const { rowKind, startRowKinds } = await import("./rowKind");
const { Tree } = await import("./Tree");
const { TreeModel } = await import("./treeModel");

startGlobalContextKeys();
startMenus();
startFocusKeys();
startListCommands();
startRowKinds();
startRowFocus();
startKeepFocus();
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
// keepFocus.ts looks a moment after the last key, and needs the window for that.
afterAll(() => new Promise<void>((done) => setTimeout(done, 80)));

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

it("takes an editor for text on Windows, too, where its element is no field", () => {
  const element = document.createElement("div");
  expect(isEditable(element)).toBe(false);
  expect(isEditable(Object.assign(element, { editContext: {} }))).toBe(true);
  expect(isEditable(Object.assign(element, { editContext: null }))).toBe(false);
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
    // It counts from the top of the window, which can have something above the page.
    native.window = { "plugin:window|inner_size": { width: 2048, height: (innerHeight + 32) * 2 }, "plugin:window|scale_factor": 2 };
    press("F10", { shiftKey: true });
    await frame();
    expect(native.popup.mock.calls[1]![0]).toMatchObject({ x: 10, y: 42 + 32 });
    native.window = {};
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

  it("of a text field is the workbench's, where nothing else has one, and nothing else gets it", async () => {
    const own = vi.fn((e: MouseEvent) => e.preventDefault());
    draw(
      <>
        <input id="field" />
        <input id="check" type="checkbox" />
        <input id="owned" onContextMenu={own} />
      </>,
    );
    const right = (id: string) => {
      const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
      document.getElementById(id)!.dispatchEvent(e);
      return e;
    };
    native.made.mockClear();
    expect(right("field").defaultPrevented).toBe(true);
    await frame();
    expect(document.activeElement?.id).toBe("field");
    expect(native.made.mock.calls.map(([items]) => items.map((item) => item.text ?? "-"))).toEqual([["Undo", "Redo", "-", "Cut", "Copy", "Paste", "-", "Select All"]]);
    // A checkbox takes no text, and a field with a menu of its own opens that.
    expect(right("check").defaultPrevented).toBe(false);
    right("owned");
    await frame();
    expect(own).toHaveBeenCalledOnce();
    expect(native.made).toHaveBeenCalledOnce();
  });
});

describe("what is told about something", () => {
  it("is shown by our command, not by the one of the same name that Monaco makes with its first hover", async () => {
    StandaloneServices.get(IHoverService).hideHover();
    draw(
      <>
        <button id="thing" title="About it" />
        <HoverLayer />
      </>,
    );
    document.getElementById("thing")!.focus();
    await act(() => executeCommand("workbench.action.showHover"));
    expect(root.querySelector(".hover-box")?.textContent).toBe("About it");
    press("Escape");
  });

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

describe("a row that goes while it has the focus", () => {
  const Rows = ({ of }: { of: string[] }) => (
    <div data-vim-keys role="tree">
      {of.map((id) => (
        <div key={id} id={id} role="treeitem" tabIndex={0}>
          <button id={`${id}-button`} />
        </div>
      ))}
    </div>
  );
  const at = () => document.activeElement?.id;
  const goTo = (id: string) => act(() => document.getElementById(id)!.focus());

  it("gives the focus to its neighbour, also from a button in it", async () => {
    draw(<Rows of={["a", "b", "c"]} />);
    goTo("b-button");
    // A new row comes before it in the same step, as for a file that is staged.
    draw(<Rows of={["new", "a", "c"]} />);
    await frame();
    expect(at()).toBe("c");
    draw(<Rows of={["new", "a"]} />);
    await frame();
    expect(at()).toBe("a");
  });

  it("takes it from nobody else", async () => {
    draw(
      <>
        <Rows of={["a", "b"]} />
        <input id="box" />
      </>,
    );
    goTo("a");
    goTo("box");
    draw(
      <>
        <Rows of={["b"]} />
        <input id="box" />
      </>,
    );
    await frame();
    expect(at()).toBe("box");
  });
});

describe("Tab", () => {
  const stops = () => [...root.querySelectorAll<HTMLElement>("[role=treeitem]")].filter(({ tabIndex }) => tabIndex === 0).map(({ id }) => id);
  const Rows = ({ of }: { of: string[] }) => (
    <div data-vim-keys role="tree">
      {of.map((id) => (
        <div key={id} id={id} role="treeitem" tabIndex={0} />
      ))}
    </div>
  );

  it("stops once in a list: where the focus was last", async () => {
    draw(
      <>
        <Rows of={["a", "b", "c"]} />
        <input id="box" />
      </>,
    );
    act(() => document.getElementById("b")!.focus());
    expect(stops()).toEqual(["b"]);
    // Also when that row goes, or others come, while the focus is elsewhere.
    act(() => document.getElementById("box")!.focus());
    draw(
      <>
        <Rows of={["a", "c", "d"]} />
        <input id="box" />
      </>,
    );
    await frame();
    expect(stops()).toEqual(["a"]);
  });

  it("stops once in a row of tabs, and the arrows go on from there", () => {
    const opened = vi.fn();
    draw(
      <div role="tablist" onKeyDown={moveBetweenTabs}>
        {["one", "two", "three"].map((id) => (
          <button key={id} id={id} role="tab" tabIndex={id === "two" ? 0 : -1} onClick={() => opened(id)} />
        ))}
      </div>,
    );
    document.getElementById("two")!.focus();
    const after = (key: string) => (press(key), document.activeElement?.id);
    expect([after("ArrowRight"), after("ArrowRight"), after("ArrowLeft"), after("Home"), after("End")]).toEqual(["three", "one", "three", "one", "three"]);
    expect(opened).not.toHaveBeenCalled();
  });

  it("stops once in the categories of the settings, also while one searches", () => {
    registerSettings(["One", "One › Two", "Three"].map((category, i) => ({ key: `test.${i}`, type: "boolean", default: false, description: "", category })));
    draw(<SettingsEditor />);
    const categories = () => [...document.querySelectorAll<HTMLElement>(".settings-toc-item")];
    const stops = () => categories().filter(({ tabIndex }) => tabIndex === 0);
    const last = categories().length - 1;
    expect(last).toBeGreaterThan(1);
    expect(stops()).toEqual([categories()[0]]);
    stops()[0]!.focus();
    press("ArrowDown");
    expect(document.activeElement).toBe(categories()[1]);

    act(() => categories()[last]!.click());
    expect(stops()).toEqual([categories()[last]]);
    // The one that was chosen may not be among those that are found.
    act(() => void (settingsQuery.value = "@id:test.1"));
    expect(categories().map((one) => one.tabIndex)).toEqual([0, -1]);
    act(() => void (settingsQuery.value = ""));
  });
});

describe("what had the focus and goes", () => {
  const toEditor = vi.fn();
  const at = () => document.activeElement?.id;
  const goTo = (id: string) => act(() => document.getElementById(id)!.focus());
  /** Longer than others have to find a better place. */
  const later = () => act(async () => void (await new Promise((done) => setTimeout(done, 80))));
  beforeEach(() => {
    toEditor.mockClear();
    registerCommand({ id: "workbench.action.focusActiveEditorGroup", title: "Focus the Editor", run: toEditor });
  });

  it("is a part that is hidden: then it is in the editor", () => {
    draw(
      <>
        <div data-part="sidebar">
          <button id="in-side-bar" />
        </div>
        <div data-part="panel">
          <button id="in-panel" />
        </div>
      </>,
    );
    act(() => void ((layout.sideBarVisible.value = true), (layout.panelVisible.value = true)));
    goTo("in-panel");
    act(() => void (layout.sideBarVisible.value = false));
    expect(toEditor).not.toHaveBeenCalled();
    act(() => void (layout.panelVisible.value = false));
    expect(toEditor).toHaveBeenCalledOnce();
  });

  it("leaves it to what is nearby", async () => {
    const Page = ({ answered, open = true }: { answered: boolean; open?: boolean }) => (
      <div data-part="sidebar">
        <button id="elsewhere" />
        {open && (
          <section>
            <p>{answered ? "Done" : <button id="answer" />}</p>
            <button id="next" />
          </section>
        )}
      </div>
    );
    draw(<Page answered={false} />);
    goTo("answer");
    draw(<Page answered />);
    press("Enter");
    expect(at()).toBe("next");
    // It can also go while no key is pressed, and with all that is around it.
    act(() => document.getElementById("next")!.click());
    draw(<Page answered open={false} />);
    await later();
    expect(at()).toBe("elsewhere");
    expect(toEditor).not.toHaveBeenCalled();
  });

  it("can also be a button that can do nothing any more", async () => {
    const Page = ({ done }: { done: boolean }) => (
      <form>
        <textarea id="message" />
        <button id="send" type="button" disabled={done} />
      </form>
    );
    draw(<Page done={false} />);
    goTo("send");
    draw(<Page done />);
    press("a");
    expect(at()).toBe("message");
  });

  it("leaves it to the editor if nothing else is there, and to the user if they went elsewhere", async () => {
    draw(<button id="alone" />);
    goTo("alone");
    act(() => (document.activeElement as HTMLElement).blur());
    document.body.click();
    await later();
    expect(toEditor).not.toHaveBeenCalled();
    goTo("alone");
    draw(null);
    document.body.click();
    await later();
    expect(toEditor).toHaveBeenCalledOnce();
  });
});

it("the box for an answer stays when it has the focus", async () => {
  const { signal } = await import("@preact/signals");
  const thread = {
    info: signal({ comments: [{ id: 1, author: { name: "Ada" }, body: "Why?", reactions: [] }], canReply: true, resolved: false }),
    controller: {},
    answer: signal(""),
    context: () => ({}),
    args: { thread: () => undefined, reply: () => undefined, comment: () => undefined },
  } as unknown as Parameters<typeof ThreadBox>[0]["thread"];
  const begun = signal<typeof thread | undefined>(thread);
  const nothing = () => undefined;
  draw(<ThreadBox thread={thread} begun={begun} onWrite={nothing} onLeave={nothing} onClose={nothing} />);
  await frame();
  await frame();
  expect(begun.value).toBeUndefined();
  expect(document.activeElement).toBe(root.querySelector("textarea"));
});

describe("going to a part", () => {
  it("finds what takes the focus, the content before the title", () => {
    draw(
      <div id="part">
        <button id="nothing-to-do" disabled />
        <button id="title" />
        <div class="panel-content">
          <div id="log" tabIndex={0} />
          <textarea id="input" data-autofocus disabled />
        </div>
      </div>,
    );
    const [part, input, log] = ["part", "input", "log"].map((id) => document.getElementById(id)!) as [HTMLElement, HTMLTextAreaElement, HTMLElement];
    const goes = () => [focusIn(part), document.activeElement?.id];
    expect(goes()).toEqual([true, "log"]);
    input.disabled = false;
    expect(goes()).toEqual([true, "input"]);
    input.disabled = true;
    log.remove();
    expect(goes()).toEqual([true, "title"]);
    document.getElementById("title")!.remove();
    expect(goes()[0]).toBe(false);
  });
});

describe("going to a view", () => {
  it("also works when the view was drawn anew and does not know it yet", async () => {
    registerPane({ id: "test.pane", container: "test", name: "Test" });
    const content = vi.fn();
    const filled = setPaneContent("test.pane", { render: () => null, focus: content });
    draw(
      <section data-pane="test.pane">
        <div class="pane-header" tabIndex={0} />
        <div class="pane-body">
          <button id="rows" />
          <button id="other" />
        </div>
      </section>,
    );
    revealPane("test.pane");
    await frame();
    expect(content).toHaveBeenCalled();
    expect(document.activeElement?.id).toBe("rows");
    // What the view says comes first.
    content.mockImplementation(() => document.getElementById("other")!.focus());
    revealPane("test.pane");
    await frame();
    expect(document.activeElement?.id).toBe("other");
    filled.dispose();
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
  it("has the commands that Monaco names only in its own", () => {
    const listed = monacoPaletteCommands();
    const labels = listed.map(({ label }) => label);
    expect(labels).toEqual(expect.arrayContaining(["Undo", "Redo", "Select All", "Cut", "Copy", "Paste"]));
    // Those about a language are there where it has them.
    expect(labels).not.toContain("Go to Definition");
    expect(monacoPaletteCommands({ editorHasDefinitionProvider: true }).map(({ id }) => id)).toContain("editor.action.revealDefinition");
    expect(commandTitles().get("editor.action.revealDefinition")).toBe("Go to Definition");
  });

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
