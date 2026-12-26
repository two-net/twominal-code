// @vitest-environment happy-dom
// The extensions that come with the app, as they are: every grammar, theme
// and language of them has to be usable. `npm run resources` fetches them;
// without them there is nothing to check here.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const ROOT = join(process.cwd(), "src-tauri/resources/extensions");

vi.mock("../../platform/ipc", () => ({
  errorMessage: String,
  readTextFile: async (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined),
}));
const warnings: string[] = vi.hoisted(() => []);
vi.mock("../output/output", () => ({ mainLog: { warn: (text: string) => warnings.push(text), error: (text: string) => warnings.push(text), info: () => undefined } }));

const { signal } = await import("@preact/signals");
const { setEditorSettings } = await import("../../editor-core/settings");
setEditorSettings({ get: () => undefined, onDidChange: () => ({ dispose: () => undefined }) } as never);
const { monaco, setEditorTheme, startMonaco } = await import("../../editor-core/monaco");
const { knownLanguages, languageFor } = await import("../../editor-core/languages");
const { scopesOf, setGrammarReporter, setWasmLoader, isGrammarFor } = await import("../../editor-core/textmate");
const { manifestId, readManifest } = await import("../../extension-host/manifest/manifest");
const { isBuiltin } = await import("../../extension-host/client/catalog");
const { TokenizationRegistry } = await import("monaco-editor/editor/common/languages");
const { parseLanguageConfiguration } = await import("../../editor-core/languageConfiguration");
const { colorThemes } = await import("../themes/themeService");
const { twominalDark } = await import("../themes/twominalDark");
const { startContributions } = await import("./contributions");
const { registerLanguagePoints } = await import("./languagePoints");
const { registerThemePoints } = await import("./themePoints");

const entries = existsSync(ROOT)
  ? readdirSync(ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(ROOT, d.name, "package.json")))
      .map(({ name }) => {
        const path = join(ROOT, name);
        const json = (file: string) => (existsSync(join(path, file)) ? (JSON.parse(readFileSync(join(path, file), "utf8")) as unknown) : undefined);
        const manifest = readManifest(json("package.json"), json("package.nls.json"))!;
        return { id: `vscode.${name}`, key: `vscode.${name}`, name, builtin: true, manifest, installed: { path } };
      })
  : [];
const enabled = signal(entries as never[]);

