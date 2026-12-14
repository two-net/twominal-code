// The glyphs of the terminals' WebGL renderers. xterm draws each glyph once,
// into an atlas that all terminals with the same options share. It draws them
// on a canvas that starts outside the page, where WebKit has neither the fonts
// the user installed nor the font features of the page. So the glyphs of a new
// atlas are drawn again once that canvas is in the page.

import type { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";
import { t } from "../../base/l10n";

/** The renderers of all open terminals. */
export const renderers = new Set<WebglAddon>();

/** The atlases, by their first page, whose glyphs were drawn in the page. */
const drawnInPage = new WeakSet<HTMLCanvasElement>();

/** To be called after each render. */
export function redrawNewAtlas(xterm: Terminal, webgl: WebglAddon): void {
  const atlas = webgl.textureAtlas;
  // The first glyph to be drawn for a terminal puts the canvas into it.
  if (!atlas || drawnInPage.has(atlas) || !xterm.element?.querySelector(":scope > canvas")) return;
  drawnInPage.add(atlas);
  // Every terminal, since each of them remembers where in the atlas its glyphs were.
  for (const renderer of renderers) renderer.clearTextureAtlas();
  // Setting an option makes xterm draw the common glyphs ahead of time again.
  // Left to itself it would do so later, when the canvas may be out of the page.
  xterm.options.theme = { ...xterm.options.theme };
}

/**
 * A font list for xterm that also tells apart the font's features. Atlases are
 * shared by options, of which features are none, so they go into the list as
 * the name of a font that does not exist. Clearing the atlas instead would not
 * do: xterm skips that when the atlas has more than one page and the first is
 * empty, which it is after having been cleared before.
 */
export function fontWithFeatures(font: string, features: string): string {
  const name = features.replace(/[^\w]+/g, " ").trim();
  return name ? t('{0}, "features {1}"', font, name) : font;
}
