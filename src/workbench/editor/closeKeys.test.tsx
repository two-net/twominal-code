// @vitest-environment happy-dom
// ⌘W with the real key table, editor area and Monaco: it closes the tab, and
// with no tab the window, as in VS Code.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { describe, expect, it, vi } from "vitest";

const FILE = "/w/a.txt";
const SETTINGS = "/user/settings.json";
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<object>()),
  invoke: async (command: string, args: { path?: string }) => {
    if (args?.path === FILE && command === "fs_stat") return { kind: "file", size: 4, mtime: 1, readonly: false, symlink: false };
    if (args?.path === FILE && command === "fs_read") return new TextEncoder().encode("text").buffer;
    // Without a canvas, Monaco draws none of what needs one.
    if (args?.path === SETTINGS && command === "fs_read") return new TextEncoder().encode(JSON.stringify({ "editor.minimap.enabled": false, "editor.stickyScroll.enabled": false, "editor.overviewRulerLanes": 0 })).buffer;
    if (args?.path === SETTINGS && command === "fs_stat") return { kind: "file", size: 1, mtime: 1, readonly: false, symlink: false };
    return command === "recent_list" ? [] : undefined;
  },
}));
// It measures text, which needs a canvas.
vi.mock("../../editor-core/fontProbe", () => ({ isFontAvailable: () => true, rendersDifferently: () => false }));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
Object.assign(window, { __TAURI_INTERNALS__: { metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } } });

const { setOS } = await import("../../base/os");
const { setProduct } = await import("../product");
setOS("macos");
setProduct({ paths: { homeDir: "/home", userDir: "/user" }, target: null } as never);
const { contextKeyService, startServices } = await import("../services");
const { monacoNotificationBridge } = await import("../notifications/notifications");
startServices({ notificationService: monacoNotificationBridge });
const { configuration } = await import("../config/configuration");
const { setEditorSettings } = await import("../../editor-core/settings");
setEditorSettings(configuration);
await configuration.loadUser(SETTINGS);
const { startMonaco } = await import("../../editor-core/monaco");
const { StandaloneServices } = await import("monaco-editor/editor/standalone/browser/standaloneServices");
const { ICodeEditorService } = await import("monaco-editor/editor/browser/services/codeEditorService");
const { editors } = await import("./editors");
const { EditorArea } = await import("./EditorArea");
const { startEditors } = await import("./editorContribution");
const { registerCommand } = await import("../commands");
const { registerDefaultKeybindings } = await import("../keybindings/defaults");
const { default: table } = await import("../keybindings/defaultKeybindings.json");
const { startKeyboardDispatcher } = await import("../keybindings/dispatcher");

const closedWindow = vi.fn();
registerCommand({ id: "workbench.action.closeWindow", title: "Close Window", run: closedWindow });
startMonaco(() => editors.activeCodeEditor() ?? null);
startEditors();
registerDefaultKeybindings(table);
startKeyboardDispatcher();

const frame = () => act(async () => void (await new Promise((done) => setTimeout(done, 30))));
const pressCmdW = () => act(() => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "w", code: "KeyW", keyCode: 87, metaKey: true, bubbles: true, cancelable: true })));

describe("⌘W", () => {
  it("closes a window that has shown no tab yet, though its group holds a Monaco editor (WB-11)", async () => {
    const root = document.body.appendChild(document.createElement("div"));
    render(h(EditorArea, {}), root);
    await frame();
    // The group's own editor, which Monaco counts as open.
    expect((StandaloneServices.get(ICodeEditorService) as unknown as { listCodeEditors(): unknown[] }).listCodeEditors()).toHaveLength(1);
    expect(contextKeyService().getContextKeyValue("editorIsOpen")).toBe(false);
    await pressCmdW();
    await frame();
    expect(closedWindow).toHaveBeenCalledTimes(1);
  });

  it("closes the tab first, then the window (WB-11)", async () => {
    closedWindow.mockClear();
    await act(async () => void (await editors.openFile(FILE, { preview: false })));
    await frame();
    expect(contextKeyService().getContextKeyValue("editorIsOpen")).toBe(true);
    await pressCmdW();
    await frame();
    expect(editors.activeGroup.peek().editors.peek()).toHaveLength(0);
    expect(closedWindow).not.toHaveBeenCalled();
    await pressCmdW();
    await frame();
    expect(closedWindow).toHaveBeenCalledTimes(1);
  });
});
