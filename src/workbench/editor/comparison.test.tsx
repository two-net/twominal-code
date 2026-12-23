// @vitest-environment happy-dom
// A comparison in the real editor area, with the real Monaco: how it is laid
// out, and what its title bar and its tab have.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { beforeAll, describe, expect, it, vi } from "vitest";

const FILE = "/w/a.ts";
const SETTINGS = "/user/settings.json";
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<object>()),
  invoke: async (command: string, args: { path?: string }) => {
    const text = args?.path === FILE ? "one\ntwo\n" : args?.path === SETTINGS ? JSON.stringify({ "editor.minimap.enabled": false, "editor.stickyScroll.enabled": false, "editor.overviewRulerLanes": 0, "diffEditor.renderOverviewRuler": false }) : undefined;
    if (text !== undefined && command === "fs_stat") return { kind: "file", size: text.length, mtime: 1, readonly: false, symlink: false };
    if (text !== undefined && command === "fs_read") return new TextEncoder().encode(text).buffer;
    return command === "recent_list" ? [] : undefined;
  },
}));
// It measures text, which needs a canvas.
vi.mock("../../editor-core/fontProbe", () => ({ isFontAvailable: () => true, rendersDifferently: () => false }));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
// There are none here, so nothing is compared.
Object.assign(globalThis, {
  Worker: class extends EventTarget {
    postMessage(): void {}
    terminate(): void {}
  },
});
Object.assign(window, { __TAURI_INTERNALS__: { metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } } });

const { setOS } = await import("../../base/os");
const { setProduct } = await import("../product");
setOS("macos");
setProduct({ paths: { homeDir: "/home", userDir: "/user" }, target: null } as never);
const { startServices } = await import("../services");
const { monacoNotificationBridge } = await import("../notifications/notifications");
startServices({ notificationService: monacoNotificationBridge });
const { configuration } = await import("../config/configuration");
const { setEditorSettings } = await import("../../editor-core/settings");
setEditorSettings(configuration);
await configuration.loadUser(SETTINGS);
const { monaco, startMonaco } = await import("../../editor-core/monaco");
const { textFiles } = await import("../../editor-core/textFiles");
const { startMenus } = await import("../menus");
const { registerChangeCommands } = await import("../scm/goToChange");
const { editors } = await import("./editors");
const { EditorArea } = await import("./EditorArea");
const { startEditors } = await import("./editorContribution");
startMonaco(() => editors.activeCodeEditor() ?? null);
startMenus();
startEditors();
registerChangeCommands();

const frame = () => act(async () => void (await new Promise((done) => setTimeout(done, 30))));
const area = document.body.appendChild(document.createElement("div"));
const isSideBySide = () => area.querySelector(".monaco-diff-editor")!.classList.contains("side-by-side");
const button = (label: string) => area.querySelector<HTMLButtonElement>(`.editor-actions [aria-label="${label}"]`);
const WHITESPACE = "Show Leading/Trailing Whitespace Differences";
const UNCHANGED = "Collapse Unchanged Regions";
const set = async (key: string, value: unknown) => {
  configuration.preview(key, value);
  await frame();
};

describe("a comparison (WB-9)", () => {
  beforeAll(async () => {
    render(h(EditorArea, {}), area);
    const modified = await textFiles.open(FILE);
    const original = monaco.editor.createModel("one\n", "typescript");
    await act(() => void editors.openInput({ kind: "diff", id: "diff:a", label: "a.ts (Working Tree)", original, modified, dispose: () => original.dispose() }));
    await frame();
  });

  it("is side by side, also where there is little room", async () => {
    // Nothing has a size here, so it is as narrow as can be.
    expect(isSideBySide()).toBe(true);
    await set("diffEditor.useInlineViewWhenSpaceIsLimited", true);
    expect(isSideBySide()).toBe(false);
    await set("diffEditor.useInlineViewWhenSpaceIsLimited", undefined);
    expect(isSideBySide()).toBe(true);
  });

  it("is inline if the settings say so", async () => {
    await set("diffEditor.renderSideBySide", false);
    expect(isSideBySide()).toBe(false);
    await set("diffEditor.renderSideBySide", undefined);
    expect(isSideBySide()).toBe(true);
  });

  it("has VS Code's buttons in its title bar, which show what is on", async () => {
    expect(["Previous Change", "Next Change", WHITESPACE, UNCHANGED].map((label) => button(label)?.getAttribute("aria-pressed"))).toEqual([null, null, "false", "false"]);
    await set("diffEditor.ignoreTrimWhitespace", false);
    await set("diffEditor.hideUnchangedRegions.enabled", true);
    expect([WHITESPACE, UNCHANGED].map((label) => button(label)?.getAttribute("aria-pressed"))).toEqual(["true", "true"]);
    await set("diffEditor.ignoreTrimWhitespace", undefined);
    await set("diffEditor.hideUnchangedRegions.enabled", undefined);
  });

  it("goes from change to change with them", async () => {
    const go = vi.spyOn(monaco.editor.getDiffEditors()[0]!, "goToDiff").mockReturnValue(undefined);
    await act(() => button("Next Change")!.click());
    await act(() => button("Previous Change")!.click());
    expect(go.mock.calls).toEqual([["next"], ["previous"]]);
  });

  it("has none of them once a file is shown instead", async () => {
    await act(async () => void (await editors.openFile(FILE)));
    await frame();
    expect(["Previous Change", "Next Change", WHITESPACE, UNCHANGED].map((label) => button(label))).toEqual([null, null, null, null]);
  });
});
