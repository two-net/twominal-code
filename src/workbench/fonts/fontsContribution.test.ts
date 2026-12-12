import { beforeEach, describe, expect, it, vi } from "vitest";

const files = new Map<string, string>();
vi.mock("../../platform/ipc", () => ({
  readTextFile: async (path: string) => files.get(path) ?? null,
  writeTextFile: async (path: string, text: string) => void files.set(path, text),
  errorMessage: String,
}));
vi.mock("../commands", () => ({ registerCommand: vi.fn() }));
vi.mock("../notifications/notifications", () => ({ notifications: { info: vi.fn(), error: vi.fn() } }));

const { configuration } = await import("../config/configuration");
const { settingSchema } = await import("../config/schema");
const { featureItems, featureName, setFontFeature } = await import("./fontsContribution");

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
