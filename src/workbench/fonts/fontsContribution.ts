// The font code is shown in, outside the editor and the terminal, and the
// features chosen for each font (SRS FNT-2, FNT-6).

import { effect } from "@preact/signals";
import { CODE_FONT, cssFamily, featuresOf } from "../../editor-core/fontFeatures";
import { fontFeatures, isFontAvailable } from "../../editor-core/fontProbe";
import { codeFont, fontInUse, FONT_FEATURES_SETTING } from "../../editor-core/fonts";
import { errorMessage, fontsList, type FontFamily } from "../../platform/ipc";
import { registerCommand } from "../commands";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { notifications } from "../notifications/notifications";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";

registerSettings([
  {
    key: FONT_FEATURES_SETTING,
    type: "object",
    default: {},
    description:
      'OpenType features to turn on or off for each font, for example `{ "Cascadia Code": { "ss01": true, "zero": true } }`. They apply wherever that font shows code: the editor, the terminal and other views. The Font Features command lists the ones a font has.',
    // A matter of taste, and the same in every window.
    scope: "application",
    category: "Text Editor › Font",
  },
]);

const NAMES: Readonly<Record<string, string>> = {
  zero: "Slashed Zero",
  onum: "Old-Style Figures",
  case: "Case-Sensitive Forms",
  salt: "Stylistic Alternates",
  dlig: "Discretionary Ligatures",
};

/** What the numbered features of the app's own font do; a font does not say. */
const CODE_FONT_NOTES: Readonly<Record<string, string>> = {
  salt: "cursive italic",
  ss01: "cursive italic",
  ss19: "slashed zero",
};

export function featureName(tag: string): string {
  const number = Number(tag.slice(2));
  if (tag.startsWith("ss")) return `Stylistic Set ${number}`;
  if (tag.startsWith("cv")) return `Character Variant ${number}`;
  return NAMES[tag] ?? tag;
}

type FeatureItem = QuickPickItem & { tag: string; on: boolean };

/** The features to choose from, ticked where they are on. */
export function featureItems(family: string, tags: readonly string[], setting: unknown): FeatureItem[] {
  const { features } = featuresOf(setting, family);
  return tags.map((tag) => {
    const on = !!features[tag];
    const note = family === CODE_FONT ? CODE_FONT_NOTES[tag] : undefined;
    return { label: featureName(tag), description: note ? `${tag}, ${note}` : tag, icon: on ? "check" : "blank", tag, on };
  });
}

/** Turns one feature of a font on or off in the user's settings, leaving no empty objects behind. */
export async function setFontFeature(family: string, tag: string, on: boolean): Promise<void> {
  const setting = configuration.get<Record<string, unknown> | undefined>(FONT_FEATURES_SETTING) ?? {};
  const { key } = featuresOf(setting, family);
  if (on) return configuration.update([FONT_FEATURES_SETTING, key, tag], true);
  const others = Object.keys((setting[key] as object | undefined) ?? {}).some((t) => t !== tag);
  const otherFonts = Object.keys(setting).some((name) => name !== key);
  return configuration.update(others ? [FONT_FEATURES_SETTING, key, tag] : otherFonts ? [FONT_FEATURES_SETTING, key] : FONT_FEATURES_SETTING, undefined);
}

type FontItem = QuickPickItem & { value: string | undefined };

/** As settings have it: double quotes would need a backslash there. */
const quoted = (family: string) => (family.includes("'") ? cssFamily(family) : `'${family}'`);
/** The value of a setting for a font. Where the font is missing, the app's own is there. */
export const fontList = (family: string): string | undefined => (family === CODE_FONT ? undefined : [quoted(family), quoted(CODE_FONT), "monospace"].join(", "));

/** The fonts to choose from, those for code first. */
export function fontItems(fonts: readonly FontFamily[]): FontItem[] {
  const item = ({ name }: { name: string }): FontItem => ({ label: name, value: fontList(name) });
  const others = fonts.filter(({ name }) => name !== CODE_FONT);
  const group = (title: string, monospaced: boolean) =>
    others.filter((font) => font.monospaced === monospaced).map((font, i) => ({ ...item(font), separator: i === 0 ? title : undefined }));
  return [{ ...item({ name: CODE_FONT }), description: "comes with Twominal Code" }, ...group("monospaced fonts", true), ...group("other fonts", false)];
}

