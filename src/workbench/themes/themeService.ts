// The themes there are, and the one in use.
//
// The appearance mode (`twominal.appearance.mode`) is applied natively, for
// the whole app (src-tauri/src/appearance.rs), so `prefers-color-scheme` is
// what the window shows whatever the mode. Each appearance has a theme of its
// own, in VS Code's settings for that.

import { computed, effect, signal } from "@preact/signals";
import { toDisposable, type Disposable } from "../../base/event";
import { uncover } from "../../base/motion";
import { setEditorTheme } from "../../editor-core/monaco";
import { appearanceSetMode, errorMessage, type AppearanceMode } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { mainLog } from "../output/output";
import { normalizeColors, slotOf, type ColorTheme, type Slot } from "./colorTheme";
import { twominalDark } from "./twominalDark";
import { twominalLight } from "./twominalLight";
import { editorColors, resolveColor, themeCss } from "./workbenchColors";

export const MODE_SETTING = "twominal.appearance.mode";
export const SLOT_SETTINGS: Readonly<Record<Slot, string>> = {
  dark: "workbench.preferredDarkColorTheme",
  light: "workbench.preferredLightColorTheme",
};
export const SHIPPED: Readonly<Record<Slot, ColorTheme>> = { dark: twominalDark, light: twominalLight };

/** Every installed theme, in the order they were added. */
export const colorThemes = signal<readonly ColorTheme[]>([twominalDark, twominalLight]);

/** Adds a theme that can be chosen for its appearance. One with the same id is replaced. */
export function registerColorTheme(theme: ColorTheme): Disposable {
  const added = { ...theme, colors: normalizeColors(theme.colors) };
  colorThemes.value = [...colorThemes.peek().filter((t) => t.id !== theme.id), added];
  registerSlotSettings();
  return toDisposable(() => {
    colorThemes.value = colorThemes.peek().filter((t) => t !== added);
    registerSlotSettings();
  });
}

/** The settings list the installed themes, so they are registered again as those change. */
export function registerSlotSettings(): void {
  const setting = (slot: Slot, name: string) => ({
    key: SLOT_SETTINGS[slot],
    type: "string" as const,
    enum: colorThemes.peek().filter((t) => slotOf(t) === slot).map((t) => t.id),
    default: SHIPPED[slot].id,
    description: `The color theme used when the appearance is ${name}.`,
    category: "Workbench › Appearance",
  });
  registerSettings([setting("dark", "dark"), setting("light", "light")]);
}

/** The theme a slot's setting names, if it is installed and made for that slot; else the shipped one. */
export function themeForSlot(themes: readonly ColorTheme[], slot: Slot, id: unknown): ColorTheme {
  return themes.find((t) => t.id === id && slotOf(t) === slot) ?? SHIPPED[slot];
}

const setting = (key: string) =>
  computed(() => {
    void configuration.version.value; // re-read on every settings change
    return configuration.get<unknown>(key);
  });

const modeSetting = setting(MODE_SETTING);
/** What the user chose. Anything unknown is the default, as in appearance.rs. */
export const appearanceMode = computed<AppearanceMode>(() => (modeSetting.value === "dark" || modeSetting.value === "light" ? modeSetting.value : "system"));

const slotSettings = { dark: setting(SLOT_SETTINGS.dark), light: setting(SLOT_SETTINGS.light) };
const slotThemes = {
  dark: computed(() => themeForSlot(colorThemes.value, "dark", slotSettings.dark.value)),
  light: computed(() => themeForSlot(colorThemes.value, "light", slotSettings.light.value)),
};

/** How much the old background hides at first: enough to soften the change, and the window stays readable. */
const APPEARANCE_COVER = 0.85;

/** The appearance the window shows now. */
export const currentSlot = signal<Slot>("light");
/** Shown in place of the chosen themes while the user looks through the list. */
export const previewTheme = signal<ColorTheme | undefined>(undefined);
/** The theme in use, for what CSS variables do not reach. */
export const activeTheme = computed(() => previewTheme.value ?? slotThemes[currentSlot.value].value);

export const setAppearanceMode = (mode: AppearanceMode) => configuration.update(MODE_SETTING, mode === "system" ? undefined : mode);

/** Uses a theme for its appearance: in the workspace's settings if those choose one, else the user's. */
export async function chooseTheme(theme: ColorTheme): Promise<void> {
  const slot = slotOf(theme);
  const key = SLOT_SETTINGS[slot];
  if (configuration.inspect(key).workspace !== undefined) await configuration.update(key, theme.id, "workspace");
  else await configuration.update(key, theme === SHIPPED[slot] ? undefined : theme.id);
}

/** Puts the themes in use. After the settings are loaded and before anything is drawn. */
export function startThemeService(): void {
  const dark = window.matchMedia("(prefers-color-scheme: dark)");
  const follow = () => (currentSlot.value = dark.matches ? "dark" : "light");
  dark.addEventListener("change", follow);
  follow();
  // The browser has new colours for the next frame, everywhere at once. The
  // old background over them, fading, softens the step (SRS ANI-1).
  let before = currentSlot.peek();
  effect(() => {
    const slot = currentSlot.value;
    if (slot === before) return;
    uncover(resolveColor(slotThemes[before].peek(), "editor.background"), { opacity: APPEARANCE_COVER });
    before = slot;
  });

  const style = document.createElement("style");
  style.id = "theme-colors";
  document.head.append(style);
  effect(() => {
    const preview = previewTheme.value;
    style.textContent = themeCss(preview ?? slotThemes.light.value, preview ?? slotThemes.dark.value);
  });
  effect(() => {
    const theme = activeTheme.value;
    setEditorTheme({ type: theme.type, colors: editorColors(theme), rules: theme.rules });
  });
  // Also at the start: the settings may have changed while no window was open.
  effect(() => {
    void appearanceSetMode(appearanceMode.value).catch((err) => mainLog.error(`Cannot set the appearance: ${errorMessage(err)}`));
  });
}

/** Ends a preview, after `save` if the theme was chosen, without showing the old theme in between. */
export async function endPreview(save?: () => Promise<void>): Promise<void> {
  try {
    await save?.();
  } finally {
    previewTheme.value = undefined;
  }
}
