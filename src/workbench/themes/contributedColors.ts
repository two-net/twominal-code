// Colours that extensions add, for their decorations and views. An extension
// says what each is without a theme's help, by the kind of theme: a colour,
// or the id of another one.

import { signal } from "@preact/signals";
import { toDisposable, type Disposable } from "../../base/event";
import { normalizeHex, type ColorTheme } from "./colorTheme";

export interface ContributedColor {
  id: string;
  description: string;
  defaults: { light?: string; dark?: string; highContrast?: string; highContrastLight?: string };
}

const colors = signal<readonly ContributedColor[]>([]);
export const allContributedColors = colors;

export function registerColors(added: readonly ContributedColor[]): Disposable {
  colors.value = [...colors.peek(), ...added];
  return toDisposable(() => (colors.value = colors.peek().filter((color) => !added.includes(color))));
}

const KINDS: Readonly<Record<ColorTheme["type"], (d: ContributedColor["defaults"]) => string | undefined>> = {
  dark: (d) => d.dark,
  light: (d) => d.light,
  hcDark: (d) => d.highContrast ?? d.dark,
  hcLight: (d) => d.highContrastLight ?? d.light,
};

/** What the added colours are in a theme. Reads a signal: whoever asks within an effect is told of new ones. */
export function contributedColors(theme: ColorTheme, shipped: ColorTheme): Record<string, string> {
  const known = new Map(colors.value.map((color) => [color.id, KINDS[theme.type](color.defaults)]));
  const resolve = (value: string | undefined, depth = 0): string | undefined => {
    if (!value || depth > 10) return undefined;
    return normalizeHex(value) ?? theme.colors[value] ?? resolve(known.get(value), depth + 1) ?? shipped.colors[value];
  };
  const result: Record<string, string> = {};
  for (const [id, value] of known) {
    const hex = resolve(value);
    if (hex) result[id] = hex;
  }
  return result;
}
