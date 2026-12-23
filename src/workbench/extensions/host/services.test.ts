// @vitest-environment happy-dom
// The rules in the window's services for extensions, each by itself. How they
// work together with the host is in window.node.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ state: "folder", folderOf: undefined as string | undefined, userOnly: new Set<string>() }));
vi.mock("../../workspace", () => ({ workbenchState: () => world.state, folderOf: () => (world.folderOf ? { path: world.folderOf } : undefined), workspaceFolders: { peek: () => [], value: [] }, onDidFilesChange: () => ({ dispose: () => undefined }) }));
vi.mock("../../config/schema", async (original) => ({ ...(await original<object>()), settingSchema: (key: string) => (world.userOnly.has(key) ? { key, scope: "application" } : undefined) }));
vi.mock("../../window/workspaceCommands", () => ({}));
vi.mock("./edits", () => ({}));
vi.mock("./documents", () => ({ monacoRange: () => undefined, monacoUri: (uri: unknown) => uri }));

import { DisposableStore } from "../../../base/event";
import { emptySettings } from "../../../base/settingsModel";
import type { HostRun } from "../../../extension-host/client/hostClient";
import type { QuickInputData } from "../../../extension-host/protocol/services";
import { currentQuickInput, hideQuickInput } from "../../quickinput/quickinput";
import { decorationCss } from "./decorations";
import { HostDecorations, searchExcludes } from "./files";
import { quickInputServices } from "./quickInputs";
import { changedLayers, settingsTarget } from "./settings";
import { withoutTelemetry } from "./telemetrySettings";
import { externalAddress } from "../../../base/address";

const settled = () => new Promise((done) => setTimeout(done));
const uri = (path: string) => ({ scheme: "file", authority: "", path, query: "", fragment: "", fsPath: path, toString: () => `file://${path}` });

describe("decorations", () => {
  const theme = { type: "dark", colors: { "my.color": "#123456" } } as const;

  it("become classes for what is behind, in and beside the text", () => {
    const { css, parts } = decorationCss("d1", { backgroundColor: { id: "my.color" }, color: "red", fontStyle: "italic", after: { contentText: `a"b`, margin: "0 0 0 1em" } }, theme);
    expect(parts).toEqual(["behind", "inside", "after"]);
    expect(css.split("\n")).toEqual([
      ".monaco-editor .d1-behind { background-color: #123456; }",
      ".monaco-editor .d1-inside { color: red; font-style: italic; }",
      `.monaco-editor .d1-after::after { content: "a\\"b"; margin: 0 0 0 1em; }`,
    ]);
  });

  it("have values for light and dark themes, and none that end the rule", () => {
    const look = { color: "red", dark: { color: "blue", before: { color: "green" } }, light: { color: "black" }, before: { contentText: "x" } };
    expect(decorationCss("d", look, theme).css).toBe(`.monaco-editor .d-inside { color: blue; }\n.monaco-editor .d-before::before { content: "x"; color: green; }`);
    expect(decorationCss("d", look, { ...theme, type: "hcLight" }).css).toContain("color: black;");
    expect(decorationCss("d", { color: "red} body { display: none", backgroundColor: { id: "none" } }, theme)).toEqual({ css: "", parts: [] });
  });

  it("have no line in a colour that the theme does not have", () => {
    const line = (id: string) => decorationCss("d", { outlineColor: { id }, outlineStyle: "solid", outlineWidth: "1pt" }, theme).css;
    expect(line("none")).toBe(".monaco-editor .d-behind { outline-color: transparent; outline-style: solid; outline-width: 1pt; }");
    expect(line("my.color")).toContain("outline-color: #123456;");
  });
});

describe("addresses for the browser", () => {
  const of = (query: string, path = "/", fragment = "") => externalAddress({ scheme: "https", authority: "x.org", path, query, fragment });
  it("are encoded where they have to be, and only there", () => {
    expect(of("redirect_uri=http://127.0.0.1:1/c&scope=a b&q=50%", "/a b#?")).toBe("https://x.org/a%20b%23%3F?redirect_uri=http://127.0.0.1:1/c&scope=a%20b&q=50%25");
    expect(externalAddress({ scheme: "mailto", authority: "", path: "a@b.c", query: "", fragment: "" })).toBe("mailto:a@b.c");
    expect(of("", "/", "top")).toBe("https://x.org/#top");
  });
});

