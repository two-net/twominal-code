import type { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";
import { beforeEach, expect, test, vi } from "vitest";
import { fontWithFeatures, redrawNewAtlas, renderers } from "./terminalGlyphs";

/** A terminal whose renderer uses `atlas`; `canvas` is whether xterm's glyph canvas is in it. */
function terminal(atlas: object | undefined, canvas: boolean) {
  const state = { canvas };
  const webgl = { textureAtlas: atlas, clearTextureAtlas: vi.fn() };
  const xterm = { element: { querySelector: () => (state.canvas ? {} : null) }, options: { theme: { foreground: "#000" } } };
  renderers.add(webgl as unknown as WebglAddon);
  return { state, webgl, xterm, rendered: () => redrawNewAtlas(xterm as unknown as Terminal, webgl as unknown as WebglAddon) };
}

beforeEach(() => renderers.clear());

test("every terminal draws again when the glyphs of a shared atlas do", () => {
  const atlas = {};
  const [first, second] = [terminal(atlas, true), terminal(atlas, false)];
  first.rendered();
  expect(first.webgl.clearTextureAtlas).toHaveBeenCalledOnce();
  expect(second.webgl.clearTextureAtlas).toHaveBeenCalledOnce();
});

test("an atlas is drawn again only once, however many terminals come to share it", () => {
  const atlas = {};
  const first = terminal(atlas, true);
  first.rendered();
  first.rendered();
  terminal(atlas, true).rendered();
  expect(first.webgl.clearTextureAtlas).toHaveBeenCalledOnce();
});

test("an atlas waits until its canvas is in the page", () => {
  const empty = terminal({}, false);
  empty.rendered();
  expect(empty.webgl.clearTextureAtlas).not.toHaveBeenCalled();
  empty.state.canvas = true;
  empty.rendered();
  expect(empty.webgl.clearTextureAtlas).toHaveBeenCalledOnce();
});

test("fonts that differ only in features have names that differ", () => {
  expect(fontWithFeatures("Menlo, monospace", "")).toBe("Menlo, monospace");
  expect(fontWithFeatures("Menlo", '"calt" on, "zero" on')).toBe('Menlo, "features calt on zero on"');
  expect(fontWithFeatures("Menlo", '"zero" on')).not.toBe(fontWithFeatures("Menlo", '"zero" off'));
});
