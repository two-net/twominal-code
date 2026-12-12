import { describe, expect, it } from "vitest";
import { twominalDark } from "./twominalDark";
import { monarchRules, opaque, readTheme, settingsFor, themeType } from "./themeFile";

const DARK = { id: "T", label: "T", type: "dark" } as const;
const read = (files: Record<string, string>) => async (path: string) => {
  if (!(path in files)) throw new Error(`${path} does not exist.`);
  return files[path];
};

describe("theme files (EXT-5)", () => {
  it("reads one that includes another", async () => {
    const theme = await readTheme(DARK, "/x/themes/dark.json", read({
      "/x/themes/dark.json": `{ "include": "./base/base.json", "colors": { "editor.background": "#111", "list.hoverBackground": "default", "bad": "red" },
        "tokenColors": [{ "scope": "comment, string", "settings": { "foreground": "#ffffff80", "fontStyle": "italic" } }], "semanticTokenColors": { "variable": "#123456" }, }`,
      "/x/themes/base/base.json": `{ /* old */ "colors": { "editor.background": "#222222", "list.hoverBackground": "#333333", "focusBorder": "#444444" },
        "tokenColors": [{ "settings": { "foreground": "#eeeeee" } }, { "scope": ["keyword"], "settings": { "foreground": "#ABCDEF" } }, { "scope": "nothing", "settings": {} }], "semanticHighlighting": true }`,
    }));
    expect(theme.colors).toEqual({ "editor.background": "#111111", "editor.foreground": "#eeeeee", focusBorder: "#444444" });
    expect(theme.tokenColors).toEqual([
      { scope: ["keyword"], settings: { foreground: "#abcdef" } },
      // Monaco's tokens cannot be transparent, so this is what it looks like.
      { scope: "comment, string", settings: { foreground: "#888888", fontStyle: "italic" } },
    ]);
    expect(theme).toMatchObject({ semanticHighlighting: true, semanticTokenColors: { variable: "#123456" } });
    expect(theme.rules).toContainEqual({ token: "keyword", foreground: "abcdef" });
    expect(theme.rules).toContainEqual({ token: "comment", foreground: "888888", fontStyle: "italic" });
  });

  it("reads TextMate's property lists, as a theme and as a part of one", async () => {
    const plist = `<?xml version="1.0"?><plist version="1.0"><dict><key>name</key><string>Old</string><key>settings</key><array>
      <dict><key>settings</key><dict><key>background</key><string>#101010</string><key>caret</key><string>#fff</string></dict></dict>
      <dict><key>scope</key><string>string</string><key>settings</key><dict><key>foreground</key><string>#AA0000</string></dict></dict></array></dict></plist>`;
    const expected = { colors: { "editor.background": "#101010", "editorCursor.foreground": "#ffffff" }, tokenColors: [{ scope: "string", settings: { foreground: "#aa0000" } }] };
    expect(await readTheme(DARK, "/x/old.tmTheme", read({ "/x/old.tmTheme": plist }))).toMatchObject(expected);
    expect(await readTheme(DARK, "/x/new.json", read({ "/x/new.json": '{ "tokenColors": "./old.tmTheme" }', "/x/old.tmTheme": plist }))).toMatchObject(expected);
  });

  it("gives up on a circle, and on what is no theme", async () => {
    await expect(readTheme(DARK, "/a.json", read({ "/a.json": '{ "include": "./b.json" }', "/b.json": '{ "include": "./a.json" }' }))).rejects.toThrow("includes itself");
    await expect(readTheme(DARK, "/a.json", read({ "/a.json": "[]" }))).rejects.toThrow("not a color theme");
    await expect(readTheme(DARK, "/a.json", read({}))).rejects.toThrow("does not exist");
  });

  it("knows the kinds of theme", () => {
    expect(["vs", "vs-dark", "hc-black", "hc-light", undefined].map(themeType)).toEqual(["light", "dark", "hcDark", "hcLight", "dark"]);
  });

  it("mixes transparent colours with what is behind them", () => {
    expect(opaque("#ff0000", "#000000")).toBe("#ff0000");
    expect(opaque("#ff000080", "#0000ff")).toBe("#80007f");
  });
});

describe("what a theme says about a scope", () => {
  it("takes the longest name, then the last rule, each setting for itself", () => {
    const rules = [
      { scope: ["keyword", "string"], settings: { foreground: "#111111", fontStyle: "bold" } },
      { scope: "keyword.control", settings: { foreground: "#222222" } },
      { scope: "keyword", settings: { foreground: "#333333" } },
      { scope: "source.js keyword.control", settings: { foreground: "#444444" } },
    ];
    expect(settingsFor(rules, "keyword.control.flow")).toEqual({ foreground: "#222222", fontStyle: "bold" });
    expect(settingsFor(rules, "keyword.operator")).toEqual({ foreground: "#333333", fontStyle: "bold" });
    expect(settingsFor(rules, "keywords")).toEqual({});
    expect(monarchRules([])).toEqual([]);
  });

  it("has a colour for the common names in the shipped theme", () => {
    for (const scope of ["comment.line", "string.quoted.single.ts", "keyword.control.flow", "entity.name.function.ts", "entity.name.type.class", "variable.other.readwrite", "constant.numeric.decimal", "entity.name.tag.html"]) {
      expect(settingsFor(twominalDark.tokenColors, scope).foreground, scope).toMatch(/^#/);
    }
  });
});
