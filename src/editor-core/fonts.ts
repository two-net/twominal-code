// The fonts code is shown in: the one that comes with the app, and the
// features of whichever font the settings choose.

import { CODE_FONT, cssFamily, featuresOf, fontFamilies, fontFeatureSettings } from "./fontFeatures";
import { isFontAvailable } from "./fontProbe";
import { settings } from "./settings";

export const FONT_FEATURES_SETTING = "twominal.font.features";
/** The editor's font size, the same on each system. Monaco's own is 12 on macOS and 14 elsewhere. */
export const FONT_SIZE = 13;

/**
 * Loads the app's own font. Monaco and xterm measure a font once, when they
 * first use it, so this has to be done before either is shown.
 */
export async function loadCodeFont(): Promise<void> {
  // Each file has every weight.
  const faces = await Promise.all(["", "italic "].map((style) => document.fonts.load(`${style}12px ${cssFamily(CODE_FONT)}`)));
  if (faces.some((found) => found.length === 0)) throw new Error(`${CODE_FONT} is not in the style sheet.`);
}

/** The first font of a list that this computer has: the one its text is shown in. */
export function fontInUse(list: string): string | undefined {
  return fontFamilies(list).find(isFontAvailable);
}

/** `font-feature-settings` for a font list, from a ligature setting and the features chosen for the font in use. */
export function featureSettingsFor(list: string, ligatures: unknown): string {
  const family = fontInUse(list);
  return fontFeatureSettings(ligatures, family ? featuresOf(settings().get(FONT_FEATURES_SETTING), family).features : undefined);
}

/** The font of the editor, and of code anywhere else but the terminal. */
export function codeFont(): { family: string; features: string } {
  const family = settings().get<string | undefined>("editor.fontFamily") || "monospace";
  return { family, features: featureSettingsFor(family, settings().get("editor.fontLigatures")) };
}
