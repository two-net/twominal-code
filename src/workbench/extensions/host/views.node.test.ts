// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// The views that extensions fill (SRS EXT-6), drawn in a side bar: what the
// real host says is in them, and what the extension hears of the user.

import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { installedIn, RUNNER, startTestWindow, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { layout } from "../../layout/layout";
import { paneOf, shownPanes } from "../../views/paneRegistry";
import { openViewContainer, registerViewContainer } from "../../views/views";

const native = vi.hoisted(() => ({ shown: [] as { text?: string; action?: () => void }[] }));
vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: async ({ items }: { items: never[] }) => ((native.shown = items), { popup: async () => undefined, close: async () => undefined }) } }));

const BOX = "workbench.view.extension.box";
let home: string;
let folder: string;
let opened: TestWindow;

const ext = async <T = unknown>(body: string, args: object = {}): Promise<T> => JSON.parse((await opened.run("run", `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder, ...args })) as string) as T;
const rows = () => [...opened.sideBar.querySelectorAll<HTMLElement>(".tree-row")].sort((a, b) => parseInt(a.style.top) - parseInt(b.style.top));
const texts = () => rows().map((row) => `${" ".repeat(Number(row.getAttribute("aria-level")) - 1)}${row.querySelector(".tree-label")!.textContent}`);
const row = (text: string) => rows().find((one) => one.querySelector(".tree-label")!.textContent!.startsWith(text))!;
const tree = () => opened.sideBar.querySelector<HTMLElement>(".tree")!;
const press = (key: string, more: KeyboardEventInit = {}) => tree().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more }));
const shows = (...expected: string[]) => vi.waitFor(() => expect(texts()).toEqual(expected));
const seen = <T = unknown[]>() => ext<T>("return seen.splice(0)");

/** A tree from a table, whose items are made anew each time it is asked. */
const TABLE = `
  kept.table = { "": ["a", "b"], a: ["a1", "a2"], a1: ["deep"] };
  kept.changed = new vscode.EventEmitter();
  kept.more = {};
  kept.provider = {
    onDidChangeTreeData: kept.changed.event,
    getChildren: (one) => (kept.table[one?.name ?? ""] ?? []).map((name) => (kept.all ??= {})[name] ??= { name }),
    getTreeItem: ({ name }) => Object.assign(new vscode.TreeItem(name, kept.table[name] ? vscode.TreeItemCollapsibleState.Collapsed : 0), kept.more[name]),
    getParent: ({ name }) => { const found = Object.keys(kept.table).find((one) => kept.table[one].includes(name)); return found ? (kept.all ??= {})[found] ??= { name: found } : undefined; },
  };`;
/** Makes the view, and shows it. */
async function open(options = "", more = "") {
  await ext(`${TABLE} ${more} kept.view?.dispose(); kept.view = vscode.window.createTreeView("box.tree", { treeDataProvider: kept.provider, ${options} });`);
  openViewContainer(BOX, false);
  await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0));
  await ext("seen.length = 0");
}

beforeAll(async () => {
  registerViewContainer({ id: "workbench.view.explorer", title: "Explorer", icon: "files", order: 0, render: () => null });
  home = await realpath(await mkdtemp(join(tmpdir(), "twominal-views-")));
  folder = join(home, "project");
  await writeFiles(folder, { "src/one.ts": "", "two.ts": "" });
  const manifest = {
    activationEvents: ["*"],
    contributes: {
      viewsContainers: { activitybar: [{ id: "box", title: "Box", icon: "box.svg" }] },
      views: { box: [{ id: "box.tree", name: "Tree" }] },
      viewsWelcome: [{ view: "box.tree", contents: "Nothing here." }],
      commands: [
        { command: "box.inline", title: "Inline", icon: "$(add)" },
        { command: "box.menu", title: "Menu" },
      ],
      menus: {
        "view/item/context": [
          { command: "box.inline", when: "view == box.tree && viewItem == fancy", group: "inline" },
          { command: "box.menu", when: "view == box.tree" },
        ],
      },
    },
  };
  const { path } = await makeExtension(join(home, "extensions"), "views", { manifest, files: { "extension.js": RUNNER, "box.svg": "<svg/>" } });
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(path)], launch: launchHost });
  await vi.waitFor(async () => expect(await ext("return 1")).toBe(1), { timeout: 20_000, interval: 100 });
  await ext(`for (const id of ["box.inline", "box.menu"]) vscode.commands.registerCommand(id, (one, all) => seen.push([id, one?.name, all?.map((each) => each.name)]));`);
}, 40_000);
afterAll(async () => {
  await opened.dispose();
  await rm(home, { recursive: true, force: true });
});
beforeEach(() => {
  layout.activeViewContainer.value = "workbench.view.explorer";
  native.shown = [];
});

describe("trees of extensions", () => {
  it("are read as they are opened", async () => {
    await open("", `kept.calls = []; const { getChildren } = kept.provider; kept.provider.getChildren = (one) => (kept.calls.push(one?.name ?? ""), getChildren(one));`);
    await shows("a", "b");
    expect(await ext("return kept.calls")).toEqual([""]);
    await ext("kept.view.onDidExpandElement(({ element }) => seen.push(['open', element.name])); kept.view.onDidCollapseElement(({ element }) => seen.push(['fold', element.name])); kept.view.onDidChangeSelection(({ selection }) => seen.push(selection.map(({ name }) => name)));");
    row("a").click();
    await shows("a", " a1", " a2", "b");
    press("ArrowDown");
    press("ArrowRight");
    await shows("a", " a1", "  deep", " a2", "b");
    press("ArrowLeft");
    await shows("a", " a1", " a2", "b");
    press("b");
    await vi.waitFor(async () => expect(await ext("return kept.view.selection.map(({ name }) => name)")).toEqual(["b"]));
    expect(await seen()).toEqual([["a"], ["open", "a"], ["a1"], ["open", "a1"], ["fold", "a1"], ["b"]]);
  });

  it("change when their extension says so, and stay open", async () => {
    await open();
    row("a").click();
    await shows("a", " a1", " a2", "b");
    await ext(`kept.table.a = ["a2", "a3"]; kept.more.b = { description: "new" }; kept.changed.fire([kept.all.a, kept.all.b]);`);
    await shows("a", " a2", " a3", "bnew");
    // All other objects, with the same names.
    await ext(`kept.all = {}; kept.table[""] = ["b", "a", "c"]; kept.changed.fire();`);
    await shows("bnew", "a", " a2", " a3", "c");
    await ext(`kept.table = { "": [] }; kept.changed.fire(undefined);`);
    await vi.waitFor(() => expect(opened.sideBar.textContent).toContain("Nothing here."));
    expect(rows()).toEqual([]);
  });

  it("look as their items say", async () => {
    const more = `kept.more = {
      a: { label: { label: "marked", highlights: [[0, 4]] }, iconPath: new vscode.ThemeIcon("beaker", new vscode.ThemeColor("errorForeground")), tooltip: new vscode.MarkdownString("**Told**"), accessibilityInformation: { label: "Said" } },
      b: { label: undefined, resourceUri: vscode.Uri.file(args.folder + "/src/one.ts"), description: true, command: { command: "box.menu", title: "", arguments: [{ name: "own" }] } },
    };`;
    await open("showCollapseAll: true", more);
    await shows("marked", "one.tssrc");
    expect(row("marked").querySelector("mark")!.textContent).toBe("mark");
    expect(row("marked").querySelector(".codicon-beaker")).toBeTruthy();
    expect(row("marked").getAttribute("aria-label")).toBe("Said");
    row("one.ts").click();
    await vi.waitFor(async () => expect(await seen()).toEqual([["box.menu", "own", null]]));
    row("marked").dispatchEvent(new MouseEvent("mouseenter"));
    await vi.waitFor(() => expect(document.querySelector(".hover-box strong")?.textContent).toBe("Told"), { timeout: 3000 });
    row("marked").dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector(".hover-box")).toBeNull());
    expect(opened.sideBar.querySelector('button[title="Collapse All"]')).toBeTruthy();
    await ext(`Object.assign(kept.view, { title: "Other", description: "(3)", message: "Mind this", badge: { value: 3, tooltip: "three" } });`);
    await vi.waitFor(() => expect(opened.sideBar.querySelector(".part-title")!.textContent).toContain("Box: Other"));
    expect(opened.sideBar.querySelector(".pane-message")!.textContent).toBe("Mind this");
  });

  it("add tooltips and commands late", async () => {
    await open("", `kept.provider.resolveTreeItem = (item, { name }) => (seen.push("resolve " + name), Object.assign(item, { tooltip: "late " + name, command: { command: "box.menu", title: "", arguments: [{ name }] } }));`);
    row("b").dispatchEvent(new MouseEvent("mouseenter"));
    await vi.waitFor(() => expect(document.querySelector(".hover-box")?.textContent).toBe("late b"), { timeout: 3000 });
    row("b").click();
    await vi.waitFor(async () => expect(await ext("return seen")).toEqual(["resolve b", ["box.menu", "b", null]]));
  });

  it("give commands of their menus the very items", async () => {
    await open("canSelectMany: true", `kept.more = { b: { contextValue: "fancy" } };`);
    expect(row("a").querySelector(".tree-end button")).toBeNull();
    row("b").querySelector<HTMLElement>(".tree-end button")!.click();
    await vi.waitFor(async () => expect(await seen()).toEqual([["box.inline", "b", null]]));
    row("a").click();
    await shows("a", " a1", " a2", "b");
    row("b").dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true, metaKey: true }));
    await vi.waitFor(() => expect(opened.sideBar.querySelectorAll(".tree-row.selected")).toHaveLength(2));
    row("b").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(native.shown.map(({ text }) => text)).toEqual(["Menu"]));
    native.shown[0]!.action!();
    await vi.waitFor(async () => expect(await seen()).toEqual([["box.menu", "b", ["a", "b"]]]));
  });

  it("show an item that is asked for", async () => {
    await open();
    layout.activeViewContainer.value = "workbench.view.explorer";
    await vi.waitFor(() => expect(shownPanes.peek().has("box.tree")).toBe(false));
    expect(await ext("return kept.view.visible")).toBe(false);
    await ext(`await kept.view.reveal((kept.all.deep ??= { name: "deep" }), { focus: true });`);
    await shows("a", " a1", "  deep", " a2", "b");
    expect(layout.activeViewContainer.value).toBe(BOX);
    expect(row("deep").classList.contains("selected")).toBe(true);
    expect(await ext("return [kept.view.visible, kept.view.selection.map(({ name }) => name)]")).toEqual([true, ["deep"]]);
    await expect(ext(`delete kept.provider.getParent; await kept.view.reveal({ name: "x" })`)).rejects.toThrow("getParent");
  });

  it("have boxes to check, which go with each other", async () => {
    const boxes = `kept.more = Object.fromEntries(["a", "a1", "a2", "b"].map((name) => [name, { checkboxState: name === "a1" ? 1 : 0 }])); delete kept.table.a1;`;
    await open("", boxes);
    await ext("kept.view.onDidChangeCheckboxState(({ items }) => seen.push(items.map(([one, state]) => [one.name, state])))");
    row("a").querySelector<HTMLElement>(".explorer-twistie")!.click();
    await shows("a", " a1", " a2", "b");
    const checked = () => rows().map((one) => one.querySelector<HTMLInputElement>("input")!.checked);
    expect(checked()).toEqual([false, true, false, false]);
    row("a2").querySelector<HTMLElement>("input")!.click();
    await vi.waitFor(() => expect(checked()).toEqual([true, true, true, false]));
    row("a").querySelector<HTMLElement>("input")!.click();
    await vi.waitFor(() => expect(checked()).toEqual([false, false, false, false]));
    expect(await seen()).toEqual([[["a2", 1], ["a", 1]], [["a", 0], ["a1", 0], ["a2", 0]]]);
  });

  it("take what is dragged in them, as the objects that they are", async () => {
    const controller = `dragAndDropController: {
      dragMimeTypes: [], dropMimeTypes: ["application/vnd.code.tree.box.tree", "text/uri-list"],
      handleDrag: (items, data) => { const own = { of: items[0], self: () => 1 }; data.set("application/vnd.code.tree.box.tree", new vscode.DataTransferItem(own)); },
      handleDrop: async (target, data) => { const own = data.get("application/vnd.code.tree.box.tree"); seen.push([target?.name, own && [own.value.of === kept.all.b, typeof own.value.self], await data.get("text/uri-list")?.asString()]); },
    }`;
    await open(controller);
    const data = new DataTransfer();
    const fire = (type: string, target: HTMLElement) => target.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: data }));
    fire("dragstart", row("b"));
    await vi.waitFor(() => {
      fire("dragover", row("a"));
      expect(row("a").classList.contains("drop-target")).toBe(true);
    });
    fire("drop", row("a"));
    await vi.waitFor(async () => expect(await ext("return seen")).toEqual([["a", [true, "function"], null]]));
    fire("dragend", row("b"));
    // From the explorer, to no item.
    data.clearData();
    data.setData("application/x-twominal-resources", JSON.stringify([join(folder, "two.ts")]));
    fire("drop", tree());
    await vi.waitFor(async () => expect((await ext<unknown[]>("return seen"))[1]).toEqual([null, null, `file://${join(folder, "two.ts")}`]));
  });

  it("leave an empty view behind", async () => {
    await open();
    await ext("kept.view.dispose(); kept.view = undefined;");
    await vi.waitFor(() => expect(rows()).toEqual([]));
    expect(paneOf("box.tree")).toBeTruthy();
  });
});
