// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ColorTheme } from "./colorTheme";

const files = new Map<string, string>();
const appearanceSetMode = vi.fn(async (_mode: string) => undefined);
const setEditorTheme = vi.fn((_theme: { type: string; colors: Record<string, string> }) => undefined);
const info = vi.fn();
vi.mock("../../platform/ipc", () => ({
  readTextFile: async (path: string) => files.get(path) ?? null,
  writeTextFile: async (path: string, text: string) => void files.set(path, text),
  errorMessage: String,
  appearanceSetMode,
}));
vi.mock("../../editor-core/monaco", () => ({ setEditorTheme }));
vi.mock("../output/output", () => ({ mainLog: { error: vi.fn() } }));
vi.mock("../notifications/notifications", () => ({ notifications: { info } }));
const commands = new Map<string, () => unknown>();
vi.mock("../commands", () => ({
  registerCommand: (c: { id: string; run: () => unknown }) => void commands.set(c.id, c.run),
  executeCommand: (id: string) => commands.get(id)?.(),
}));

/** The system's appearance, as `prefers-color-scheme` gives it. */
const media = Object.assign(new EventTarget(), { matches: false });
window.matchMedia = () => media as unknown as MediaQueryList;
function systemIs(dark: boolean): void {
  media.matches = dark;
  media.dispatchEvent(new Event("change"));
}

const { configuration } = await import("../config/configuration");
const { settingSchema } = await import("../config/schema");
const { currentQuickInput, hideQuickInput } = await import("../quickinput/quickinput");
const service = await import("./themeService");
const { selectTheme, startThemes, themeItems } = await import("./themesContribution");
const { twominalDark } = await import("./twominalDark");
const { twominalLight } = await import("./twominalLight");

const USER = "/user/settings.json";
const WORKSPACE = "/work/.vscode/settings.json";
const midnight: ColorTheme = { id: "Midnight", label: "Midnight", type: "dark", colors: { "editor.background": "#000", "sideBar.background": "#010101" }, tokenColors: [], rules: [] };
const chalk: ColorTheme = { id: "Chalk", label: "Chalk", type: "light", colors: { "editor.background": "#ffffff" }, tokenColors: [], rules: [] };

async function userSettings(settings: object): Promise<void> {
  files.set(USER, JSON.stringify(settings));
  await configuration.loadUser(USER);
}
const saved = () => JSON.parse(files.get(USER) || "{}");
const css = () => document.getElementById("theme-colors")!.textContent!;
const lastEditorTheme = () => setEditorTheme.mock.lastCall![0];

let disposables: { dispose(): void }[] = [];

startThemes();

beforeEach(async () => {
  systemIs(false);
  await userSettings({});
  await configuration.loadWorkspace(undefined);
  disposables = [service.registerColorTheme(midnight), service.registerColorTheme(chalk)];
  appearanceSetMode.mockClear();
  info.mockClear();
});

afterEach(() => {
  hideQuickInput(false);
  for (const d of disposables) d.dispose();
});

describe("the appearance mode", () => {
  it("follows the system unless the user says otherwise (TH-1, TH-2)", async () => {
    expect(settingSchema(service.MODE_SETTING)?.default).toBe("system");
    expect(service.appearanceMode.value).toBe("system");
    await userSettings({ [service.MODE_SETTING]: "dark" });
    expect(service.appearanceMode.value).toBe("dark");
    expect(appearanceSetMode).toHaveBeenLastCalledWith("dark");
    await userSettings({ [service.MODE_SETTING]: "sepia" });
    expect(service.appearanceMode.value).toBe("system");
    expect(appearanceSetMode).toHaveBeenLastCalledWith("system");
  });

  it("is the user's, not a workspace's", async () => {
    files.set(WORKSPACE, JSON.stringify({ [service.MODE_SETTING]: "dark" }));
    await configuration.loadWorkspace(WORKSPACE);
    expect(service.appearanceMode.value).toBe("system");
  });

  it("is saved by its commands, the default as no setting (TH-1, TH-7)", async () => {
    await commands.get("twominal.appearance.useDark")!();
    expect(saved()).toEqual({ [service.MODE_SETTING]: "dark" });
    await commands.get("twominal.appearance.useSystem")!();
    expect(saved()).toEqual({});
    systemIs(true);
    await commands.get("workbench.action.toggleLightDarkThemes")!();
    expect(saved()).toEqual({ [service.MODE_SETTING]: "light" });
  });
});

