import { beforeEach, describe, expect, it, vi } from "vitest";

const files = new Map<string, string>();
vi.mock("../../platform/ipc", () => ({
  readTextFile: async (path: string) => files.get(path) ?? null,
  writeTextFile: async (path: string, text: string) => void files.set(path, text),
  errorMessage: String,
  fontsList: async () => [
    { name: "Arial", monospaced: false },
    { name: "Cascadia Code", monospaced: true },
    { name: "Fira Code", monospaced: true },
    { name: "Menlo", monospaced: true },
    { name: "Not for pages", monospaced: true },
  ],
}));
vi.mock("../../editor-core/fontProbe", () => ({ isFontAvailable: (name: string) => name !== "Not for pages", fontFeatures: () => [] }));
interface Item {
  label: string;
  separator?: string;
}
interface Pick {
  items: Item[];
  active: Item | undefined;
  go(label: string | undefined): void;
}
const shown = vi.hoisted(() => ({ choose: (_pick: unknown): unknown => undefined }));
vi.mock("../quickinput/quickinput", () => ({
  quickInput: {
    pick: async (items: Item[], { activeItem, onActive }: { activeItem?: Item; onActive(item: Item | undefined): void }) => {
      const find = (label: unknown) => items.find((item) => item.label === label);
      return find(shown.choose({ items, active: activeItem, go: (label: string | undefined) => onActive(find(label)) } satisfies Pick));
    },
  },
}));
vi.mock("../commands", () => ({ registerCommand: vi.fn() }));
vi.mock("../notifications/notifications", () => ({ notifications: { info: vi.fn(), error: vi.fn() } }));

const { configuration } = await import("../config/configuration");
const { registerSettings, settingSchema } = await import("../config/schema");
const { setEditorSettings } = await import("../../editor-core/settings");
const { featureItems, featureName, selectFont, setFontFeature } = await import("./fontsContribution");

const USER = "/user/settings.json";
const KEY = "twominal.font.features";
const saved = () => JSON.parse(files.get(USER)!);

async function userSettings(settings: object): Promise<void> {
  files.set(USER, JSON.stringify(settings));
  await configuration.loadUser(USER);
}

describe("choosing a font's features (FNT-6)", () => {
  beforeEach(() => userSettings({}));

  it("is a setting of the user's alone", () => {
    expect(settingSchema(KEY)).toMatchObject({ type: "object", default: {}, scope: "application" });
  });

  it("lists features by name, ticked where they are on", () => {
    const items = featureItems("Cascadia Code", ["zero", "ss01", "cv02"], { "cascadia code": { zero: true, ss01: false } });
    expect(items.map((i) => [i.label, i.description, i.on])).toEqual([
      ["Slashed Zero", "zero", true],
      ["Stylistic Set 1", "ss01, cursive italic", false],
      ["Character Variant 2", "cv02", false],
    ]);
    // The notes are about that font only, and the list finds items by label.
    expect(featureItems("Fira Code", ["ss01"], {})[0].description).toBe("ss01");
    const tags = ["zero", "onum", "case", "salt", "dlig", "ss01", "ss19", "cv01", "cv19"];
    expect(new Set(tags.map(featureName)).size).toBe(tags.length);
  });

  it("turns features on for one font at a time", async () => {
    await setFontFeature("Cascadia Code", "zero", true);
    await setFontFeature("Fira Code", "ss01", true);
    await setFontFeature("Cascadia Code", "ss01", true);
    expect(saved()).toEqual({ [KEY]: { "Cascadia Code": { zero: true, ss01: true }, "Fira Code": { ss01: true } } });
  });

  it("uses the entry there is, whatever its case", async () => {
    await userSettings({ [KEY]: { "fira code": { ss01: true } } });
    await setFontFeature("Fira Code", "ss02", true);
    expect(saved()).toEqual({ [KEY]: { "fira code": { ss01: true, ss02: true } } });
  });

  it("leaves nothing behind when the last feature is turned off", async () => {
    await userSettings({ "editor.fontSize": 14, [KEY]: { "Cascadia Code": { zero: true, ss01: true }, "Fira Code": { ss01: true } } });
    await setFontFeature("Cascadia Code", "zero", false);
    expect(saved()[KEY]).toEqual({ "Cascadia Code": { ss01: true }, "Fira Code": { ss01: true } });
    await setFontFeature("Cascadia Code", "ss01", false);
    expect(saved()[KEY]).toEqual({ "Fira Code": { ss01: true } });
    await setFontFeature("Fira Code", "ss01", false);
    expect(saved()).toEqual({ "editor.fontSize": 14 });
  });
});

describe("choosing a font (SRS §4.4)", () => {
  const EDITOR = "editor.fontFamily";
  const TERMINAL = "terminal.integrated.fontFamily";
  const choose = (run: (pick: Pick) => string | undefined) => (shown.choose = (pick) => run(pick as Pick));
  registerSettings([
    { key: EDITOR, type: "string", default: "'Cascadia Code', Menlo, monospace", description: "", category: "" },
    { key: TERMINAL, type: "string", default: "", description: "", category: "" },
  ]);
  setEditorSettings(configuration);
  beforeEach(() => userSettings({}));

  it("shows those for code first, and each one in use while it is chosen", async () => {
    const seen: unknown[] = [];
    configuration.onDidChange((e) => e.affects("editor") && seen.push(configuration.get(EDITOR)));
    choose(({ items, active, go }) => {
      expect(items.map(({ label, separator }) => [label, separator])).toEqual([
        ["Cascadia Code", undefined],
        ["Fira Code", "monospaced fonts"],
        ["Menlo", undefined],
        ["Arial", "other fonts"],
      ]);
      expect(active?.label).toBe("Cascadia Code");
      go("Menlo");
      go("Fira Code");
      // Nothing is written on the way.
      expect(saved()).toEqual({});
      return "Fira Code";
    });
    await selectFont("editor");
    expect(saved()).toEqual({ [EDITOR]: "'Fira Code', 'Cascadia Code', monospace" });
    expect(configuration.get(EDITOR)).toBe("'Fira Code', 'Cascadia Code', monospace");
    expect(seen[0]).toBe("'Menlo', 'Cascadia Code', monospace");
  });

  it("goes back if nothing is chosen, and to the default with the app's own font", async () => {
    await userSettings({ [EDITOR]: "Menlo" });
    choose(({ active, go }) => (expect(active?.label).toBe("Menlo"), go("Arial"), undefined));
    await selectFont("editor");
    expect(configuration.get(EDITOR)).toBe("Menlo");
    choose(() => "Cascadia Code");
    await selectFont("editor");
    expect(saved()).toEqual({});
  });

  it("lets the terminal have the editor's font or its own", async () => {
    await userSettings({ [EDITOR]: "Menlo" });
    choose(({ active }) => (expect(active?.label).toBe("The Editor's Font"), "Cascadia Code"));
    await selectFont("terminal");
    expect(saved()).toEqual({ [EDITOR]: "Menlo", [TERMINAL]: "'Cascadia Code'" });
    choose(({ go }) => (go("The Editor's Font"), expect(configuration.get(TERMINAL)).toBe("Menlo"), "The Editor's Font"));
    await selectFont("terminal");
    expect(saved()).toEqual({ [EDITOR]: "Menlo" });
  });
});