describe("finding files", () => {
  const hidden = { "**/.git": true, "**/off": false };
  it("leaves out what the settings and the extension say", () => {
    expect(searchExcludes("/w", undefined, hidden)).toEqual({ specs: [{ pattern: "**/.git" }] });
    expect(searchExcludes("/w", null, hidden)).toEqual({ specs: [] });
    expect(searchExcludes("/w", { pattern: "**/out" }, hidden)).toEqual({ specs: [{ pattern: "**/.git" }, { pattern: "**/out" }] });
    expect(searchExcludes("/w", { pattern: "*.js", base: uri("/w/lib") }, {})).toEqual({ specs: [{ pattern: "lib/*.js" }] });
    const other = { pattern: "w/*.js", base: uri("/") };
    expect(searchExcludes("/w", other, {})).toEqual({ specs: [], rest: other });
  });
});

describe("marks beside names", () => {
  it("count by the last question, and show on the folders around", async () => {
    const asked: [string, (data?: { badge?: string; propagate?: boolean }) => void][] = [];
    const marks = new HostDecorations((path) => new Promise((answer) => asked.push([path, answer])));
    expect(marks.provide("/w/a", false)).toBeUndefined();
    expect(marks.provide("/w/a", false)).toBeUndefined();
    expect(asked).toHaveLength(1);
    // Changed before the first answer came.
    marks.changed(["/w/a", "/w/never-shown"]);
    expect(asked).toHaveLength(2);
    asked[1]![1]({ badge: "NEW!", propagate: true });
    asked[0]![1]({ badge: "old" });
    await settled();
    expect(marks.provide("/w/a", false)).toMatchObject({ letter: "NE", bubble: false });
    expect(marks.provide("/w", true)).toMatchObject({ bubble: true, letter: undefined });
    marks.changed(undefined);
    // Until the answer is there, the old one stays.
    expect(marks.provide("/w/a", false)).toMatchObject({ letter: "NE" });
  });
});

describe("settings", () => {
  beforeEach(() => Object.assign(world, { state: "folder", folderOf: undefined, userOnly: new Set(["app.only"]) }));

  it("are sent by the layer that is another one", () => {
    const before = { defaults: emptySettings(), user: emptySettings(), workspace: emptySettings(), folders: [] };
    const user = { values: { a: 1 }, overrides: new Map([["python", { b: 2 }]]), errors: [] };
    expect(changedLayers(before, { ...before, user })).toEqual({ user: { values: { a: 1 }, overrides: { python: { b: 2 } } } });
    expect(Object.keys(changedLayers(undefined, before))).toEqual(["defaults", "user", "workspace", "folders"]);
  });

  it("say that telemetry is off, whatever a file says (SEC-3)", () => {
    const on = { telemetry: { telemetryLevel: "all", enableTelemetry: true, enableCrashReporter: true }, a: 1 };
    const contents = (values: Record<string, unknown>) => ({ values, overrides: new Map([["python", { ...on }]]), errors: [] });
    const layers = { defaults: contents({ ...on }), user: contents({ ...on }), workspace: contents({ telemetry: "all" }), folders: [{ folder: "/w", contents: contents({ ...on }) }] };
    const told = withoutTelemetry(layers);
    for (const { values, overrides } of [told.user, told.workspace, told.folders[0].contents]) for (const tree of [values, overrides.get("python")!]) expect(tree.telemetry ?? {}).toEqual({});
    expect(told.defaults.values.telemetry).toEqual({ telemetryLevel: "off", enableTelemetry: false, enableCrashReporter: false });
    expect(told.defaults.overrides.get("python")!.telemetry).toEqual({});
    expect(told.user.values.a).toBe(1);
    // What is in the files stays as it is, and what did not change is not sent again.
    expect(layers.user.values).toEqual(on);
    expect(changedLayers(told, withoutTelemetry({ ...layers }))).toEqual({});
    const plain = { ...layers, user: emptySettings() };
    expect(withoutTelemetry(plain).user).toBe(plain.user);
  });

  it("go to the nearest file, or to the one that is asked for", () => {
    expect(settingsTarget("a", undefined, "/w/x")).toEqual({ target: "workspace" });
    expect(settingsTarget("a", "folder", "/w/x")).toEqual({ target: "workspace" });
    expect(settingsTarget("app.only", undefined, undefined)).toEqual({ target: "user" });
    expect(() => settingsTarget("app.only", "workspace", undefined)).toThrow("can only be set in the user settings");
    Object.assign(world, { state: "workspace", folderOf: "/w" });
    expect(settingsTarget("a", undefined, "/w/x")).toEqual({ target: "folder", folder: "/w" });
    expect(settingsTarget("a", "workspace", "/w/x")).toEqual({ target: "workspace" });
    expect(() => settingsTarget("a", "folder", undefined)).toThrow("no folder of the workspace was named");
    world.state = "empty";
    expect(settingsTarget("a", undefined, undefined)).toEqual({ target: "user" });
    expect(() => settingsTarget("a", "workspace", undefined)).toThrow("no workspace is open");
  });
});