describe("the theme of each appearance", () => {
  it("changes as the appearance does (TH-3)", () => {
    expect(service.activeTheme.value).toBe(twominalLight);
    expect(lastEditorTheme().type).toBe("light");
    systemIs(true);
    expect(service.activeTheme.value).toBe(twominalDark);
    expect(lastEditorTheme().colors["editor.background"]).toBe(twominalDark.colors["editor.background"]);
  });

  it("is the one its setting names (TH-6)", async () => {
    await userSettings({ [service.SLOT_SETTINGS.dark]: "Midnight", [service.SLOT_SETTINGS.light]: "Chalk" });
    expect(service.activeTheme.value.id).toBe("Chalk");
    systemIs(true);
    expect(service.activeTheme.value.id).toBe("Midnight");
    expect(lastEditorTheme().colors["editor.background"]).toBe("#000000");
    const [light, dark] = css().split("@media");
    expect(light).toContain("--wb-editor-bg: #ffffff;");
    expect(dark).toContain("--wb-sidebar-bg: #010101;");
  });

  it("is the shipped one when the named theme is missing or of the other kind", () => {
    const themes = service.colorThemes.value;
    expect(service.entryForSlot(themes, "dark", "Midnight")?.id).toBe("Midnight");
    for (const [slot, id] of [["dark", "Chalk"], ["light", "Dark Modern"], ["light", undefined]] as const) expect(service.entryForSlot(themes, slot, id)).toBeUndefined();
    expect(service.activeTheme.value).toBe(twominalLight);
  });

  it("is read when it is first used, with the shipped one until then (EXT-11)", async () => {
    let arrive = (_: ColorTheme) => {};
    const read = vi.fn(() => new Promise<ColorTheme>((resolve) => (arrive = resolve)));
    const broken = vi.fn(async (): Promise<ColorTheme> => Promise.reject(new Error("no such file")));
    disposables.push(service.registerColorTheme({ id: "Late", label: "Late", type: "dark", read }), service.registerColorTheme({ id: "Broken", label: "Broken", type: "light", read: broken }));
    expect(read).not.toHaveBeenCalled();
    systemIs(true);
    await userSettings({ [service.SLOT_SETTINGS.dark]: "Late", [service.SLOT_SETTINGS.light]: "Broken" });
    expect(service.activeTheme.value).toBe(twominalDark);
    arrive({ ...midnight, id: "Late", label: "Late" });
    await service.loadChosenThemes();
    expect(service.activeTheme.value).toMatchObject({ id: "Late", colors: { "editor.background": "#000000" } });
    expect(read).toHaveBeenCalledOnce();
    // One that cannot be read leaves the shipped one.
    systemIs(false);
    expect(service.activeTheme.value).toBe(twominalLight);
  });

  it("goes back to the shipped one when its theme is removed, and keeps the setting", async () => {
    systemIs(true);
    await userSettings({ [service.SLOT_SETTINGS.dark]: "Midnight" });
    expect(settingSchema(service.SLOT_SETTINGS.dark)?.enum).toEqual(["Twominal Dark", "Midnight"]);
    expect(settingSchema(service.SLOT_SETTINGS.light)?.enum).toEqual(["Twominal Light", "Chalk"]);
    disposables[0].dispose();
    expect(service.activeTheme.value).toBe(twominalDark);
    expect(settingSchema(service.SLOT_SETTINGS.dark)?.enum).toEqual(["Twominal Dark"]);
    expect(saved()).toEqual({ [service.SLOT_SETTINGS.dark]: "Midnight" });
  });
});

describe("the theme picker", () => {
  /** Opens the picker and waits for its items, as the widget shows them. */
  async function open() {
    const done = selectTheme();
    await vi.waitFor(() => expect(currentQuickInput.value!.items.value.length).toBeGreaterThan(0));
    const session = currentQuickInput.value!;
    const item = (label: string) => session.items.value.find((i) => i.label === label);
    return { done, session, item };
  }

  it("lists the themes of the appearance in use first", () => {
    const labels = (slot: "dark" | "light") => themeItems(service.colorThemes.value, slot).map((i) => [i.separator, i.label]);
    expect(labels("dark")).toEqual([["dark themes", "Midnight"], [undefined, "Twominal Dark"], ["light themes", "Chalk"], [undefined, "Twominal Light"]]);
    expect(labels("light")[0]).toEqual(["light themes", "Chalk"]);
  });

  it("starts at the theme in use, previews, and puts it back on Escape", async () => {
    const { done, session, item } = await open();
    expect(session.items.value[session.active.value].label).toBe("Twominal Light");
    session.onActiveChange(item("Midnight"));
    expect(service.activeTheme.value.id).toBe("Midnight");
    expect(css().split("@media")[0]).toContain("--wb-editor-bg: #000000;");
    hideQuickInput(false);
    await done;
    expect(service.activeTheme.value).toBe(twominalLight);
    expect(saved()).toEqual({});
  });

  it("saves to the appearance in use", async () => {
    const { done, session, item } = await open();
    session.onActiveChange(item("Chalk"));
    session.onAccept(item("Chalk"), { sideways: false });
    await done;
    expect(saved()).toEqual({ [service.SLOT_SETTINGS.light]: "Chalk" });
    expect(service.previewTheme.value).toBeUndefined();
    expect(service.activeTheme.value.id).toBe("Chalk");
    expect(info).not.toHaveBeenCalled();
  });

  it("saves a theme of the other appearance there, and offers to switch", async () => {
    const { done, session, item } = await open();
    session.onAccept(item("Midnight"), { sideways: false });
    await done;
    expect(saved()).toEqual({ [service.SLOT_SETTINGS.dark]: "Midnight" });
    expect(service.activeTheme.value).toBe(twominalLight);
    const [message, { actions }] = info.mock.lastCall!;
    expect(message).toBe("Midnight is now the theme for the Dark appearance.");
    expect(actions[0].label).toBe("Use Dark Appearance");
    await actions[0].run();
    expect(saved()[service.MODE_SETTING]).toBe("dark");
  });

  it("changes the workspace's choice if it has one", async () => {
    files.set(WORKSPACE, JSON.stringify({ [service.SLOT_SETTINGS.light]: "Chalk" }));
    await configuration.loadWorkspace(WORKSPACE);
    await service.chooseTheme(twominalLight);
    expect(JSON.parse(files.get(WORKSPACE)!)).toEqual({ [service.SLOT_SETTINGS.light]: "Twominal Light" });
    expect(saved()).toEqual({});
  });
});
