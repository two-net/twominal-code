// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "navigator": { "userAgent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0.0.0" } } }
// The pages of extensions in editors and views (SRS EXT-9) with the real
// extension host. Nothing loads the pages here: the test says what they say.
// What runs inside of them has tests of its own (webviews/prelude.test.ts).

import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { removeFolder, temporaryFolder } from "../../../temporary.node";
import { installedIn, RUNNER, startTestWindow, world, type TestWindow } from "./testWindow.node";
import { makeExtension, writeFiles } from "../../../extension-host/node/testFiles.node";
import { monaco } from "../../../editor-core/monaco";
import { launchHost } from "../../../extension-host/node/testHost.node";
import { closeEntries } from "../../editor/editorActions";
import { editors, inputName } from "../../editor/editors";
import { layout } from "../../layout/layout";
import { workspaceMemento } from "../../session/session";
import { contentOf, setPaneState } from "../../views/paneRegistry";
import { openViewContainer, registerViewContainer } from "../../views/views";

const native = vi.hoisted(() => ({ shown: [] as { text?: string; action?: () => void }[] }));
vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: async ({ items }: { items: never[] }) => ((native.shown = items), { popup: async () => undefined, close: async () => undefined }) } }));

const BOX = "workbench.view.extension.box";
let home: string;
let folder: string;
let path: string;
let opened: TestWindow;

const ext = async <T = unknown>(body: string, args: object = {}): Promise<T> => JSON.parse((await opened.run("run", `return JSON.stringify((await (async () => {${body}})()) ?? null)`, { folder, ...args })) as string) as T;
const seen = <T = unknown[]>() => ext<T>("return seen.splice(0)");
const settled = { timeout: 20_000, interval: 20 };

const frames = () => [...document.querySelectorAll<HTMLIFrameElement>("iframe.webview")];
const tokenOf = (frame: HTMLIFrameElement) => /^http:\/\/127\.0\.0\.1:4000\/([0-9a-f]{32})\/page\?/.exec(frame.src)?.[1];
const frameWith = (text: string) => frames().find((frame) => world.pages.get(tokenOf(frame) ?? "")?.html.includes(text));
/** The page with this text has loaded, as prelude.js says it. */
async function page(text: string) {
  const frame = await vi.waitFor(() => {
    const found = frameWith(text);
    if (!found) throw new Error(`No page has "${text}" in it.`);
    return found;
  }, settled);
  const token = tokenOf(frame)!;
  const { port1, port2 } = new MessageChannel();
  const heard: { type: string; message?: unknown; [key: string]: unknown }[] = [];
  port1.onmessage = ({ data }) => heard.push(data);
  window.dispatchEvent(Object.assign(new Event("message"), { data: { webview: token }, source: frame.contentWindow, ports: [port2] }));
  port1.postMessage({ type: "ready" });
  return {
    frame,
    token,
    served: world.pages.get(token)!,
    say: (message: object) => port1.postMessage(message),
    messages: () => heard.filter(({ type }) => type === "message").map(({ message }) => message),
    heard,
  };
}
const tabs = () => editors.groups.value.map((group) => group.editors.value.map(({ input }) => inputName(input)));
const panel = (options = "{}", html = "<p>one</p>", show = "vscode.ViewColumn.One") =>
  ext(`kept.panel = vscode.window.createWebviewPanel("box.page", "Page", ${show}, ${options});
    kept.panel.webview.onDidReceiveMessage((message) => seen.push(message));
    kept.panel.onDidDispose(() => seen.push("gone"));
    kept.panel.onDidChangeViewState(({ webviewPanel: { active, visible, viewColumn } }) => seen.push([active, visible, viewColumn]));
    kept.panel.webview.html = args.html;`, { html });