describe("quick inputs", () => {
  const start = () => {
    const told: unknown[][] = [];
    const tell = (name: string) => (...args: unknown[]) => void told.push([name, ...args]);
    const quickInput = Object.fromEntries(["onValue", "onActive", "onSelected", "onAccept", "onHidden", "onButton", "onItemButton"].map((name) => [name, tell(name)]));
    const store = new DisposableStore();
    return { told, store, services: quickInputServices({ host: { quickInput }, store } as unknown as HostRun) };
  };
  const data = (more: Partial<QuickInputData> = {}): QuickInputData => ({ kind: "pick", enabled: true, busy: false, ignoreFocusOut: false, value: "", buttons: [], items: [{ label: "a" }, { label: "Group", separator: true }, { label: "b" }], ...more });
  const session = () => currentQuickInput.peek()!;

  it("keep what is typed when only the list is another", () => {
    const { told, services } = start();
    services.onShow(1, data());
    session().onValueChange("typed");
    services.onUpdate(1, data({ value: undefined, items: [{ label: "typed it" }, { label: "no" }], busy: true }));
    expect([session().value.peek(), session().items.peek().map(({ label }) => label), session().busy.peek()]).toEqual(["typed", ["typed it"], true]);
    services.onUpdate(1, data({ value: "", items: undefined }));
    expect([session().value.peek(), session().items.peek().length]).toEqual(["", 2]);
    // Nothing in the first list is like it, and the first row of the next one is.
    expect(told).toEqual([["onActive", 1, [0]], ["onValue", 1, "typed"], ["onActive", 1, []], ["onActive", 1, [0]]]);
    hideQuickInput();
    expect(told.at(-1)).toEqual(["onHidden", 1]);
  });

  it("say what is chosen by its place in the extension's list", () => {
    const { told, services } = start();
    services.onShow(1, data({ active: [2] }));
    expect(session().active.peek()).toBe(1);
    session().onAccept(session().items.peek()[1], { sideways: false });
    expect(told).toEqual([["onActive", 1, [2]], ["onSelected", 1, [2]], ["onAccept", 1]]);
    // The extension closes it, so it need not be told.
    services.onHide(1);
    expect(currentQuickInput.peek()).toBeUndefined();
    expect(told).toHaveLength(3);
  });

  it("let several be chosen", () => {
    const { told, services } = start();
    services.onShow(1, data({ many: true, selected: [2] }));
    const [a, b] = session().items.peek();
    expect([...session().checked!.peek()]).toEqual([b]);
    expect(told).toEqual([]);
    session().checked!.value = new Set([b!, a!]);
    expect(told).toEqual([["onSelected", 1, [0, 2]]]);
    session().onAccept(undefined, { sideways: false });
    expect(told.slice(1)).toEqual([["onAccept", 1]]);
    services.onHide(1);
  });

  it("take each other's place, and end with the host", () => {
    const { told, store, services } = start();
    services.onShow(1, data());
    services.onShow(2, data({ kind: "input", title: "Name", step: 1, totalSteps: 2, items: undefined, validation: { message: "Hm", severity: 2 } }));
    expect(told).toEqual([["onActive", 1, [0]], ["onHidden", 1]]);
    expect([session().look!.peek().title, session().look!.peek().severity, session().validation.peek(), session().selectValue]).toEqual(["Name (1/2)", "warning", "Hm", true]);
    store.dispose();
    expect(currentQuickInput.peek()).toBeUndefined();
    expect(told).toHaveLength(2);
  });
});
