// The themes there are, and the one in use.
//
// The appearance mode (`twominal.appearance.mode`) is applied natively, for
// the whole app (src-tauri/src/appearance.rs), so `prefers-color-scheme` is
// what the window shows whatever the mode. Each appearance has a theme of its
// own, in VS Code's settings for that.

import { computed, effect, signal, untracked, type ReadonlySignal } from "@preact/signals";
import { toDisposable, type Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import { uncover } from "../../base/motion";
import { setEditorTheme } from "../../editor-core/monaco";
import { appearanceSetMode, errorMessage, type AppearanceMode } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { mainLog } from "../output/output";
import { normalizeColors, slotOf, type ColorTheme, type Slot } from "./colorTheme";
import { semanticColors, semanticVersion } from "./semanticColors";
import { twominalDark } from "./twominalDark";
import { twominalLight } from "./twominalLight";
import { editorColors, namedColors, resolveColor, themeCss } from "./workbenchColors";

export const MODE_SETTING = "twominal.appearance.mode";
export const SLOT_SETTINGS: Readonly<Record<Slot, string>> = {
  dark: "workbench.preferredDarkColorTheme",
  light: "workbench.preferredLightColorTheme",
};
export const SHIPPED: Readonly<Record<Slot, ColorTheme>> = { dark: twominalDark, light: twominalLight };

/** A theme that can be chosen. An extension's is read when it is first used. */
export interface ThemeEntry extends Pick<ColorTheme, "id" | "label" | "type"> {
  readonly theme: ReadonlySignal<ColorTheme | undefined>;
  /** Reads it. Afterwards `theme` has it, or it cannot be read. */
  load(): Promise<void>;
}

function entryOf(theme: ColorTheme): ThemeEntry {
  return { id: theme.id, label: theme.label, type: theme.type, theme: signal(theme), load: async () => undefined };
}

/** Every installed theme, in the order they were added. */
export const colorThemes = signal<readonly ThemeEntry[]>([entryOf(twominalDark), entryOf(twominalLight)]);

/** Adds a theme that can be chosen for its appearance. One with the same id is replaced. */
export function registerColorTheme(theme: ColorTheme | (Pick<ColorTheme, "id" | "label" | "type"> & { read: () => Promise<ColorTheme> })): Disposable {
  const own = (read: ColorTheme): ColorTheme => ({ ...read, colors: normalizeColors(read.colors) });
  const loaded = signal<ColorTheme | undefined>("read" in theme ? undefined : own(theme));
  let loading: Promise<void> | undefined;
  const load = async () => {
    if (!("read" in theme)) return;
    loading ??= theme.read().then(
      (read) => void (loaded.value = own(read)),
      (error: unknown) => mainLog.error(`Cannot read the theme ${theme.label}: ${errorMessage(error)}`),
    );
    await loading;
  };
  const added: ThemeEntry = { id: theme.id, label: theme.label, type: theme.type, theme: loaded, load };
  colorThemes.value = [...colorThemes.peek().filter((t) => t.id !== theme.id), added];
  return toDisposable(() => (colorThemes.value = colorThemes.peek().filter((t) => t !== added)));
}

/** The settings list the installed themes, so this runs as an effect. */
export function registerSlotSettings(): void {
  const themes = colorThemes.value;
  const setting = (slot: Slot, description: string) => ({
    key: SLOT_SETTINGS[slot],
    type: "string" as const,
    enum: themes.filter((t) => slotOf(t) === slot).map((t) => t.id),
    default: SHIPPED[slot].id,
    description,
    category: t("Workbench › Appearance"),
  });
  untracked(() => registerSettings([setting("dark", t("The color theme used when the appearance is dark.")), setting("light", t("The color theme used when the appearance is light."))]));
}

/** The theme a slot's setting names, if it is installed and made for that slot. */
export function entryForSlot(themes: readonly ThemeEntry[], slot: Slot, id: unknown): ThemeEntry | undefined {
  return themes.find((t) => t.id === id && slotOf(t) === slot);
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
const slotEntries = {
  dark: computed(() => entryForSlot(colorThemes.value, "dark", slotSettings.dark.value)),
  light: computed(() => entryForSlot(colorThemes.value, "light", slotSettings.light.value)),
};
/** The shipped theme, also while the chosen one is being read. */
const slotThemes = {
  dark: computed(() => slotEntries.dark.value?.theme.value ?? SHIPPED.dark),
  light: computed(() => slotEntries.light.value?.theme.value ?? SHIPPED.light),
};

/** Reads the chosen themes. Before the first frame, so that it has their colours. */
export async function loadChosenThemes(): Promise<void> {
  await Promise.all([slotEntries.dark.peek()?.load(), slotEntries.light.peek()?.load()]);
}

/** How much the old background hides at first: enough to soften the change, and the window stays readable. */
const APPEARANCE_COVER = 0.85;

/** The appearance the window shows now. */
export const currentSlot = signal<Slot>("light");
/** Shown in place of the chosen themes while the user looks through the list. */
export const previewTheme = signal<ThemeEntry | undefined>(undefined);
const previewed = computed(() => previewTheme.value?.theme.value);
/** The theme in use, for what CSS variables do not reach. */
export const activeTheme = computed(() => previewed.value ?? slotThemes[currentSlot.value].value);

/** All colours of the theme in use, for what an extension names. */
export const activeColors = computed(() => namedColors(activeTheme.value));
/** The colour that an extension names by its id, in the theme in use; undefined if there is none. */
export const themeColor = (id: string): string | undefined => activeColors.value[id];

export const setAppearanceMode = (mode: AppearanceMode) => configuration.update(MODE_SETTING, mode === "system" ? undefined : mode);

/** Uses a theme for its appearance: in the workspace's settings if those choose one, else the user's. */
export async function chooseTheme(theme: Pick<ColorTheme, "id" | "type">): Promise<void> {
  const slot = slotOf(theme);
  const key = SLOT_SETTINGS[slot];
  if (configuration.inspect(key).workspace !== undefined) await configuration.update(key, theme.id, "workspace");
  else await configuration.update(key, theme.id === SHIPPED[slot].id ? undefined : theme.id);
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

  effect(() => {
    const wanted = [slotEntries.dark.value, slotEntries.light.value, previewTheme.value];
    untracked(() => wanted.forEach((entry) => void entry?.load()));
  });

  const style = document.createElement("style");
  style.id = "theme-colors";
  document.head.append(style);
  effect(() => {
    const preview = previewed.value;
    style.textContent = themeCss(preview ?? slotThemes.light.value, preview ?? slotThemes.dark.value);
  });
  effect(() => {
    const theme = activeTheme.value;
    void semanticVersion.value;
    setEditorTheme({ type: theme.type, colors: editorColors(theme), tokenColors: theme.tokenColors, rules: theme.rules, semantic: semanticColors(theme, resolveColor(theme, "editor.background").slice(0, 7)) });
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
