import { afterEach, describe, expect, it } from "vitest";
import { language, list, number, plural, setLanguage, t, tIn, tParts } from "./l10n";

afterEach(() => setLanguage(undefined));

describe("texts in the user's language (ACC-5)", () => {
  it("are in English without a translation", () => {
    expect(language).toBe("en");
    expect(t("Cannot open {0}: {1}", "a.ts", "it is gone")).toBe("Cannot open a.ts: it is gone");
    expect([plural(1, "1 file", "{0} files"), plural(0, "1 file", "{0} files"), plural(2, "1 file in {1}", "{0} files in {1}", "src")]).toEqual(["1 file", "0 files", "2 files in src"]);
    expect([list(["a"]), list(["a", "b"]), list(["a", "b", "c"]), list(["a", "b"], "disjunction")]).toEqual(["a", "a and b", "a, b and c", "a or b"]);
    expect(number(1234.5)).toBe("1,234.5");
  });

  it("are those of the language, with the values where it wants them", () => {
    setLanguage({ language: "de", texts: { "Cannot open {0}: {1}": "{1}: {0} kann nicht geöffnet werden", Open: "Öffnen", "Open/state": "Offen", Close: "" } });
    expect(t("Cannot open {0}: {1}", "a.ts", "weg")).toBe("weg: a.ts kann nicht geöffnet werden");
    expect([t("Open"), tIn("state", "Open"), t("Close"), t("Save")]).toEqual(["Öffnen", "Offen", "Close", "Save"]);
    expect([list(["a", "b", "c"]), number(1234.5)]).toEqual(["a, b und c", "1.234,5"]);
  });

  it("have the plural forms of the language", () => {
    setLanguage({ language: "pl", texts: { "{0} files": { one: "{0} plik", few: "{0} pliki", many: "{0} plików", other: "{0} pliku" } } });
    expect([1, 3, 5, 22].map((n) => plural(n, "1 file", "{0} files"))).toEqual(["1 plik", "3 pliki", "5 plików", "22 pliki"]);
  });

  it("can have elements in them", () => {
    const link = { link: true };
    expect(tParts("See {0} for more.", link)).toEqual(["See ", link, " for more."]);
    expect(tParts("{0}", link)).toEqual([link]);
    setLanguage({ language: "de", texts: { "See {0} for more.": "Mehr steht in {0}." } });
    expect(tParts("See {0} for more.", link)).toEqual(["Mehr steht in ", link, "."]);
  });

  it("leaves a value alone that looks like a place for one", () => {
    expect(t("Run {0} in {1}", "{1}", "$&")).toBe("Run {1} in $&");
    expect(t("Braces {0}")).toBe("Braces {0}");
  });

  it("can be marked, to find what cannot be translated", () => {
    setLanguage({ language: "pseudo" });
    expect(language).toBe("en");
    expect(t("Open {0}", "a.ts")).toBe("⟦Öpéñ a.ts~~~⟧");
    expect(t("$(check) Set `a.b` in [settings](command:x)")).toMatch(/^⟦\$\(check\) Šéţ `a\.b` îñ \[šéţţîñğš\]\(command:x\)~+⟧$/);
    expect(plural(1, "1 file", "{0} files")).toMatch(/^⟦1 fîļé~+⟧$/);
    // The settings page shows the parts of a category by themselves.
    expect(t("Text Editor › Font")).toMatch(/^⟦[^⟦⟧]+⟧ › ⟦[^⟦⟧]+⟧$/);
  });
});