describe.skipIf(!entries.length)("the extensions that come with the app (EXT-5)", () => {
  beforeAll(async () => {
    setWasmLoader(async () => readFileSync(join(process.cwd(), "node_modules/vscode-oniguruma/release/onig.wasm")).buffer as ArrayBuffer);
    setGrammarReporter((text) => warnings.push(text));
    startMonaco(() => null);
    setEditorTheme(twominalDark);
    registerLanguagePoints();
    registerThemePoints();
    startContributions(enabled);
    await Promise.resolve();
  });
  afterAll(() => expect(warnings).toEqual([]));

  it("have the publisher that tells them from others", () => {
    expect(entries.map(({ manifest }) => manifestId(manifest)).filter((id) => !isBuiltin(id))).toEqual([]);
  });

  it("say which language a file is in, with VS Code's ids", () => {
    const of = (path: string, line?: string) => languageFor(path, line);
    expect(
      ["a.ts", "a.tsx", "a.js", "a.jsx", "a.py", "a.rs", "a.go", "a.sh", "a.yaml", "a.json", "tsconfig.json", "a.code-workspace", "Dockerfile", "Makefile", "a.md", "a.cpp", "a.h", "a.cs", "a.swift", "a.sql", "a.xml", "a.toml", "Cargo.lock", "a.vue"].map((name) => of(`/p/${name}`)),
    ).toEqual(["typescript", "typescriptreact", "javascript", "javascriptreact", "python", "rust", "go", "shellscript", "yaml", "json", "jsonc", "jsonc", "dockerfile", "makefile", "markdown", "cpp", "cpp", "csharp", "swift", "sql", "xml", "toml", "toml", undefined]);
    expect(of("/p/run", "#!/usr/bin/env python3")).toBe("python");
    expect(knownLanguages().length).toBeGreaterThan(60);
  });

  it("have grammars that all load", async () => {
    const languages = new Set(entries.flatMap(({ manifest }) => ((manifest.contributes.grammars ?? []) as { language?: string }[]).flatMap((g) => g.language ?? [])));
    expect(languages.size).toBeGreaterThan(60);
    for (const language of languages) {
      expect(isGrammarFor(language), language).toBe(true);
      const support = await TokenizationRegistry.getOrCreate(language);
      expect(support, language).not.toBeNull();
      const { tokens, endState } = support!.tokenizeEncoded("x = 1 // \"text\" # <a>", true, support!.getInitialState());
      expect(tokens.length, language).toBeGreaterThanOrEqual(2);
      expect(endState, language).toBeDefined();
    }
  }, 60_000);

  /** The pieces of some lines, each with its colour. */
  const colours = async (language: string, ...lines: string[]) => {
    const support = (await TokenizationRegistry.getOrCreate(language))!;
    const map = TokenizationRegistry.getColorMap() as unknown as { toString(): string }[];
    let state = support.getInitialState();
    return lines.flatMap((line) => {
      const { tokens, endState } = support.tokenizeEncoded(line, true, state);
      state = endState;
      return Array.from({ length: tokens.length / 2 }, (_, i) => [line.slice(tokens[2 * i], tokens[2 * i + 2] ?? line.length), String(map[(tokens[2 * i + 1] >>> 15) & 0x1ff])]);
    });
  };

  it("colour code with the theme's colours", async () => {
    const found = await colours("typescript", "// note", 'const answer: Thing = run("a\\n", 42);', "return `x${y}`;");
    const colour = (piece: string) => found.find(([text]) => text.trim() === piece)?.[1];
    expect([colour("// note"), colour("const"), colour("Thing"), colour("run"), colour('"a'), colour("\\n"), colour("42"), colour("return"), colour("y")]).toEqual([
      "#8b949e", "#ff7b72", "#4ec9b0", "#d2a8ff", "#a5d6ff", "#d7ba7d", "#b5cea8", "#c586c0", "#ffa657",
    ]);
    // Text that nothing says anything about has the editor's colour.
    expect(found.filter(([text]) => text === ";").every(([, c]) => c === twominalDark.colors["editor.foreground"])).toBe(true);
    // Another language inside one.
    const html = await colours("html", "<style>", "a { color: red }", "</style>");
    expect(html.find(([text]) => text.includes("color"))?.[1]).toBe("#9cdcfe");
    expect((await scopesOf("typescript", "let a"))[0]).toEqual({ text: "let", scopes: ["source.ts", "meta.var.expr.ts", "storage.type.ts"] });
  });

  it("colour TOML, which VS Code has no extension for", async () => {
    const [key, string, escape, number, date, comment, invalid] = ["#9cdcfe", "#a5d6ff", "#d7ba7d", "#b5cea8", "#79c0ff", "#8b949e", "#ffa198"];
    const colour = async (line: string) => Object.fromEntries((await colours("toml", line)).map(([text, c]) => [text.trim(), c]));
    expect(await colour("[package] # note")).toMatchObject({ package: key, "# note": comment });
    expect(await colour("size = 0xff")).toMatchObject({ size: key, "0xff": number });
    // Version 1.1 has more escapes, and times without seconds.
    expect(await colour(String.raw`"a b".c = "d\te\x61f\eg\qh"`)).toMatchObject({ '"a b"': key, c: key, '"d': string, "\\t": escape, "\\x61": escape, "\\e": escape, "\\q": invalid });
    for (const time of ["07:32", "07:32:00.5", "1979-05-27T07:32", "1979-05-27 07:32Z"]) expect(await colour(`at = ${time}`), time).toMatchObject({ [time]: date });
    // In Markdown, too.
    const embedded = await colours("markdown", "```toml", "size = 1", "```", "size = 1");
    expect(embedded.filter(([text]) => text.trim() === "size")).toEqual([["size", key]]);
    expect((await colours("markdown", "+++", "size = 1", "+++")).find(([text]) => text.trim() === "size")?.[1]).toBe(key);
  });

  it("have readable language configurations", () => {
    let files = 0;
    for (const { manifest, installed } of entries) {
      for (const { id, configuration } of (manifest.contributes.languages ?? []) as { id: string; configuration?: string }[]) {
        if (!configuration) continue;
        files++;
        expect(Object.keys(parseLanguageConfiguration(readFileSync(join(installed.path, configuration), "utf8"))).length, id).toBeGreaterThan(0);
      }
    }
    expect(files).toBeGreaterThan(50);
  });

  it("have themes that can all be read", async () => {
    const themes = colorThemes.value.filter((t) => !t.id.startsWith("Twominal"));
    expect(themes.length).toBe(19);
    for (const entry of themes) {
      await entry.load();
      const theme = entry.theme.value!;
      expect(theme, entry.id).toBeDefined();
      expect(theme.tokenColors.length, entry.id).toBeGreaterThan(5);
      expect(() => setEditorTheme(theme), entry.id).not.toThrow();
      // The engine's rows and Monaco's have to be the same, or every token has another's colour.
      const keyword = theme.tokenColors.findLast((rule) => [rule.scope].flat().includes("comment"))?.settings.foreground;
      if (keyword) expect((TokenizationRegistry.getColorMap() ?? []).map(String), entry.id).toContain(keyword);
    }
    setEditorTheme(twominalDark);
  });

  it("have no address of Microsoft's telemetry or experiments in their programs (SEC-3)", () => {
    const programs = entries.flatMap(({ installed }) => readdirSync(installed.path, { recursive: true, encoding: "utf8" }).filter((name) => /\.(c|m)?js$/.test(name)).map((name) => join(installed.path, name)));
    expect(programs.length).toBeGreaterThan(20);
    const reports = /applicationinsights|(?:dc\.services|vortex\.data|events\.data)\.(?:visualstudio|microsoft)\.com|exp-tas\.com/i;
    expect(programs.filter((path) => reports.test(readFileSync(path, "utf8")))).toEqual([]);
  });

  it("leave nothing behind when they are turned off", async () => {
    enabled.value = [];
    await new Promise((done) => setTimeout(done, 5));
    expect(isGrammarFor("typescript")).toBe(false);
    expect(languageFor("/p/a.tsx")).toBe("typescript");
    expect(colorThemes.value.map((t) => t.id)).toEqual(["Twominal Dark", "Twominal Light"]);
    // Monaco has no language with this id.
    expect(monaco.languages.getLanguages().some((l) => l.id === "shellscript")).toBe(false);
  });
});
