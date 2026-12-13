// Colours for what a language's program says a piece of text is: a parameter,
// a class of the standard library (SRS EXT-5, EXT-6). A theme colours these
// by selectors such as `variable.readonly:java`. Where it says nothing, the
// colour is that of the TextMate name that stands for the same.

import { signal } from "@preact/signals";
import { toDisposable, type Disposable } from "../../base/event";
import type { TokenStyle } from "../../editor-core/monaco";
import { normalizeHex, type ColorTheme } from "./colorTheme";
import { opaque, settingsFor } from "./themeFile";

/** `*` or a type, then modifiers, and perhaps a language. */
interface Selector {
  type: string;
  modifiers: readonly string[];
  language?: string;
}
const SELECTOR = /^(\*|[\w-]+)((?:\.[\w-]+)*)(?::([\w+#-]+))?$/;

export function parseSelector(text: string): Selector | undefined {
  const found = SELECTOR.exec(text.trim());
  if (!found) return undefined;
  return { type: found[1]!, modifiers: found[2]!.split(".").filter(Boolean), language: found[3] };
}

/** The type that a type is a kind of, as the API's documentation and extensions have it. */
const superTypes = new Map<string, string>([
  ...["class", "enum", "interface", "struct", "typeParameter"].map((type): [string, string] => [type, "type"]),
  ["method", "function"],
]);

/** How well a selector fits a token: the more it says, the better. Undefined if it does not fit. */
export function fit({ type, modifiers, language }: Selector, token: { type: string; modifiers: readonly string[]; language: string }): number | undefined {
  if (language !== undefined && language !== token.language) return undefined;
  if (!modifiers.every((modifier) => token.modifiers.includes(modifier))) return undefined;
  let closeness = 0;
  if (type !== "*") {
    let [own, steps]: [string | undefined, number] = [token.type, 0];
    // An extension may have made its types kinds of each other.
    while (own !== undefined && own !== type && steps < 10) [own, steps] = [superTypes.get(own), steps + 1];
    if (own !== type) return undefined;
    closeness = 100 - steps;
  }
  return modifiers.length * 100 + closeness + (language === undefined ? 0 : 10);
}

interface Fallback {
  selector: Selector;
  scopes: readonly string[];
}
const fallback = (scopes: Readonly<Record<string, readonly string[]>>, language?: string): Fallback[] =>
  Object.entries(scopes).flatMap(([text, names]) => {
    const selector = parseSelector(text);
    return selector ? [{ selector: { ...selector, language: selector.language ?? language }, scopes: names }] : [];
  });

/** The table in the API's guide to semantic highlighting, and the names that go without saying. */
const STANDARD = fallback({
  namespace: ["entity.name.namespace"],
  type: ["entity.name.type"],
  "type.defaultLibrary": ["support.type"],
  struct: ["storage.type.struct", "entity.name.type.struct"],
  class: ["entity.name.type.class"],
  "class.defaultLibrary": ["support.class"],
  interface: ["entity.name.type.interface"],
  enum: ["entity.name.type.enum"],
  function: ["entity.name.function"],
  "function.defaultLibrary": ["support.function"],
  method: ["entity.name.function.member"],
  macro: ["entity.name.function.preprocessor"],
  variable: ["variable.other.readwrite", "entity.name.variable"],
  "variable.readonly": ["variable.other.constant"],
  "variable.readonly.defaultLibrary": ["support.constant"],
  parameter: ["variable.parameter"],
  property: ["variable.other.property"],
  "property.readonly": ["variable.other.constant.property"],
  enumMember: ["variable.other.enummember"],
  event: ["variable.other.event"],
  decorator: ["entity.name.function.decorator"],
  comment: ["comment"],
  string: ["string"],
  keyword: ["keyword.control"],
  number: ["constant.numeric"],
  regexp: ["constant.regexp"],
  operator: ["keyword.operator"],
});
const contributed: Fallback[] = [];
/** Goes up when extensions change what tokens are. */
export const semanticVersion = signal(0);

/** A type of an extension's own. */
export function registerSemanticType(id: string, superType: string | undefined): Disposable {
  if (!superType) return { dispose: () => undefined };
  superTypes.set(id, superType);
  semanticVersion.value++;
  return toDisposable(() => {
    superTypes.delete(id);
    semanticVersion.value++;
  });
}

/** TextMate names for tokens, by selector. `language` is for all of them. */
export function registerSemanticScopes(scopes: Readonly<Record<string, readonly string[]>>, language?: string): Disposable {
  const added = fallback(scopes, language);
  contributed.push(...added);
  semanticVersion.value++;
  return toDisposable(() => {
    for (const one of added) contributed.splice(contributed.indexOf(one), 1);
    semanticVersion.value++;
  });
}

/** A theme's word for a style: a colour, or an object. */
export function parseStyle(value: unknown, background: string): TokenStyle | undefined {
  const given = typeof value === "string" ? { foreground: value } : value;
  if (typeof given !== "object" || given === null) return undefined;
  const { foreground, fontStyle, ...own } = given as Record<string, unknown>;
  const colour = normalizeHex(foreground);
  const flags = ["bold", "italic", "underline", "strikethrough"] as const;
  return {
    ...(colour && { foreground: opaque(colour, background) }),
    // `fontStyle` says all of them, so what it leaves out is off.
    ...(typeof fontStyle === "string" && Object.fromEntries(flags.map((flag) => [flag, fontStyle.split(/\s+/).includes(flag)]))),
    ...Object.fromEntries(flags.filter((flag) => typeof own[flag] === "boolean").map((flag) => [flag, own[flag]])),
  };
}

export interface SemanticColors {
  /** The theme wants them, unless the settings say otherwise. */
  readonly wanted: boolean;
  /** All colours that `styleOf` gives. */
  readonly colors: readonly string[];
  styleOf(type: string, modifiers: readonly string[], language: string): TokenStyle | undefined;
}

export function semanticColors(theme: ColorTheme, background: string): SemanticColors {
  const rules = Object.entries(theme.semanticTokenColors ?? {}).flatMap(([text, value]) => {
    const [selector, style] = [parseSelector(text), parseStyle(value, background)];
    return selector && style ? [{ selector, style }] : [];
  });
  const fallbacks = [...STANDARD, ...contributed].flatMap(({ selector, scopes }) => {
    for (const scope of scopes) {
      const style = parseStyle(settingsFor(theme.tokenColors, scope), background);
      if (style && Object.keys(style).length) return [{ selector, style }];
    }
    return [];
  });
  /** Each property from the rule that fits best; of two that fit alike, the later. */
  const merged = (from: readonly { selector: Selector; style: TokenStyle }[], token: Parameters<typeof fit>[1]): TokenStyle => {
    const found = from.flatMap(({ selector, style }) => {
      const score = fit(selector, token);
      return score === undefined ? [] : [{ score, style }];
    });
    return Object.assign({}, ...found.sort((a, b) => a.score - b.score).map(({ style }) => style));
  };
  return {
    wanted: theme.semanticHighlighting ?? false,
    colors: [...rules, ...fallbacks].flatMap(({ style }) => style.foreground ?? []),
    styleOf: (type, modifiers, language) => {
      const token = { type, modifiers, language };
      const style = { ...merged(fallbacks, token), ...merged(rules, token) };
      return Object.keys(style).length ? style : undefined;
    },
  };
}
