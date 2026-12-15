import { describe, expect, it } from "vitest";
import { settingSchema } from "../config/schema";
import { registerEditorSettings } from "./editorSettings";

describe("editor settings", () => {
  it("restores VS Code's defaults where Monaco's standalone build changes them", () => {
    registerEditorSettings();
    // Without the glyph margin there is nowhere to click to set a breakpoint.
    expect(settingSchema("editor.glyphMargin")?.default).toBe(true);
    expect(settingSchema("editor.wrappingIndent")?.default).toBe("same");
    expect(settingSchema("editor.autoIndent")?.default).toBe("full");
  });

  it("shows ligatures, in the font that comes with the app (FNT-3, FNT-5)", () => {
    registerEditorSettings();
    expect(settingSchema("editor.fontLigatures")?.default).toBe(true);
    expect(settingSchema("editor.fontFamily")?.default).toMatch(/^'Cascadia Code', .*monospace$/);
  });
});
