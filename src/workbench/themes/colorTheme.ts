// What a colour theme is: colours under VS Code's colour ids, and colours
// for syntax. The shipped themes and those of extensions have the same shape.

import type { EditorTheme } from "../../editor-core/monaco";

export type ColorThemeType = EditorTheme["type"];

export interface ColorTheme extends EditorTheme {
  /** What the settings say: VS Code's theme ids, such as "Twominal Dark". */
  readonly id: string;
  readonly label: string;
  /** Whether tokens from a language's program are coloured, unless the user says otherwise. */
  readonly semanticHighlighting?: boolean;
  /** Colours for those tokens, by selector, as the theme's author wrote them. */
  readonly semanticTokenColors?: Readonly<Record<string, unknown>>;
}

/** The appearance a theme is for. */
export type Slot = "dark" | "light";

export const slotOf = (theme: Pick<ColorTheme, "type">): Slot => (theme.type === "dark" || theme.type === "hcDark" ? "dark" : "light");

/** `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa`, as the long form; undefined for anything else. */
export function normalizeHex(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) return undefined;
  return value.length > 5 ? value : `#${[...value.slice(1)].map((c) => c + c).join("")}`;
}

/** Colours the editor and CSS can both use; the editor would show one it cannot read as red. */
export function normalizeColors(colors: Readonly<Record<string, unknown>>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [id, value] of Object.entries(colors)) {
    const hex = normalizeHex(value);
    if (hex) result[id] = hex;
  }
  return result;
}

const channels = (hex: string) => [1, 3, 5, 7].map((i) => (i < hex.length ? parseInt(hex.slice(i, i + 2), 16) : 255));

/** A long-form hex colour drawn on an opaque one: what the screen shows, opaque. */
export function over(top: string, bottom: string): string {
  const [r, g, b, a] = channels(top);
  const under = channels(bottom);
  return `#${[r, g, b].map((v, i) => Math.round((v! * a! + under[i]! * (255 - a!)) / 255).toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG 2's contrast ratio of two opaque long-form hex colours. */
export function contrastRatio(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = channels(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** A long-form hex colour at `alpha` times its opacity. */
export function withAlpha(hex: string, alpha: number): string {
  const own = hex.length === 9 ? parseInt(hex.slice(7), 16) / 255 : 1;
  return `${hex.slice(0, 7)}${Math.round(own * alpha * 255).toString(16).padStart(2, "0")}`;
}
