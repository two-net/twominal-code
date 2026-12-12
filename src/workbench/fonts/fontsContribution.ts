// The font code is shown in, outside the editor and the terminal, and the
// features chosen for each font (SRS FNT-2, FNT-6).

import { effect } from "@preact/signals";
import { CODE_FONT, featuresOf } from "../../editor-core/fontFeatures";
import { fontFeatures } from "../../editor-core/fontProbe";
import { codeFont, fontInUse, FONT_FEATURES_SETTING } from "../../editor-core/fonts";
import { errorMessage } from "../../platform/ipc";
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
}
