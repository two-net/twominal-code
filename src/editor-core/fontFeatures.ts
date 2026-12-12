// Font lists and OpenType features as text: reading `editor.fontFamily`, and
// writing CSS's `font-feature-settings` from the ligature switches and
// `twominal.font.features`. What the fonts really have is in fontProbe.ts.

/** The font that comes with the app (src/styles.css). */
export const CODE_FONT = "Cascadia Code";

/** Features by tag: on, off, or the number of an alternate. */
export type FontFeatures = Readonly<Record<string, boolean | number>>;

// As Monaco writes them: it compares with this "off" to skip work.
const LIGATURES_ON = '"liga" on, "calt" on';
const LIGATURES_OFF = '"liga" off, "calt" off';

const GENERIC = new Set(["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui", "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded", "math", "emoji", "fangsong"]);

/** The names in a CSS font-family list, in order, without their quotes. */
export function fontFamilies(list: string): string[] {
  const names: string[] = [];
  for (const [, double, single, bare] of list.matchAll(/"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^,"']+)/g)) {
    const name = double ?? single;
    const text = name !== undefined ? name.replace(/\\(.)/g, "$1") : bare.trim().replace(/\s+/g, " ");
    if (text) names.push(text);
  }
  return names;
}

/** Whether a name is one of CSS's own, such as `monospace`, which are never quoted. */
export function isGenericFamily(family: string): boolean {
  return GENERIC.has(family.toLowerCase());
}

/** A family's name as CSS takes it. */
export function cssFamily(family: string): string {
  return isGenericFamily(family) ? family : `"${family.replace(/["\\]/g, "\\$&")}"`;
}

function isFeature(tag: string, value: unknown): value is boolean | number {
  return /^[A-Za-z0-9]{4}$/.test(tag) && (typeof value === "boolean" || (Number.isInteger(value) && (value as number) >= 0));
}

/**
 * One font's entry in `twominal.font.features`, whatever the case of its
 * name. `key` is the name as the setting has it; anything that is not a
 * feature is left out.
 */
export function featuresOf(setting: unknown, family: string): { key: string; features: FontFeatures } {
  const entries = typeof setting === "object" && setting !== null ? Object.entries(setting) : [];
  const [key, value] = entries.find(([name]) => name === family) ?? entries.find(([name]) => name.toLowerCase() === family.toLowerCase()) ?? [family, undefined];
  const features: Record<string, boolean | number> = {};
  if (typeof value === "object" && value !== null) {
    for (const [tag, on] of Object.entries(value)) if (isFeature(tag, on)) features[tag] = on;
  }
  return { key, features };
}

/**
 * The value for `font-feature-settings`. `ligatures` is what the settings
 * hold: on, off, or VS Code's explicit list of features. In CSS the last
 * mention of a feature wins, so a font's own features can change what
 * "on" means for it, but nothing overrides "off".
 */
export function fontFeatureSettings(ligatures: unknown, features: FontFeatures = {}): string {
  const own = Object.entries(features).map(([tag, value]) => `"${tag}" ${value === true ? "on" : value === false ? "off" : value}`);
  if (!ligatures || ligatures === "false") return [...own, LIGATURES_OFF].join(", ");
  const base = typeof ligatures === "string" && ligatures !== "true" ? ligatures : LIGATURES_ON;
  return [base, ...own].join(", ");
}