beforeAll(async () => {
  registerViewContainer({ id: "workbench.view.explorer", title: "Explorer", icon: "files", order: 0, render: () => null });
  home = await temporaryFolder("webviews");
  folder = join(home, "project");
  await writeFiles(folder, { "a.txt": "a", "b.txt": "b" });
  const manifest = {
    activationEvents: ["*", "onWebviewPanel:box.kept"],
    contributes: {
      viewsContainers: { activitybar: [{ id: "box", title: "Box", icon: "box.svg" }] },
      views: { box: [{ id: "box.view", name: "View", type: "webview" }, { id: "box.other", name: "Other" }] },
      commands: [{ command: "box.menu", title: "Menu" }],
      menus: { "webview/context": [{ command: "box.menu", when: "webviewId == 'box.page' && webviewSection == 'part'" }] },
    },
  };
  const program = `${RUNNER}
    const activate = exports.activate;
    exports.activate = (context) => {
      activate(context);
      vscode.window.registerWebviewPanelSerializer("box.kept", {
        async deserializeWebviewPanel(panel, state) {
          kept.restored = panel;
          seen.push(["restored", panel.title, state ?? null, panel.options.retainContextWhenHidden, panel.webview.options.enableScripts]);
          panel.webview.html = "<p>again " + (state?.text ?? "") + "</p>";
        },
      });
    };`;
  ({ path } = await makeExtension(join(home, "extensions"), "box", { manifest, files: { "box.svg": "<svg/>", "extension.js": program } }));
  opened = await startTestWindow({ home, folder, extensions: [await installedIn(path)], launch: launchHost });
  await vi.waitFor(() => ext(""), settled);
}, 60_000);

afterAll(async () => {
  await opened?.dispose();
  await removeFolder(home);
});

beforeEach(async () => {
  for (const group of editors.groups.value) await closeEntries(group, [...group.editors.value]);
  await ext("kept.panel = undefined; seen.length = 0;");
});

