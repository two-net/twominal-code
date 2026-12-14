// Reads colour themes as extensions bring them: VS Code's JSON, which can
// include another file, and TextMate's `.tmTheme` (SRS EXT-5, EXT-11).

import { parse, type ParseError } from "jsonc-parser";
import { parseRawGrammar } from "vscode-textmate";
import { t } from "../../base/l10n";
import { dirname, resolvePath } from "../../base/paths";
import type { TokenColor } from "../../editor-core/textmate";
import { normalizeHex, type ColorTheme } from "./colorTheme";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const string = (value: unknown) => (typeof value === "string" ? value : undefined);

/** How deep files may include each other: two that include one another would never end. */
const MAX_DEPTH = 10;

/** What the general settings of a TextMate theme are for VS Code. */
const GENERAL: Readonly<Record<string, string>> = {
  background: "editor.background",
  foreground: "editor.foreground",
  selection: "editor.selectionBackground",
  lineHighlight: "editor.lineHighlightBackground",
  caret: "editorCursor.foreground",
  invisibles: "editorWhitespace.foreground",
  guide: "editorIndentGuide.background1",
  findHighlight: "editor.findMatchHighlightBackground",
  findHighlightForeground: "editor.findMatchForeground",
};

interface Parts {
  colors: Record<string, string>;
  tokenColors: TokenColor[];
  semanticHighlighting: boolean | undefined;
  semanticTokenColors: Record<string, unknown>;
}

const decode = (text: string, path: string): Json => {
  // Anything that is not JSON is a property list, which the grammar parser reads as well.
  if (!/\.json[c]?$/i.test(path)) return parseRawGrammar(text, path) as unknown as Json;
  const errors: ParseError[] = [];
  const json = parse(text, errors, { allowTrailingComma: true }) as unknown;
  if (!isObject(json)) throw new Error(t("{0} is not a color theme.", path));
  return json;
};

/** The rules of a theme. Those without a scope are about the editor as a whole. */
function rules(value: unknown, parts: Parts): void {
  if (!Array.isArray(value)) return;
  for (const rule of value) {
    if (!isObject(rule) || !isObject(rule.settings)) continue;
    const { foreground, background, fontStyle } = rule.settings;
    const scope = string(rule.scope) ?? (Array.isArray(rule.scope) ? rule.scope.filter((s): s is string => typeof s === "string") : undefined);
    if (scope === undefined) {
      for (const [key, id] of Object.entries(GENERAL)) {
        const hex = normalizeHex(rule.settings[key]);
        if (hex) parts.colors[id] ??= hex;
      }
      continue;
    }
    const settings = {
      ...(normalizeHex(foreground) ? { foreground: normalizeHex(foreground) } : {}),
      ...(normalizeHex(background) ? { background: normalizeHex(background) } : {}),
      ...(typeof fontStyle === "string" ? { fontStyle } : {}),
    };
    if (Object.keys(settings).length) parts.tokenColors.push({ scope, settings });
  }
}

async function readParts(path: string, read: (path: string) => Promise<string>, depth: number): Promise<Parts> {
  if (depth > MAX_DEPTH) throw new Error(t("{0} includes itself.", path));
  const json = decode(await read(path), path);
  const beside = (file: string) => resolvePath(dirname(path), file);
  const include = string(json.include);
  const parts: Parts = include ? await readParts(beside(include), read, depth + 1) : { colors: {}, tokenColors: [], semanticHighlighting: undefined, semanticTokenColors: {} };
  for (const [id, value] of Object.entries(isObject(json.colors) ? json.colors : {})) {
    const hex = normalizeHex(value);
    if (hex) parts.colors[id] = hex;
    // Back to what VS Code has without a theme.
    else if (value === "default") delete parts.colors[id];
  }
  const tokens = json.tokenColors ?? json.settings;
  if (typeof tokens === "string") {
    const other = decode(await read(beside(tokens)), beside(tokens));
    rules(other.settings ?? other.tokenColors, parts);
  } else rules(tokens, parts);
  if (typeof json.semanticHighlighting === "boolean") parts.semanticHighlighting = json.semanticHighlighting;
  if (isObject(json.semanticTokenColors)) Object.assign(parts.semanticTokenColors, json.semanticTokenColors);
  return parts;
}

