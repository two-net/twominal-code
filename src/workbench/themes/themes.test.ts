import { vs, vs_dark } from "monaco-editor/editor/standalone/common/themes";
import "monaco-editor/platform/theme/common/colors/editorColors";
import { describe, expect, it } from "vitest";
import { normalizeColors, normalizeHex, slotOf, withAlpha, type ColorTheme } from "./colorTheme";
import workbenchCss from "../workbench.css?raw";
import { twominalDark } from "./twominalDark";
import { twominalLight } from "./twominalLight";
import { editorColors, namedColors, resolveColor, textOnGraph, themeCss, WORKBENCH_COLORS } from "./workbenchColors";

type Rgba = [number, number, number, number];

function rgba(hex: string): Rgba {
  const part = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return [part(1), part(3), part(5), hex.length === 9 ? part(7) / 255 : 1];
}

/** `top` drawn on the opaque `bottom`, in whole steps as the screen and axe draw it: 4.517:1 in fractions can be 4.495:1 there. */
const over = (top: Rgba, bottom: Rgba): Rgba => [0, 1, 2].map((i) => Math.round(top[i] * top[3] + bottom[i] * (1 - top[3]))).concat(1) as Rgba;

/** WCAG 2's relative luminance. */
function luminance([r, g, b]: Rgba): number {
  const linear = [r, g, b].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

/** The contrast ratio of a colour on a stack of backgrounds, the lowest first. */
function contrast(text: string, ...backgrounds: string[]): number {
  const background = backgrounds.map(rgba).reduce((bottom, top) => over(top, bottom));
  const [a, b] = [luminance(over(rgba(text), background)), luminance(background)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const MINIMUM = 4.5;

for (const [theme, base] of [
  [twominalLight, vs],
  [twominalDark, vs_dark],
] as const) {
  describe(theme.label, () => {
    const color = (name: string) => {
      const ids = WORKBENCH_COLORS[name];
      expect(ids, name).toBeDefined();
      return resolveColor(theme, ...ids);
    };
    const expectReadable = (name: string, ...backgrounds: string[]) =>
      expect(contrast(color(name), ...backgrounds.map(color)), `${name} on ${backgrounds.join(" + ")}`).toBeGreaterThanOrEqual(MINIMUM);

    it("has every colour the workbench uses", () => {
      for (const [name, [id]] of Object.entries(WORKBENCH_COLORS)) expect(theme.colors[id], `${name}: ${id}`).toBeDefined();
    });

    it("has only colours the editor and CSS can both read", () => {
      expect(normalizeColors(theme.colors)).toEqual(theme.colors);
    });

    it("keeps body text at 4.5:1 or better (TH-5)", () => {
      for (const text of ["--wb-fg", "--wb-fg-muted"]) {
        for (const background of ["--wb-editor-bg", "--wb-sidebar-bg", "--wb-activitybar-bg", "--wb-panel-bg", "--wb-tab-bg", "--wb-tab-active-bg", "--wb-widget-bg", "--wb-input-bg"]) {
          expectReadable(text, background);
        }
        for (const selection of ["--wb-list-hover", "--wb-list-inactive", "--wb-list-active"]) {
          for (const background of ["--wb-sidebar-bg", "--wb-panel-bg", "--wb-widget-bg"]) expectReadable(text, background, selection);
        }
      }
    });

    it("keeps coloured text readable where it is shown", () => {
      for (const text of ["--wb-accent", "--wb-error", "--wb-warning", "--wb-info"]) {
        for (const background of ["--wb-editor-bg", "--wb-sidebar-bg", "--wb-panel-bg", "--wb-widget-bg"]) expectReadable(text, background);
      }
      for (const background of [["--wb-widget-bg"], ["--wb-widget-bg", "--wb-list-active"]]) expectReadable("--wb-highlight", ...background);
      const git = ["added", "modified", "deleted", "renamed", "untracked", "ignored", "stageModified", "stageDeleted", "conflicting"].map((s) => `--wb-git-${s}`);
      const debug = ["name", "string", "number", "boolean"].map((s) => `--wb-debug-${s}`);
      for (const text of [...git, ...debug]) {
        for (const selection of [[], ["--wb-list-inactive"], ["--wb-list-active"]]) expectReadable(text, "--wb-sidebar-bg", ...selection);
      }
      // The name of a branch on its badge in the Graph, in the colour of its branch or of its lane.
      const graph = Object.entries(textOnGraph(theme));
      expect(graph).toHaveLength(7);
      for (const [name, text] of graph) expect(contrast(text, color(name.replace(/-fg$/, ""))), name).toBeGreaterThanOrEqual(MINIMUM);
    });

    it("keeps the placeholder of an input readable, also where the input has no background of its own", () => {
      for (const background of ["--wb-input-bg", "--wb-sidebar-bg", "--wb-panel-bg", "--wb-widget-bg", "--wb-editor-bg"]) expectReadable("--wb-placeholder", background);
      expect(workbenchCss).toMatch(/^::placeholder \{\n  color: var\(--wb-placeholder\);/m);
    });

    it("gives check boxes its accent, on which their white tick can be seen in light", () => {
      expect(workbenchCss).toMatch(/^:root \{\n  accent-color: var\(--wb-accent\);/m);
      if (theme === twominalLight) expect(contrast("#ffffff", color("--wb-accent"))).toBeGreaterThanOrEqual(3);
    });

    it("keeps buttons and the status bar readable", () => {
      expectReadable("--wb-button-fg", "--wb-button-bg");
      expectReadable("--wb-button-fg", "--wb-button-hover");
      expectReadable("--wb-statusbar-debugging-fg", "--wb-statusbar-debugging-bg");
      for (const background of ["", "-warning", "-error", "-prominent"]) expectReadable("--wb-statusbar-fg", `--wb-statusbar${background}-bg`);
    });

    it("keeps the title bar readable, also in a window without the focus", () => {
      expectReadable("--wb-titlebar-fg", "--wb-titlebar-bg");
      expectReadable("--wb-titlebar-inactive-fg", "--wb-titlebar-inactive-bg");
      expectReadable("--wb-commandcenter-fg", "--wb-titlebar-bg", "--wb-commandcenter-bg");
    });

    it("keeps every syntax colour at 4.5:1 or better, on the current line too", () => {
      const rules = new Map<string, string>();
      for (const rule of [...base.rules, ...theme.rules]) if (rule.foreground && rule.token) rules.set(rule.token, rule.foreground);
      expect(rules.size).toBeGreaterThan(30);
      for (const [token, foreground] of rules) {
        for (const id of ["editor.background", "editor.lineHighlightBackground"]) {
          expect(contrast(`#${foreground}`, theme.colors["editor.background"], theme.colors[id]), `${token} on ${id}`).toBeGreaterThanOrEqual(MINIMUM);
        }
      }
    });

    it("does so for what TextMate grammars colour", () => {
      const used = theme.tokenColors.filter((rule) => rule.settings.foreground);
      expect(used.length).toBeGreaterThan(20);
      for (const { scope, settings } of used) {
        expect(settings.foreground, String(scope)).toMatch(/^#[0-9a-f]{6}$/);
        for (const id of ["editor.background", "editor.lineHighlightBackground"]) {
          expect(contrast(settings.foreground!, theme.colors["editor.background"], theme.colors[id]), `${scope} on ${id}`).toBeGreaterThanOrEqual(MINIMUM);
        }
      }
    });

    it("keeps a selected row readable in the editor's own lists", () => {
      const text = theme.colors["list.activeSelectionForeground"];
      expect(contrast(text, theme.colors["editorWidget.background"], theme.colors["list.activeSelectionBackground"])).toBeGreaterThanOrEqual(MINIMUM);
    });
  });
}

describe("theme CSS", () => {
  const css = themeCss(twominalLight, twominalDark);
  const [light, dark] = css.split("@media (prefers-color-scheme: dark)");

  it("defines each variable for both appearances", () => {
    for (const name of Object.keys(WORKBENCH_COLORS)) {
      expect(light).toContain(`  ${name}: ${resolveColor(twominalLight, ...WORKBENCH_COLORS[name])};`);
      expect(dark).toContain(`  ${name}: ${resolveColor(twominalDark, ...WORKBENCH_COLORS[name])};`);
    }
    for (const [name, text] of Object.entries(textOnGraph(twominalLight))) expect(light).toContain(`  ${name}: ${text};`);
    for (const [name, text] of Object.entries(textOnGraph(twominalDark))) expect(dark).toContain(`  ${name}: ${text};`);
  });

  it("defines every colour workbench.css uses", () => {
    // Those with a fallback of their own, and the two that quickDiff.ts sets.
    const used = [...workbenchCss.matchAll(/var\((--wb-[\w-]+)\)/g)].map((m) => m[1]).filter((name) => !name.startsWith("--wb-dirty-diff-"));
    expect(used.length).toBeGreaterThan(100);
    for (const name of new Set(used)) expect(WORKBENCH_COLORS, name).toHaveProperty(name);
  });
});

describe("a theme with few colours", () => {
  const sparse: ColorTheme = { id: "Sparse", label: "Sparse", type: "dark", colors: { "editor.background": "#101010", "editor.foreground": "#eeeeee" }, tokenColors: [], rules: [] };

  it("uses its nearest colour, then the shipped theme's for its appearance", () => {
    expect(resolveColor(sparse, ...WORKBENCH_COLORS["--wb-sidebar-bg"])).toBe("#101010");
    expect(resolveColor(sparse, ...WORKBENCH_COLORS["--wb-fg"])).toBe("#eeeeee");
    expect(resolveColor(sparse, ...WORKBENCH_COLORS["--wb-button-bg"])).toBe(twominalDark.colors["button.background"]);
    expect(resolveColor({ ...sparse, type: "hcLight" }, ...WORKBENCH_COLORS["--wb-button-bg"])).toBe(twominalLight.colors["button.background"]);
  });

  it("writes on each colour of the Graph so that it reads, also where its own colours do not", () => {
    // The fourth is drawn half on the side bar.
    const lanes = ["#dc267f", "#777777", "#ff0000", "#994f0080", "#00ff00"];
    const colors = { ...sparse.colors, ...Object.fromEntries(lanes.map((lane, i) => [`scmGraph.foreground${i + 1}`, lane])) };
    const texts = textOnGraph({ ...sparse, colors });
    lanes.forEach((lane, i) => expect(contrast(texts[`--wb-graph-${i + 1}-fg`]!, "#101010", lane), lane).toBeGreaterThanOrEqual(MINIMUM));
    // Neither #101010 nor #eeeeee reaches 4.5:1 on it.
    expect(texts["--wb-graph-1-fg"]).toBe("#000000");
    // Its own colours where one of them does.
    expect(texts["--wb-graph-5-fg"]).toBe("#101010");
  });

  it("gives the editor the colours of the workbench's decorations", () => {
    const colors = editorColors({ ...sparse, colors: { ...sparse.colors, "editorGutter.addedBackground": "#00ff00" } });
    expect(colors["editorOverviewRuler.addedForeground"]).toBe("#00ff0099");
    expect(colors["minimapGutter.addedBackground"]).toBe("#00ff00");
    expect(colors["editorGutter.deletedBackground"]).toBe(twominalDark.colors["editorGutter.deletedBackground"]);
    // Not the shipped theme's other colours: Monaco derives those from the theme.
    expect(colors["list.activeSelectionBackground"]).toBeUndefined();
  });

  it("has VS Code's colours for what an extension names and no theme here has, such as a merge conflict", () => {
    const of = (theme: ColorTheme) => ["merge.currentHeaderBackground", "merge.currentContentBackground", "merge.border"].map((id) => namedColors(theme)[id]);
    expect(of(sparse)).toEqual(["rgba(64, 200, 174, 0.5)", "rgba(64, 200, 174, 0.2)", undefined]);
    // The content's is made from the header's, which this theme has.
    expect(of({ ...sparse, colors: { ...sparse.colors, "merge.currentHeaderBackground": "#ff000080" } }).slice(0, 2)).toEqual(["#ff000080", "rgba(255, 0, 0, 0.2)"]);
    // With high contrast it is a line around it.
    expect(of({ ...sparse, type: "hcDark" })).toEqual([undefined, undefined, "#c3df6f"]);
    // What a theme says stays as it is.
    expect(namedColors(twominalDark)).toMatchObject(twominalDark.colors);
  });
});

describe("a comparison", () => {
  it("has VS Code's faint colours for the lines and stronger ones for the text in Twominal Dark (WB-9)", () => {
    // Without colours of their own the lines get Monaco's, which are much stronger.
    const { colors } = twominalDark;
    expect([colors["diffEditor.insertedLineBackground"], colors["diffEditor.removedLineBackground"]]).toEqual(["#347d3926", "#c93c3726"]);
    expect([colors["diffEditor.insertedTextBackground"], colors["diffEditor.removedTextBackground"]]).toEqual(["#57ab5a4d", "#f470674d"]);
  });
});

describe("theme colours", () => {
  it("reads the hex forms VS Code's themes use, and nothing else", () => {
    expect(normalizeHex("#abc")).toBe("#aabbcc");
    expect(normalizeHex("#abcd")).toBe("#aabbccdd");
    expect(normalizeHex("#A1B2C3")).toBe("#A1B2C3");
    for (const bad of ["red", "#12", "#12345", "rgba(0, 0, 0, 1)", "default", null, 7]) expect(normalizeHex(bad)).toBeUndefined();
    expect(normalizeColors({ a: "#fff", b: "default", c: null })).toEqual({ a: "#ffffff" });
  });

  it("scales opacity", () => {
    expect(withAlpha("#2090d3", 0.6)).toBe("#2090d399");
    expect(withAlpha("#2090d380", 0.5)).toBe("#2090d340");
  });

  it("puts high contrast themes in the slot they look like", () => {
    const type = (t: ColorTheme["type"]) => slotOf({ ...twominalDark, type: t });
    expect([type("dark"), type("hcDark"), type("light"), type("hcLight")]).toEqual(["dark", "dark", "light", "light"]);
  });
});
