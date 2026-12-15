// What the product is called and how it looks (SRS ID-1, ID-2 and C3, the
// guide is branding/README.md): in each place in which a user meets it.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { filesIn, native, program, ROOT, textOf } from "./sources.node";

const NAME = "Twominal Code";
const CONFIGS = ["tauri.conf.json", "tauri.macos.conf.json", "tauri.windows.conf.json", "tauri.linux.conf.json"];
type Config = { productName?: string; mainBinaryName?: string; identifier?: string; bundle: { shortDescription?: string; longDescription?: string; icon?: string[]; windows?: { nsis: { installerIcon: string } } } };
const configs = CONFIGS.map((name) => JSON.parse(textOf(`src-tauri/${name}`)) as Config);
const native_ = (name: string) => native.find((file) => file.name === name)!.text;
const page = (name: string) => program.find((file) => file.name === name)!.text;

describe("the name (ID-1)", () => {
  it("is that of the app and its installers, on each system", () => {
    expect(configs.map(({ productName }) => productName)).toEqual([NAME, undefined, undefined, undefined]);
    expect(configs[0].bundle.longDescription).toMatch(new RegExp(`^${NAME} `));
    // No system has another one.
    expect(configs.slice(1).some(({ mainBinaryName, identifier }) => mainBinaryName || identifier)).toBe(false);
  });

  it("is in the window's title, on the splash screen and in About", () => {
    expect(textOf("index.html")).toContain(`<title>${NAME}</title>`);
    // What the app is called reaches the page from the bundle's name.
    expect(page("workbench/editor/editorContribution.ts")).toContain("workspaceName(), product.name]");
    expect(page("workbench/product.ts")).toContain("product.name = context.productName;");
    expect(page("splash.ts")).toContain('part(".splash-name").textContent = info.productName;');
    expect(native_("menu.rs")).toMatch(/AboutMetadata \{\s+name: Some\(name\.clone\(\)\)/);
    expect([page("workbench/product.ts"), page("splash.ts")].every((text) => text.includes(`"${NAME}"`))).toBe(true);
  });

  it("is in the documents, spelled in one way", () => {
    const documents = [{ name: "README.md", text: textOf("README.md") }, { name: "SRS.md", text: textOf("SRS.md") }, { name: "branding/README.md", text: textOf("branding/README.md") }, ...filesIn("docs", /\.md$/)];
    for (const name of ["README.md", "SRS.md"]) expect(documents.find((file) => file.name === name)!.text, name).toMatch(new RegExp(`^# .*${NAME}`, "m"));
    // Alone it is only in what people do not read as the name: addresses, ids and folders.
    const wrong = documents.flatMap(({ name, text }) => text.replace(/Don't shorten it to "Twominal"/, "").split("\n").flatMap((line, at) => (/\bTwominal\b(?! Code\b)|\btwominal code\b|\bTwominal code\b|TwominalCode/.test(line) ? [`${name}:${at + 1}: ${line.trim()}`] : [])));
    expect(wrong).toEqual([]);
  });
});

describe("the look (ID-2)", () => {
  /** What a picture in SVG draws, without how it is cut and what its parts are called. */
  const drawing = (name: string) => textOf(name).replace(/<!--[\s\S]*?-->|<svg[^>]*>|<\/svg>| class="[^"]*"/g, "").replace(/\s+/g, " ").trim();

  it("has one mark, in the app and on its icon", () => {
    expect(drawing("src/assets/logo.svg")).toBe(drawing("branding/app-icon.svg"));
    expect(page("splash.ts")).toContain('import logo from "./assets/logo.svg?raw";');
  });

  it("has its own mark on every icon of the bundles", () => {
    const icons = [...configs[0].bundle.icon!, configs[2].bundle.windows!.nsis.installerIcon];
    expect(icons.filter((name) => !existsSync(join(ROOT, "src-tauri", name)))).toEqual([]);
    // The middle of the two chevrons and of the cursor, and a place on the tile, as the master has them.
    const places = [[412, 504], [580, 504], [732, 652], [500, 800], [40, 40]];
    for (const name of ["icons/128x128.png", "icons/128x128@2x.png", "icons/icon.png"]) {
      const picture = readPicture(join(ROOT, "src-tauri", name));
      const [ember, amber, cursor, tile, outside] = places.map(([x, y]) => picture.at(x / 1024, y / 1024));
      expect([near(ember, [0xff, 0x82, 0x4b]), near(amber, [0xff, 0xc3, 0x60]), near(cursor, [0xff, 0xf1, 0xda]), near(tile, [0x1b, 0x1d, 0x20]), outside[3]], name).toEqual([true, true, true, true, 0]);
    }
  });

  it("does not take Microsoft's name or logo for its own", () => {
    const microsofts = /\b(?:VS ?Code|Visual Studio|Microsoft|Code - OSS)\b/i;
    const [{ productName, mainBinaryName, identifier, bundle }] = configs;
    // The one that says more names what runs, not what this is.
    for (const own of [productName, mainBinaryName, identifier, bundle.shortDescription, textOf("index.html")]) expect(own).not.toMatch(microsofts);
    expect(bundle.longDescription).toMatch(/It runs VS Code extensions/);
    expect(filesIn("src/assets", /\.svg$/).map(({ name }) => name)).toEqual(["logo.svg"]);
    expect(textOf("branding/README.md")).toContain("not affiliated with or endorsed by Microsoft");
  });
});

const near = (found: readonly number[], wanted: readonly number[]) => wanted.every((value, i) => Math.abs(value - found[i]) < 24);

/** The colours of a PNG with 8 bits a colour and transparency, as the icons are. */
function readPicture(path: string): { at(x: number, y: number): number[] } {
  const bytes = readFileSync(path);
  const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  if (bytes.readUInt16BE(24) !== 0x0806 || bytes[28] !== 0) throw new Error(`${path} has another format.`);
  const parts: Buffer[] = [];
  for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) if (bytes.toString("latin1", at + 4, at + 8) === "IDAT") parts.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
  const data = inflateSync(Buffer.concat(parts));
  const row = width * 4;
  const out = new Uint8Array(row * height);
  for (let y = 0; y < height; y++) {
    const filter = data[y * (row + 1)];
    for (let i = 0; i < row; i++) {
      const left = i >= 4 ? out[y * row + i - 4] : 0;
      const up = y ? out[(y - 1) * row + i] : 0;
      const corner = y && i >= 4 ? out[(y - 1) * row + i - 4] : 0;
      const guess = left + up - corner;
      const [a, b, c] = [left, up, corner].map((value) => Math.abs(guess - value));
      out[y * row + i] = data[y * (row + 1) + 1 + i] + [0, left, up, (left + up) >> 1, a <= b && a <= c ? left : b <= c ? up : corner][filter];
    }
  }
  return { at: (x, y) => [...out.subarray(Math.floor(y * height) * row + Math.floor(x * width) * 4).subarray(0, 4)] };
}
