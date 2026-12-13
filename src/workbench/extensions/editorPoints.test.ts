// @vitest-environment happy-dom
// Which editor a file opens in (SRS EXT-9).
import { signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logged = vi.hoisted(() => [] as string[]);
const settings = vi.hoisted(() => ({ now: {} as Record<string, unknown> }));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), invoke: async () => undefined }));
vi.mock("../output/output", () => ({ mainLog: { warn: (text: string) => logged.push(text), error: () => undefined, info: () => undefined } }));
vi.mock("../config/settingValue", () => ({ settingValue: (_key: string, fallback: unknown) => settings.now ?? fallback }));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;

const { monaco } = await import("../../editor-core/monaco");
const { setCommandRunner } = await import("./commandPoints");
const { startContributions } = await import("./contributions");
const { associatedType, editorsFor, matchesFile, registerEditorPoints, usualEditor } = await import("./editorPoints");

const file = (path: string) => monaco.Uri.file(path);
const editor = (viewType: string, pattern: string, priority?: string) => ({ viewType, displayName: viewType.toUpperCase(), selector: [{ filenamePattern: pattern }], priority });
const extension = (id: string, builtin: boolean, customEditors: unknown) => ({ id, key: id, name: id, builtin, installed: { path: `/x/${id}` }, manifest: { contributes: { customEditors } } });
const enabled = signal<never[]>([]);

registerEditorPoints();
setCommandRunner(async () => undefined);
startContributions(enabled);

beforeEach(() => {
  settings.now = {};
  enabled.value = [extension("pub.hex", false, [editor("hex", "*", "option"), editor("image", "*.{png,JPG}")]), extension("app.media", true, [editor("preview", "*.png", "builtin"), editor("log", "**/logs/*.txt")])] as never;
});
afterEach(() => {
  enabled.value = [];
  logged.length = 0;
});

describe("a pattern of file names", () => {
  it("is about the name, or with a slash about the path", () => {
    const matches = (pattern: string, path: string) => matchesFile(pattern, file(path));
    expect([matches("*.png", "/a/b.png"), matches("*.PNG", "/a/b.Png"), matches("*.png", "/a.png/b"), matches("b", "/a/b")]).toEqual([true, true, false, true]);
    expect([matches("**/logs/*.txt", "/a/logs/b.txt"), matches("**/logs/*.txt", "/a/b.txt"), matches("{a,b}.*", "/x/b.c")]).toEqual([true, false, true]);
  });
});

describe("the editors for a file", () => {
  const typesFor = (path: string) => editorsFor(file(path)).map(({ type }) => type);

  it("come in the order of their priority", () => {
    expect(typesFor("/a/b.png")).toEqual(["image", "preview", "hex"]);
    expect(typesFor("/a/logs/b.txt")).toEqual(["log", "hex"]);
    expect([usualEditor(file("/a/b.png"))?.type, usualEditor(file("/a/logs/b.txt"))?.type, usualEditor(file("/a/b.txt"))?.type]).toEqual(["image", "log", undefined]);
  });

  it("go with their extension", () => {
    enabled.value = enabled.value.slice(1);
    expect(typesFor("/a/b.png")).toEqual(["preview"]);
    // Only the app's own extensions may give way to others.
    enabled.value = [extension("pub.other", false, editor("other", "*.png", "builtin"))] as never;
    expect(editorsFor(file("/a.png"))[0]).toMatchObject({ type: "other", name: "OTHER", extension: "pub.other", priority: "default" });
  });

  it("need a name and a pattern, and are there once", () => {
    enabled.value = [extension("pub.odd", false, [{ viewType: "a" }, { selector: [{ filenamePattern: "*" }] }, editor("b", "*"), editor("b", "*.c")])] as never;
    expect(typesFor("/a")).toEqual(["b"]);
    expect(logged).toHaveLength(3);
  });

  it("are the user's choice first", () => {
    settings.now = { "*.png": "hex", "/work/**/*.png": "default", "*.gone": "gone", "*.odd": 1 };
    const usual = (path: string) => usualEditor(file(path))?.type;
    expect([usual("/a.png"), usual("/work/a/b.png"), usual("/a.jpg"), usual("/a.gone"), usual("/a.odd")]).toEqual(["hex", undefined, "image", undefined, undefined]);
    expect([associatedType(file("/a.gone")), associatedType(file("/a.odd"))]).toEqual(["gone", undefined]);
  });
});
