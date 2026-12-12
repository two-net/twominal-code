import { describe, expect, it, vi } from "vitest";

vi.mock("../../platform/ipc", () => ({ errorMessage: String, readFile: async () => new Uint8Array(), readTextFile: async () => null, writeTextFile: async () => undefined }));

const { contributedIcons, iconCss, readProductIconTheme, registerIcons } = await import("./productIcons");

const family = (font: { path: string }) => `F(${font.path})`;

describe("the app's icons from extensions (EXT-5)", () => {
  it("are rules for their names", () => {
    const added = registerIcons([
      { id: "my-tool", description: "", look: { character: "\ue900", font: { path: "/e/a.woff" } } },
      { id: "my-bulb", description: "", look: "lightbulb" },
      { id: "my-other", description: "", look: "my-tool" },
      { id: "loop-a", description: "", look: "loop-b" },
      { id: "loop-b", description: "", look: "loop-a" },
      { id: "x{}body", description: "", look: "lightbulb" },
    ]);
    const css = iconCss(contributedIcons.value, undefined, family).split("\n");
    expect(css[0]).toBe('.codicon.codicon-my-tool::before { content: "\\e900 "; font-family: F(/e/a.woff); }');
    expect(css[1]).toMatch(/^\.codicon\.codicon-my-bulb::before \{ content: "\\[0-9a-f]+ "; font-family: codicon; \}$/);
    expect(css[2]).toContain('.codicon-my-other::before { content: "\\e900 "; font-family: F(/e/a.woff)');
    expect(css).toHaveLength(3);
    added.dispose();
    expect(contributedIcons.value.size).toBe(0);
  });

  it("take the looks of a theme", () => {
    const text = JSON.stringify({ fonts: [{ id: "one", src: [{ path: "./one.woff" }] }, { id: "two", src: [{ path: "./two.woff" }], weight: "bold" }], iconDefinitions: { add: { fontCharacter: "\\E001" }, close: { fontCharacter: '"; } body {', fontId: "two" }, "bad}": { fontCharacter: "x" } } });
    const theme = readProductIconTheme({ id: "p", label: "P" }, text, "/e/p.json", (path) => `/e/${path.replace("./", "")}`);
    const css = iconCss(new Map([["plus-like", { id: "plus-like", description: "", look: "add" }]]), theme, family).split("\n");
    expect(css).toHaveLength(3);
    expect(css[0]).toBe('.codicon.codicon-plus-like::before { content: "\\e001 "; font-family: F(/e/one.woff); }');
    expect(css[1]).toContain(".codicon-add::before");
    // Whatever the character is, it stays text.
    expect(css[2]).toMatch(/^\.codicon\.codicon-close::before \{ content: "(\\[0-9a-f]+ )+"; font-family: F\(\/e\/two\.woff\); \}$/);
  });
});