/** A colour drawn on an opaque one, as `#rrggbb`. Monaco's tokens have no transparency. */
export function opaque(hex: string, background: string): string {
  if (hex.length < 9) return hex.toLowerCase();
  const part = (text: string, i: number) => parseInt(text.slice(i, i + 2), 16);
  const alpha = part(hex, 7) / 255;
  return `#${[1, 3, 5].map((i) => Math.round(part(hex, i) * alpha + part(background, i) * (1 - alpha)).toString(16).padStart(2, "0")).join("")}`;
}

/** Monaco's names for pieces of text, and the TextMate scope that is nearest. */
const MONARCH: Readonly<Record<string, string>> = {
  comment: "comment",
  "comment.doc": "comment.block.documentation",
  string: "string.quoted",
  "string.escape": "constant.character.escape",
  "string.key.json": "support.type.property-name.json",
  "string.value.json": "string.quoted.double.json",
  number: "constant.numeric",
  regexp: "string.regexp",
  keyword: "keyword",
  "keyword.flow": "keyword.control",
  "keyword.json": "constant.language",
  operator: "keyword.operator",
  delimiter: "punctuation.separator",
  type: "entity.name.type",
  "type.identifier": "entity.name.type",
  variable: "variable.other",
  "variable.parameter": "variable.parameter",
  "variable.predefined": "variable.language",
  constant: "constant.language",
  annotation: "entity.name.function.decorator",
  key: "support.type.property-name",
  tag: "entity.name.tag",
  metatag: "entity.name.tag",
  "attribute.name": "entity.other.attribute-name",
  "attribute.value": "string.quoted",
  "attribute.value.number": "constant.numeric",
  invalid: "invalid",
  predefined: "support.function",
};

/** What a theme says about one scope: the longest name counts, then the rule that comes last. */
export function settingsFor(tokenColors: readonly TokenColor[], scope: string): TokenColor["settings"] {
  const found: { foreground?: string; fontStyle?: string } = {};
  const length = { foreground: -1, fontStyle: -1 };
  for (const rule of tokenColors) {
    const selectors = (typeof rule.scope === "string" ? rule.scope.split(",") : (rule.scope ?? [])).flatMap((s) => s.split(",")).map((s) => s.trim());
    for (const selector of selectors) {
      if (!selector || (scope !== selector && !scope.startsWith(`${selector}.`))) continue;
      for (const key of ["foreground", "fontStyle"] as const) {
        if (rule.settings[key] === undefined || selector.length < length[key]) continue;
        length[key] = selector.length;
        found[key] = rule.settings[key];
      }
    }
  }
  return found;
}

/** The nearest a theme comes to Monaco's own languages. */
export function monarchRules(tokenColors: readonly TokenColor[]): ColorTheme["rules"] {
  return Object.entries(MONARCH).flatMap(([token, scope]) => {
    const { foreground, fontStyle } = settingsFor(tokenColors, scope);
    if (!foreground && fontStyle === undefined) return [];
    return [{ token, ...(foreground ? { foreground: foreground.slice(1) } : {}), ...(fontStyle === undefined ? {} : { fontStyle }) }];
  });
}

/** VS Code's names for the kinds of theme, in a manifest. */
const TYPES: Readonly<Record<string, ColorTheme["type"]>> = { vs: "light", "vs-dark": "dark", "hc-black": "hcDark", "hc-light": "hcLight" };
export const themeType = (uiTheme: unknown): ColorTheme["type"] => TYPES[String(uiTheme)] ?? "dark";

/** Reads a theme with all it includes. */
export async function readTheme(theme: Pick<ColorTheme, "id" | "label" | "type">, path: string, read: (path: string) => Promise<string>): Promise<ColorTheme> {
  const parts = await readParts(path, read, 0);
  const dark = theme.type === "dark" || theme.type === "hcDark";
  const background = parts.colors["editor.background"]?.slice(0, 7) ?? (dark ? "#1e1e1e" : "#ffffff");
  const tokenColors = parts.tokenColors.map(({ scope, settings }) => ({
    scope,
    settings: { ...settings, ...(settings.foreground ? { foreground: opaque(settings.foreground, background) } : {}), ...(settings.background ? { background: opaque(settings.background, background) } : {}) },
  }));
  return {
    ...theme,
    colors: parts.colors,
    tokenColors,
    rules: monarchRules(tokenColors),
    semanticHighlighting: parts.semanticHighlighting ?? false,
    semanticTokenColors: parts.semanticTokenColors,
  };
}