describe("a page in an editor (EXT-9)", () => {
  it("is served with what the extension allows", async () => {
    await panel(`{ enableScripts: true, localResourceRoots: [vscode.Uri.file(folder)] }`.replace("folder", "args.folder"), "<!DOCTYPE html><p>one</p>");
    const { served, frame, token } = await page("<p>one</p>");
    expect(served).toMatchObject({ extension: "test.box", roots: [folder] });
    expect(served.policy).toBeUndefined();
    expect(served.html.match(/<!doctype/gi)).toHaveLength(1);
    expect(frame.getAttribute("sandbox")).not.toContain("top-navigation");
    expect(await ext(`return [kept.panel.webview.asWebviewUri(vscode.Uri.file("/a b/c.png")).toString(), kept.panel.webview.cspSource]`)).toEqual([`http://127.0.0.1:4000/${token}/file/a%20b/c.png`, "http://127.0.0.1:4000"]);
    expect(tabs()).toEqual([["Page"]]);

    // Without scripts only ours runs, and the files are the extension's and the workspace's.
    await ext(`kept.panel.webview.options = {}; kept.panel.webview.html = "<p>two</p>";`);
    const second = await page("<p>two</p>");
    expect(second.served.policy).toMatch(/^script-src 'nonce-[0-9a-f]{32}'; form-action 'none'$/);
    expect(second.served.roots).toEqual([path, folder]);
  });

  it("talks with its extension, also before it is ready", async () => {
    await panel("{ enableScripts: true }");
    await ext(`kept.sent = kept.panel.webview.postMessage({ early: true, bytes: new Uint8Array([1, 2]) });`);
    const one = await page("<p>one</p>");
    await vi.waitFor(() => expect(one.messages()).toEqual([{ early: true, bytes: new Uint8Array([1, 2]) }]));
    expect(await ext("return kept.sent")).toBe(true);
    one.say({ type: "message", message: { from: "page", bytes: new Uint8Array([3]) } });
    await vi.waitFor(async () => expect(await ext(`return seen.filter(({ from }) => from).map(({ from, bytes }) => [from, [...bytes]])`)).toEqual([["page", [3]]]), settled);
  });

  it("says where it is, moves, and goes", async () => {
    await panel();
    await page("<p>one</p>");
    await ext(`await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(args.folder + "/a.txt"), { preview: false })`);
    await vi.waitFor(async () => expect(await ext("return seen")).toEqual([[false, false, 1]]), settled);
    // The page is not there while nobody sees it.
    await vi.waitFor(() => expect(frames()).toEqual([]));
    expect(await ext(`return kept.panel.webview.postMessage(1)`)).toBe(false);
    await ext(`kept.panel.title = "New"; kept.panel.iconPath = new vscode.ThemeIcon("beaker"); kept.panel.reveal(vscode.ViewColumn.Two);`);
    await vi.waitFor(() => expect(tabs()).toEqual([["a.txt"], ["New"]]), settled);
    await vi.waitFor(async () => expect(await ext("return [kept.panel.active, kept.panel.visible, kept.panel.viewColumn]")).toEqual([true, true, 2]), settled);
    expect(await ext(`return vscode.window.tabGroups.activeTabGroup.activeTab.input instanceof vscode.TabInputWebview && vscode.window.tabGroups.activeTabGroup.activeTab.input.viewType`)).toBe("box.page");
    const { token } = await page("<p>one</p>");

    await ext("seen.length = 0");
    await closeEntries(editors.activeGroup.value, [...editors.activeGroup.value.editors.value]);
    await vi.waitFor(async () => expect(await ext("return seen")).toEqual(["gone"]), settled);
    expect(world.pages.has(token)).toBe(false);
    expect(await ext(`try { kept.panel.webview.html = ""; } catch (error) { return error.message; }`)).toBe("Webview is disposed");
  });

  it("goes when the extension says so", async () => {
    await panel();
    await ext("kept.panel.dispose(); kept.panel.dispose();");
    await vi.waitFor(() => expect(tabs()).toEqual([[]]), settled);
    expect(await seen()).toEqual(["gone"]);
  });

  it("keeps running while it is hidden, if it is to", async () => {
    await panel("{ enableScripts: true, retainContextWhenHidden: true }");
    const one = await page("<p>one</p>");
    await ext(`await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(args.folder + "/a.txt"), { preview: false })`);
    await vi.waitFor(() => expect(one.frame.classList.contains("hidden")).toBe(true));
    expect(await ext(`return kept.panel.webview.postMessage("hidden")`)).toBe(true);
    await vi.waitFor(() => expect(one.messages()).toEqual(["hidden"]));
    const { src } = one.frame;
    await ext("kept.panel.reveal()");
    await vi.waitFor(() => expect(one.frame.classList.contains("hidden")).toBe(false), settled);
    expect(frames()).toEqual([one.frame]);
    expect(one.frame.src).toBe(src);
  });

  it("opens links, and runs only the commands that it may", async () => {
    await ext(`kept.command ??= vscode.commands.registerCommand("box.linked", (...args) => seen.push(args))`);
    await panel(`{ enableScripts: true, enableCommandUris: ["box.linked"] }`);
    const one = await page("<p>one</p>");
    one.say({ type: "link", href: "command:run?%5B%22seen.push(1)%22%5D" });
    one.say({ type: "link", href: "command:box.linked?%5B1%2C%22a%22%5D" });
    one.say({ type: "link", href: "https://example.org/?q=%20" });
    one.say({ type: "link", href: `http://127.0.0.1:4000/${one.token}/file${monaco.Uri.file(folder).path}/b.txt` });
    await vi.waitFor(() => expect(world.opened).toContain("https://example.org/?q=%20"));
    await vi.waitFor(() => expect(tabs()[0]).toContain("b.txt"), settled);
    expect((await seen()).filter(Array.isArray)).toContainEqual([1, "a"]);
  });

  it("has a menu with what extensions add to it", async () => {
    await ext(`kept.menu ??= vscode.commands.registerCommand("box.menu", (...args) => seen.push(args))`);
    await panel("{ enableScripts: true }");
    const one = await page("<p>one</p>");
    one.say({ type: "menu", context: { webviewSection: "part", n: 1 }, editable: true, selected: false });
    await vi.waitFor(() => expect(native.shown.map(({ text }) => text)).toEqual(expect.arrayContaining(["Cut", "Copy", "Paste", "Menu"])));
    native.shown.find(({ text }) => text === "Menu")!.action!();
    await vi.waitFor(async () => expect(await ext("return seen.filter(Array.isArray)")).toContainEqual([{ webviewSection: "part", n: 1, webview: "box.page" }]), settled);
    one.say({ type: "menu", context: { webviewSection: "part", preventDefaultContextMenuItems: true }, editable: true, selected: false });
    await vi.waitFor(() => expect(native.shown.map(({ text }) => text)).toEqual(["Menu"]));
  });
});

