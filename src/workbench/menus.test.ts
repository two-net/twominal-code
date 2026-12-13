// @vitest-environment happy-dom
// Menus, commands and keys of extensions, with Monaco's real registries.
import { computed, signal } from "@preact/signals";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MenuId, MenuRegistry } from "monaco-editor/platform/actions/common/actions";

const native = vi.hoisted(() => ({ shown: [] as Record<string, unknown>[] }));
vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: async ({ items }: { items: Record<string, unknown>[] }) => ((native.shown = items), { popup: async () => undefined, close: async () => undefined }) } }));
vi.mock("@tauri-apps/api/core", async (original) => ({ ...(await original<object>()), invoke: async () => undefined }));
window.matchMedia = () => Object.assign(new EventTarget(), { matches: false }) as unknown as MediaQueryList;
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => undefined, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } } } });

const { setOS } = await import("../base/os");
setOS("macos");
const { keybindingService, startServices } = await import("./services");
const { monacoNotificationBridge } = await import("./notifications/notifications");
startServices({ notificationService: monacoNotificationBridge });
const { createContextKey } = await import("./context");
const { configuration } = await import("./config/configuration");
const { registerSettings } = await import("./config/schema");
const { executeCommand, registerCommand } = await import("./commands");
const { compareGroups, contextMenu, holds, menuItems, menusVersion, paletteCommands, registerMenuItems, registerSubmenu, setActiveContext, startMenus } = await import("./menus");
const { showContextMenu } = await import("./ui/contextMenu");
const { registerCommandPoints, setCommandRunner, commandIcon, menuGroup } = await import("./extensions/commandPoints");
const { startContributions } = await import("./extensions/contributions");
const { keybindingRows, filterRows } = await import("./keybindings/keybindingsEditorModel");
const { registerDefaultKeybindings } = await import("./keybindings/defaults");
startMenus();
registerCommandPoints();

const own = (id: string, title = id, more = {}) => registerCommand({ id, title, run: () => undefined, ...more });
const item = (label: string) => ({ label, choice: () => undefined });
const labels = (items: readonly unknown[]) => items.map((item) => (typeof item === "string" ? item : (item as { label: string }).label));

describe("when clauses", () => {
  it("know the app's settings (EXT-5)", () => {
    registerSettings([{ key: "menu.test", type: "string", default: "a", description: "", category: "Test" }]);
    expect(holds("config.menu.test == a")).toBe(true);
    registerSettings([{ key: "menu.test", type: "string", default: "b", description: "", category: "Test" }]);
    expect(holds("config.menu.test == a")).toBe(false);
    expect(configuration.get("menu.test")).toBe("b");
  });

  it("look at what the menu is about first", () => {
    const key = createContextKey("menuTest", "window");
    expect(holds("menuTest == window")).toBe(true);
    expect(holds("menuTest == window", { menuTest: "row" })).toBe(false);
    expect(holds("menuTest == row && other =~ /^x/", { menuTest: "row", other: "xy" })).toBe(true);
    expect(holds(undefined)).toBe(true);
    key.reset();
  });
});

describe("menus", () => {
  beforeEach(() => void setActiveContext(() => undefined));

  it("put the items of extensions into the groups of the place (EXT-5)", () => {
    const added = [own("m.cut"), own("m.first"), own("m.late"), own("m.hidden"), own("m.off", "m.off", { precondition: "never" })];
    added.push(
      registerMenuItems("test/context", [
        { command: "m.late", group: "z_mine", order: 2 },
        { command: "m.off", group: "z_mine", order: 1 },
        { command: "m.cut", group: "5_edit" },
        { command: "m.first", group: "navigation" },
        { command: "m.hidden", when: "kind == folder" },
        { command: "m.unknown" },
      ]),
    );
    const menu = () => contextMenu("test/context", [item("Open"), { group: "5_edit" }, item("Copy"), { group: "7_end" }, item("Delete")], { context: { kind: "file" }, args: ["x"] });
    expect(labels(menu())).toEqual(["-", "Open", "m.first", "-", "Copy", "m.cut", "-", "Delete", "-", "m.off", "m.late"]);
    expect(menu().find((item) => typeof item === "object" && "label" in item && item.label === "m.off")).toMatchObject({ enabled: false, command: "m.off", args: ["x"] });
    const before = menusVersion.value;
    added.forEach((one) => one.dispose());
    expect(menusVersion.value).toBeGreaterThan(before);
    expect(labels(menu())).toEqual(["-", "Open", "-", "Copy", "-", "Delete"]);
  });

  it("have submenus, also as the system shows them, but none without end", async () => {
    const run = vi.fn();
    const added = [registerCommand({ id: "s.run", title: "Run It", run }), registerSubmenu({ id: "s.more", label: "More" }), registerSubmenu({ id: "s.empty", label: "Empty" })];
    added.push(registerMenuItems("s.more", [{ command: "s.run" }, { submenu: "s.more" }]), registerMenuItems("test/sub", [{ submenu: "s.more", group: "a" }, { submenu: "s.empty", group: "a" }]));
    await showContextMenu(contextMenu("test/sub", [item("Own")], { args: [1, 2] }));
    expect(native.shown).toMatchObject([{ text: "Own" }, { item: "Separator" }, { text: "More", items: [{ text: "Run It" }] }]);
    (native.shown[2]!.items as { action: () => void }[])[0]!.action();
    await vi.waitFor(() => expect(run).toHaveBeenCalledWith(1, 2));
    added.forEach((one) => one.dispose());
  });

  it("are told when a context key they use changes", () => {
    const key = createContextKey("menuKeyUsed", false);
    const other = createContextKey("menuKeyUnused", false);
    const added = registerMenuItems("test/keys", [{ command: "x", when: "menuKeyUsed" }]);
    const before = menusVersion.value;
    other.set(true);
    expect(menusVersion.value).toBe(before);
    key.set(true);
    expect(menusVersion.value).toBe(before + 1);
    added.dispose();
  });

  it("order groups as VS Code does", () => {
    expect(["", "z", "1_a", "navigation", "2"].sort(compareGroups)).toEqual(["navigation", "1_a", "2", "z", ""]);
    expect([menuGroup("navigation@2"), menuGroup("a@b@-1.5"), menuGroup("x"), menuGroup(undefined)]).toEqual([
      { group: "navigation", order: 2 },
      { group: "a@b", order: -1.5 },
      { group: "x", order: undefined },
      { group: undefined, order: undefined },
    ]);
  });
});

