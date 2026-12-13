import { describe, expect, it } from "vitest";
import type { ColorTheme } from "./colorTheme";
import { fit, parseSelector, parseStyle, registerSemanticScopes, registerSemanticType, semanticColors } from "./semanticColors";
import { twominalDark } from "./twominalDark";

const theme = (semanticTokenColors: Record<string, unknown>, tokenColors: ColorTheme["tokenColors"] = []): ColorTheme => ({ id: "t", label: "t", type: "dark", colors: {}, rules: [], tokenColors, semanticHighlighting: true, semanticTokenColors });
const scope = (name: string, foreground: string, fontStyle?: string) => ({ scope: name, settings: { foreground, fontStyle } });

describe("selectors", () => {
  it("are a type, modifiers and a language", () => {
    expect(parseSelector("variable.readonly.static:java")).toEqual({ type: "variable", modifiers: ["readonly", "static"], language: "java" });
    expect(parseSelector("*.declaration")).toEqual({ type: "*", modifiers: ["declaration"], language: undefined });
    expect(parseSelector("not a selector")).toBeUndefined();
  });

  it("fit the better the more they say", () => {
    const token = { type: "class", modifiers: ["declaration", "static"], language: "java" };
    const of = (text: string) => fit(parseSelector(text)!, token);
    const order = ["*", "type", "class", "class:java", "class.static", "class.static.declaration"].map((text) => of(text)!);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect([of("class:go"), of("function"), of("class.readonly")]).toEqual([undefined, undefined, undefined]);
  });
});

describe("colours", () => {
  it("come from the theme's rules, each property from the one that fits best", () => {
    const { styleOf } = semanticColors(theme({ "*.deprecated": { strikethrough: true }, variable: "#ABCDEF", "variable.readonly": { foreground: "#111111", fontStyle: "bold" }, "variable.readonly:go": { italic: true } }), "#000000");
    expect(styleOf("variable", [], "ts")).toEqual({ foreground: "#abcdef" });
    expect(styleOf("variable", ["deprecated"], "ts")).toEqual({ foreground: "#abcdef", strikethrough: true });
    expect(styleOf("variable", ["readonly"], "go")).toEqual({ foreground: "#111111", bold: true, italic: true, underline: false, strikethrough: false });
    expect(styleOf("label", [], "go")).toBeUndefined();
  });

  it("else from the TextMate name for the same", () => {
    const { styleOf, colors } = semanticColors(theme({ parameter: { italic: true } }, [scope("variable", "#222222"), scope("support.function", "#333333"), scope("entity.name.type", "#444444")]), "#000000");
    expect(styleOf("parameter", [], "ts")).toEqual({ foreground: "#222222", italic: true });
    expect(styleOf("function", ["defaultLibrary"], "ts")).toEqual({ foreground: "#333333" });
    expect(styleOf("class", [], "ts")).toEqual({ foreground: "#444444" });
    expect(new Set(colors)).toEqual(new Set(["#222222", "#333333", "#444444"]));
  });

  it("know the types and names that extensions add", () => {
    const own = [registerSemanticType("component", "class"), registerSemanticScopes({ widget: ["entity.name.tag.widget"] }, "dart")];
    const tokenColors = [scope("entity.name.type", "#444444"), scope("entity.name.tag", "#555555")];
    const { styleOf } = semanticColors(theme({}, tokenColors), "#000000");
    expect(styleOf("component", [], "vue")).toEqual({ foreground: "#444444" });
    expect([styleOf("widget", [], "dart"), styleOf("widget", [], "go")]).toEqual([{ foreground: "#555555" }, undefined]);
    own.forEach((one) => one.dispose());
    expect(semanticColors(theme({}, tokenColors), "#000000").styleOf("widget", [], "dart")).toBeUndefined();
  });

  it("can be see-through in a theme, but not in the editor", () => {
    expect(parseStyle("#ffffff80", "#000000")).toEqual({ foreground: "#808080" });
    expect(parseStyle({ foreground: "red" }, "#000000")).toEqual({});
    expect(parseStyle(5, "#000000")).toBeUndefined();
  });

  it("are those of the syntax in our own themes", () => {
    const { wanted, styleOf } = semanticColors(twominalDark, "#000000");
    expect(wanted).toBe(true);
    for (const type of ["class", "function", "variable", "parameter", "property", "enumMember", "keyword"]) expect(styleOf(type, [], "ts")?.foreground, type).toMatch(/^#[0-9a-f]{6}$/i);
  });
});