describe("an editor that comes back", () => {
  const kept = () =>
    ext(`const panel = vscode.window.createWebviewPanel("box.kept", "Kept", 1, { enableScripts: true, retainContextWhenHidden: true });
      panel.webview.html = "<p>first</p>";`);

  it("is saved with what its page kept, and filled when it is seen", async () => {
    await panel();
    await kept();
    const one = await page("<p>first</p>");
    one.say({ type: "state", state: JSON.stringify({ text: "saved" }) });
    const saved = await vi.waitFor(() => {
      const state = editors.serialize();
      expect(JSON.stringify(state)).toContain("saved");
      return JSON.parse(JSON.stringify(state)) as typeof state;
    });
    // Nobody could fill the other one.
    expect(JSON.stringify(saved)).not.toContain("box.page");
    for (const group of editors.groups.value) await closeEntries(group, [...group.editors.value]);
    await ext("seen.length = 0");

    await editors.restore(saved, new Map());
    expect(tabs()).toEqual([["Kept"]]);
    await page("<p>again saved</p>");
    expect(await seen()).toEqual([["restored", "Kept", { text: "saved" }, true, true]]);
    expect(await ext("return [kept.restored.active, kept.restored.visible, kept.restored.viewColumn]")).toEqual([true, true, 1]);
  });

  it("is filled again after the extension host was started again, and others are closed", async () => {
    await panel();
    await kept();
    await page("<p>first</p>");
    expect(tabs()).toEqual([["Page", "Kept"]]);
    await opened.extensionHost.restart();
    await page("<p>again </p>");
    expect(tabs()).toEqual([["Kept"]]);
    expect(await seen()).toEqual([["restored", "Kept", null, true, true]]);
  }, 30_000);
});

describe("a page in a view", () => {
  it("is asked for when the view is seen, and keeps its state", async () => {
    await ext(`vscode.window.registerWebviewViewProvider("box.view", { resolveWebviewView(view, { state }) {
      kept.view = view;
      seen.push(["resolve", view.viewType, state ?? null, view.visible]);
      view.onDidChangeVisibility(() => seen.push(view.visible));
      view.onDidDispose(() => seen.push("gone"));
      view.webview.options = { enableScripts: true };
      view.webview.html = "<p>view</p>";
      view.webview.onDidReceiveMessage((message) => seen.push(message));
      view.description = "About";
      view.badge = { value: 3, tooltip: "Three" };
    } })`);
    expect(await seen()).toEqual([]);
    openViewContainer(BOX, false);
    const one = await page("<p>view</p>");
    expect(await seen()).toEqual([["resolve", "box.view", null, true]]);
    await vi.waitFor(() => expect(contentOf("box.view")?.badge?.value).toEqual({ value: 3, tooltip: "Three" }), settled);
    expect(opened.sideBar.textContent).toContain("About");
    one.say({ type: "message", message: "hi" });
    one.say({ type: "state", state: '{"a":1}' });
    await vi.waitFor(() => expect(workspaceMemento.get("webviewViews.state")).toEqual({ "box.view": { a: 1 } }));

    layout.activeViewContainer.value = "workbench.view.explorer";
    await vi.waitFor(async () => expect(await ext("return seen")).toEqual(["hi", false]), settled);
    await vi.waitFor(() => expect(frames()).toEqual([]));
    await ext("kept.view.show(); seen.length = 0;");
    // It is the same view, which loads again.
    const again = await page("<p>view</p>");
    expect(again.token).toBe(one.token);
    expect(again.served.html).toContain('"state":{"a":1}');
    expect(await seen()).toEqual([true]);

    setPaneState("box.view", { hidden: true });
    await vi.waitFor(async () => expect(await ext("return seen")).toContain("gone"), settled);
    await ext("seen.length = 0");
    setPaneState("box.view", { hidden: false });
    await page("<p>view</p>");
    expect(await seen()).toEqual([["resolve", "box.view", { a: 1 }, true]]);
  }, 30_000);
});