describe("what a manifest declares", () => {
  const contributes = {
    menus: {
      "editor/context": [{ command: "ext.go", group: "1_x@3", when: "editorLangId == go" }, { submenu: "ext.sub" }],
      "ext.sub": [{ command: "ext.go" }],
      "explorer/context": [{ command: "ext.go", alt: "ext.other" }],
      commandPalette: [{ command: "ext.other", when: "false" }, { command: "ext.go", when: "editorLangId == go" }],
    },
    submenus: [{ id: "ext.sub", label: "Sub" }],
    commands: [{ command: "ext.go", title: "Go", category: "Ext", icon: "$(play)" }, { command: "ext.other", title: "Other", enablement: "ready" }, { command: "app.own", title: "Stolen" }, { title: "No id" }],
    keybindings: [{ command: "ext.go", key: "ctrl+shift+g", mac: "cmd+shift+9", when: "editorTextFocus" }, { command: "ext.other", linux: "ctrl+1" }, { command: "ext.other", key: "bogus+q" }],
  };
  const entry = { id: "pub.ext", key: "pub.ext", name: "Ext", builtin: false, installed: { path: "/x/pub.ext-1" }, manifest: { contributes } };
  const enabled = signal<unknown[]>([]);
  startContributions(computed(() => enabled.value as never));

  it("does nothing while there is no program to run", () => {
    enabled.value = [entry];
    expect(menuItems("explorer/context")).toEqual([]);
    expect(paletteCommands().map((c) => c.id)).not.toContain("ext.go");
    enabled.value = [];
  });

  it("is in menus, the palette and the keys, and goes with the extension (EXT-5)", async () => {
    const ran = vi.fn(async () => "done");
    setCommandRunner(ran);
    own("app.own", "Own");
    own("app.nine", "Nine");
    registerDefaultKeybindings([{ command: "app.nine", key: "cmd+shift+9" }]);
    enabled.value = [entry];
    expect(menuItems("explorer/context")).toEqual([{ label: "Go", icon: "play", group: "", order: 0, command: "ext.go", alt: "ext.other", enabled: true }]);
    await expect(executeCommand("ext.go", 7)).resolves.toBe("done");
    expect(ran).toHaveBeenCalledWith("pub.ext", "ext.go", [7]);

    // The palette looks at the active editor.
    const palette = () => paletteCommands().map((c) => c.id);
    expect(palette()).not.toContain("ext.go");
    setActiveContext(() => ({ getContextKeyValue: (key: string) => (key === "editorLangId" ? "go" : undefined) }) as never);
    expect(palette()).toContain("ext.go");
    expect(palette()).not.toContain("ext.other");
    expect(paletteCommands().find((c) => c.id === "app.own")?.title).toBe("Own");

    const monacoItems = (MenuRegistry as unknown as { getMenuItems(menu: MenuId): { command?: { id: string }; title?: string }[] }).getMenuItems(MenuId.EditorContext);
    expect(monacoItems.some((item) => item.command?.id === "ext.go")).toBe(true);
    expect(monacoItems.some((item) => item.title === "Sub")).toBe(true);

    // The extension's key is over the app's, and the editor says whose it is.
    const rows = keybindingRows();
    expect(rows.filter((row) => row.command === "ext.go")).toMatchObject([{ key: "shift+cmd+9", when: "editorTextFocus", source: "Ext", isDefault: true, title: "Ext: Go" }]);
    expect(filterRows(rows, "@source:extension").map((row) => row.command)).toEqual(["ext.go"]);
    const order = keybindingService().getKeybindings().map((item) => item.command);
    expect(order.indexOf("ext.go")).toBeGreaterThan(order.indexOf("app.nine"));

    enabled.value = [];
    expect(menuItems("explorer/context")).toEqual([]);
    expect(palette()).not.toContain("ext.go");
    expect(keybindingRows().some((row) => row.command === "ext.go")).toBe(false);
    setCommandRunner(undefined);
  });

  it("can have pictures for the two appearances", () => {
    const extension = { file: (path: unknown) => (typeof path === "string" ? `/x/${path}` : undefined) };
    expect([commandIcon(extension, "$(sync~spin)"), commandIcon(extension, "a.svg"), commandIcon(extension, { light: "l.svg", dark: "d.svg" }), commandIcon(extension, { dark: "d.svg" }), commandIcon(extension, undefined)]).toEqual([
      "sync",
      { light: "/x/a.svg", dark: "/x/a.svg" },
      { light: "/x/l.svg", dark: "/x/d.svg" },
      { light: "/x/d.svg", dark: "/x/d.svg" },
      undefined,
    ]);
  });
});