/** Chooses the font of the editor or the terminal, showing each one on the way. */
export async function selectFont(where: "editor" | "terminal"): Promise<void> {
  const key = where === "editor" ? "editor.fontFamily" : "terminal.integrated.fontFamily";
  const before = configuration.get<string | undefined>(key);
  const editorFont = codeFont().family;
  try {
    const items = fontItems((await fontsList()).filter(({ name }) => isFontAvailable(name)));
    if (where === "terminal") {
      // Without a value it has the editor's, so its own default needs one.
      items[0]!.value = quoted(CODE_FONT);
      items.unshift({ label: "The Editor's Font", description: fontInUse(editorFont), value: undefined });
    }
    const current = before || where === "editor" ? fontInUse(before || editorFont) : undefined;
    const usual = configuration.inspect(key).default;
    const chosen = await quickInput.pick(items, {
      placeholder: `Select the Font of the ${where === "editor" ? "Editor" : "Terminal"} (Up/Down Keys to Preview)`,
      keepOrder: true,
      activeItem: items.find((item) => item.label === current) ?? items[0],
      onActive: (item) => configuration.preview(key, item && (item.value ?? (where === "editor" ? usual : editorFont))),
    });
    if (!chosen) return;
    const { workspace } = configuration.inspect(key);
    await configuration.update(key, workspace === undefined ? chosen.value : (chosen.value ?? usual), workspace === undefined ? "user" : "workspace");
  } catch (err) {
    notifications.error(`Cannot choose a font: ${errorMessage(err)}`);
  } finally {
    configuration.preview(key, undefined);
  }
}

/** The fonts the editor and the terminal show, which are usually one. */
function fontsInUse(): string[] {
  const editor = codeFont().family;
  const lists = [editor, configuration.get<string | undefined>("terminal.integrated.fontFamily") || editor];
  return [...new Set(lists.map(fontInUse).filter((family) => family !== undefined))];
}

/** Lists a font's features; each choice shows at once, and the list stays until it is closed. */
export async function selectFontFeatures(): Promise<void> {
  const fonts = fontsInUse();
  const family = fonts.length > 1 ? (await quickInput.pick(fonts.map((label) => ({ label })), { placeholder: "Select Font" }))?.label : fonts[0];
  if (!family) return;
  const tags = fontFeatures(family);
  if (tags.length === 0) {
    notifications.info(`${family} has no features to choose from.`);
    return;
  }
  let last: FeatureItem | undefined;
  for (;;) {
    const items = featureItems(family, tags, configuration.get(FONT_FEATURES_SETTING));
    const chosen = await quickInput.pick(items, {
      placeholder: `Font Features of ${family} (Enter Turns One On or Off, Escape Closes)`,
      matchOnDescription: true,
      keepOrder: true,
      activeItem: last,
    });
    if (!chosen) return;
    last = chosen;
    try {
      await setFontFeature(family, chosen.tag, !chosen.on);
    } catch (err) {
      notifications.error(`Cannot change ${FONT_FEATURES_SETTING}: ${errorMessage(err)}`);
      return;
    }
  }
}

/** After the app's font has loaded and before anything is drawn. */
export function startFonts(): void {
  effect(() => {
    void configuration.version.value; // re-read on every settings change
    const { family, features } = codeFont();
    const { style } = document.documentElement;
    style.setProperty("--tc-font-code", family);
    style.setProperty("--tc-code-features", features);
  });
  registerCommand({ id: "twominal.font.selectFeatures", title: "Font Features", category: "Preferences", run: selectFontFeatures });
  registerCommand({ id: "twominal.font.selectEditorFont", title: "Editor Font", category: "Preferences", run: () => selectFont("editor") });
  registerCommand({ id: "twominal.font.selectTerminalFont", title: "Terminal Font", category: "Preferences", run: () => selectFont("terminal") });
}
