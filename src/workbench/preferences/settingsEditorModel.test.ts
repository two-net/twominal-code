import { describe, expect, it } from "vitest";
import type { SettingSchema } from "../config/schema";
import { filterSettings, parseSettingsQuery, settingLabel, tableOfContents, validateNumber, wordify } from "./settingsEditorModel";

const setting = (key: string, category: string, extra: Partial<SettingSchema> = {}): SettingSchema => ({
  key,
  category,
  type: "boolean",
  default: false,
  description: "",
  ...extra,
});

describe("settings editor", () => {
  it("names settings from their keys", () => {
    expect(wordify("fontSize")).toBe("Font Size");
    expect(wordify("useIgnoreFiles")).toBe("Use Ignore Files");
    expect(wordify("enableURLParsing")).toBe("Enable URL Parsing");
    expect(settingLabel("files.autoSave")).toEqual({ category: "Files", title: "Auto Save" });
    expect(settingLabel("search.quickOpen.includeHistory")).toEqual({ category: "Search › Quick Open", title: "Include History" });
  });

  it("builds a table of contents", () => {
    const toc = tableOfContents([
      setting("editor.fontSize", "Text Editor › Font"),
      setting("files.autoSave", "Text Editor › Files"),
      setting("editor.tabSize", "Text Editor"),
      setting("search.exclude", "Features › Search"),
    ]);
    expect(toc.map((n) => [n.label, n.count, n.children.map((c) => c.label)])).toEqual([
      ["Text Editor", 3, ["Font", "Files"]],
      ["Features", 1, ["Search"]],
    ]);
  });

  it("finds settings", () => {
    const all = [
      setting("files.autoSave", "Text Editor › Files", { type: "string", enum: ["off", "afterDelay"], description: "Controls auto save." }),
      setting("editor.tabSize", "Text Editor", { type: "number", scope: "language-overridable", description: "The number of spaces." }),
    ];
    const keys = (q: string, modified: string[] = []) => filterSettings(all, parseSettingsQuery(q), (k) => modified.includes(k)).map((s) => s.key);
    expect(keys("auto save")).toEqual(["files.autoSave"]);
    expect(keys("afterdelay")).toEqual(["files.autoSave"]);
    expect(keys("@modified", ["editor.tabSize"])).toEqual(["editor.tabSize"]);
    expect(keys("@lang:python")).toEqual(["editor.tabSize"]);
    expect(parseSettingsQuery("@lang:python tab").language).toBe("python");
    expect(keys("@id:files.autoSave")).toEqual(["files.autoSave"]);
  });

  it("validates numbers", () => {
    const size = setting("editor.fontSize", "Text Editor", { type: "integer", minimum: 6, maximum: 100 });
    expect(validateNumber(size, "14")).toEqual({ value: 14 });
    expect(validateNumber(size, "14.5").error).toMatch(/integer/);
    expect(validateNumber(size, "2").error).toMatch(/greater than or equal to 6/);
    expect(validateNumber(size, "x").error).toMatch(/must be a number/);
  });
});
