import { describe, expect, it } from "vitest";
import { cssFamily, featuresOf, fontFamilies, fontFeatureSettings } from "./fontFeatures";

describe("font lists", () => {
  it("reads quoted and bare names, as editor.fontFamily has them", () => {
    expect(fontFamilies("'Cascadia Code', Menlo, \"Courier New\", monospace")).toEqual(["Cascadia Code", "Menlo", "Courier New", "monospace"]);
    expect(fontFamilies("  Fira   Code ,, monospace ")).toEqual(["Fira Code", "monospace"]);
    // A comma or an escaped quote inside quotes belongs to the name.
    expect(fontFamilies(`'Mono, Wide', "It\\"s"`)).toEqual(["Mono, Wide", 'It"s']);
    expect(fontFamilies("")).toEqual([]);
  });

  it("quotes names for CSS, but not CSS's own", () => {
    expect(cssFamily("Fira Code")).toBe('"Fira Code"');
    expect(cssFamily('It"s')).toBe('"It\\"s"');
    expect(cssFamily("monospace")).toBe("monospace");
  });
});

describe("font features", () => {
  const setting = { "Fira Code": { ss01: true, zero: false, cv02: 3 }, Broken: { "a;b}": true, long1: true, ss02: "on", ss03: -1, ss04: 1.5 } };

  it("finds a font's entry whatever the case, as it is written in the setting", () => {
    expect(featuresOf(setting, "fira code")).toEqual({ key: "Fira Code", features: { ss01: true, zero: false, cv02: 3 } });
    expect(featuresOf(setting, "Menlo")).toEqual({ key: "Menlo", features: {} });
  });

  it("leaves out what is not a feature", () => {
    expect(featuresOf(setting, "Broken").features).toEqual({});
    for (const value of [undefined, null, "ss01", 5, { Menlo: null }, { Menlo: "ss01" }]) expect(featuresOf(value, "Menlo").features).toEqual({});
  });

  it("writes the switch as Monaco does when a font has no features", () => {
    expect(fontFeatureSettings(true)).toBe('"liga" on, "calt" on');
    expect(fontFeatureSettings(false)).toBe('"liga" off, "calt" off');
  });

  it("takes VS Code's string values", () => {
    expect(fontFeatureSettings("'calt', 'ss01'")).toBe("'calt', 'ss01'");
    expect(fontFeatureSettings("true")).toBe(fontFeatureSettings(true));
    for (const off of ["false", "", undefined]) expect(fontFeatureSettings(off)).toBe(fontFeatureSettings(false));
  });

  it("lets a font change what on means, and nothing override off", () => {
    expect(fontFeatureSettings(true, { calt: false, ss01: true, cv02: 3 })).toBe('"liga" on, "calt" on, "calt" off, "ss01" on, "cv02" 3');
    expect(fontFeatureSettings(false, { calt: true, zero: true })).toBe('"calt" on, "zero" on, "liga" off, "calt" off');
  });
});
