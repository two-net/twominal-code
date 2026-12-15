// What the fonts on this computer can do, found by drawing with them. A web
// view cannot read font files, so this compares pictures of text instead,
// which works for any font and needs no parser.
//
// The canvas has to be in the page: WebKit gives a detached one neither the
// fonts the user installed nor the page's `font-feature-settings`. And it has
// to have a place there: without one, as with `display: none`, Chromium keeps
// the features that it had first.

import { cssFamily, isGenericFamily } from "./fontFeatures";

/** The size text is drawn at, in pixels. */
const SIZE = 32;
const PADDING = SIZE / 2;
const HEIGHT = SIZE * 2;
const BASELINE = SIZE * 1.4;
/** How much a pixel's alpha must differ to count, above any rounding. */
const THRESHOLD = 32;

interface Surface {
  host: HTMLElement;
  context: CanvasRenderingContext2D;
}

let shared: Surface | undefined;

function surface(): Surface {
  if (shared?.host.isConnected) return shared;
  const host = document.createElement("div");
  host.style.cssText = "position: fixed; width: 0; height: 0; overflow: hidden; visibility: hidden";
  host.ariaHidden = "true";
  const canvas = document.createElement("canvas");
  canvas.height = HEIGHT;
  host.append(canvas);
  document.body.append(host);
  shared = { host, context: canvas.getContext("2d", { willReadFrequently: true })! };
  return shared;
}

/**
 * Runs `draw` with a font and its features set. WebKit ignores a `font` equal
 * to the one set before, features or not, so each starts from the default.
 */
function withFont<T>(font: string, features: string, draw: (context: CanvasRenderingContext2D) => T): T {
  const { host, context } = surface();
  host.style.fontFeatureSettings = features;
  context.save();
  context.font = font;
  try {
    return draw(context);
  } finally {
    context.restore();
  }
}

/** The alpha of every pixel of what `draw` draws. */
function picture(font: string, features: string, width: number, draw: (context: CanvasRenderingContext2D) => void): Uint8ClampedArray {
  const { canvas } = surface().context;
  if (canvas.width < width) canvas.width = width;
  return withFont(font, features, (context) => {
    context.clearRect(0, 0, width, HEIGHT);
    draw(context);
    return context.getImageData(0, 0, width, HEIGHT).data;
  });
}

function differ(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  for (let i = 3; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > THRESHOLD) return true;
  return false;
}

const available = new Map<string, boolean>();

/** Whether a font can be used: without it, text is as wide as the fallback makes it. */
export function isFontAvailable(family: string): boolean {
  if (isGenericFamily(family)) return true;
  let found = available.get(family);
  if (found === undefined) {
    const width = (fallback: string) => withFont(`${SIZE}px ${cssFamily(family)}, ${fallback}`, "normal", (context) => context.measureText("mmmmmmmmmmlli").width);
    found = width("serif") === width("sans-serif");
    available.set(family, found);
  }
  return found;
}

/** How wide a character of a monospaced font is, as a part of the font's size. */
export function fontAdvance(list: string): number {
  return withFont(`${SIZE}px ${list}`, "normal", (context) => context.measureText("0").width) / SIZE;
}

/**
 * Which characters of `text` look different when the font draws them
 * together rather than one by one, in a font of even width.
 */
export function joinedCells(list: string, features: string, text: string): boolean[] {
  const font = `${SIZE}px ${list}`;
  const advance = fontAdvance(list) * SIZE;
  const width = Math.ceil(PADDING * 2 + text.length * advance);
  const together = picture(font, features, width, (context) => context.fillText(text, PADDING, BASELINE));
  const apart = picture(font, features, width, (context) => {
    for (let i = 0; i < text.length; i++) context.fillText(text[i], PADDING + i * advance, BASELINE);
  });
  const cells = new Array<boolean>(text.length).fill(false);
  for (let i = 3; i < together.length; i += 4) {
    if (Math.abs(together[i] - apart[i]) <= THRESHOLD) continue;
    const x = ((i - 3) / 4) % width;
    const cell = Math.floor((x - PADDING) / advance);
    cells[Math.min(Math.max(cell, 0), text.length - 1)] = true;
  }
  return cells;
}

const numbered = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${String(i + 1).padStart(2, "0")}`);

/**
 * The features worth offering for code. `liga` and `calt` are left out, as
 * the ligature settings own them, and so are those that change how wide text
 * is, such as `frac`.
 */
const OFFERED = ["zero", "onum", "case", "salt", "dlig", ...numbered("ss", 20), ...numbered("cv", 99)];

const SAMPLES = [
  Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).join(" "),
  "<= >= != == === !== -> => <- <=> |> <| <$> <*> :: := .. ... && || ++ -- // /* */ www 0xFF",
];

const knownFeatures = new Map<string, string[]>();

/** The features of a font that change how code looks, upright or italic. */
export function fontFeatures(family: string): string[] {
  let found = knownFeatures.get(family);
  if (!found) {
    const size = SIZE / 2;
    const draw = (settings: string) =>
      ["", "italic "].flatMap((style) =>
        SAMPLES.map((sample) => picture(`${style}${size}px ${cssFamily(family)}`, settings, PADDING * 2 + sample.length * size, (context) => context.fillText(sample, PADDING, BASELINE))),
      );
    const plain = draw("normal");
    const changes = (tags: readonly string[]) => draw(tags.map((tag) => `"${tag}" on`).join(", ")).some((drawn, i) => differ(drawn, plain[i]));
    // Most fonts have few of them, so look at many at once and halve.
    const search = (tags: readonly string[]): string[] => {
      if (!changes(tags)) return [];
      if (tags.length === 1) return [...tags];
      const middle = tags.length >> 1;
      return [...search(tags.slice(0, middle)), ...search(tags.slice(middle))];
    };
    found = search(OFFERED);
    knownFeatures.set(family, found);
  }
  return found;
}
