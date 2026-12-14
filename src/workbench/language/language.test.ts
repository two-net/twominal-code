import { describe, expect, it } from "vitest";
import { settingSchema } from "../config/schema";
import { registerLanguageSetting } from "./languageContribution";

describe("the setting for the language (ACC-5)", () => {
  it("is not shown while there is only English", () => {
    expect(settingSchema("twominal.language")).toMatchObject({ enum: ["system", "en"], hidden: true });
  });

  it("offers each language by its own name", () => {
    registerLanguageSetting(["de", "pt-br"]);
    expect(settingSchema("twominal.language")).toMatchObject({ enum: ["system", "en", "de", "pt-br"], enumLabels: ["System", "English", "Deutsch", "Português (Brasil)"], hidden: false, default: "system" });
  });
});
