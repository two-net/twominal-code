// Fonts of icons that extensions bring. They are given to the page as bytes,
// because it may load fonts from nowhere but the app.

import { errorMessage, readFile } from "../../platform/ipc";
import { mainLog } from "../output/output";

const families = new Map<string, string>();

/** The name of the font family for a font file. It shows as soon as it is read. */
export function iconFontFamily({ path, weight, style }: { path: string; weight?: string; style?: string }): string {
  const key = [path, weight, style].join("\n");
  const known = families.get(key);
  if (known) return known;
  const family = `extension-icons-${families.size + 1}`;
  families.set(key, family);
  void readFile(path)
    .then(async (bytes) => {
      const font = new FontFace(family, bytes as BufferSource, { weight: weight ?? "normal", style: style ?? "normal", display: "block" });
      document.fonts.add(await font.load());
    })
    .catch((error: unknown) => {
      families.delete(key);
      mainLog.warn(`Cannot read the icon font ${path}: ${errorMessage(error)}`);
    });
  return family;
}
