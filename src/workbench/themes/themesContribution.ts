// Settings and commands for the appearance (SRS TH-1, TH-2, TH-6, TH-7).

import { effect } from "@preact/signals";
import { t } from "../../base/l10n";
import type { AppearanceMode } from "../../platform/ipc";
import { executeCommand, registerCommand } from "../commands";
import { registerSettings } from "../config/schema";
import { notifications } from "../notifications/notifications";
import { quickInput, type QuickPickItem } from "../quickinput/quickinput";
import { configuration } from "../config/configuration";
import { slotOf, type Slot } from "./colorTheme";
import { chosenFileIcons, FILE_ICONS_SETTING, fileIconThemes, previewFileIcons, SHIPPED_FILE_ICONS, startFileIcons } from "./fileIcons";
import { chosenProductIcons, PRODUCT_ICONS_SETTING, previewProductIcons, productIconThemes, SHIPPED_PRODUCT_ICONS, startProductIcons } from "./productIcons";
import { activeTheme, chooseTheme, colorThemes, currentSlot, endPreview, MODE_SETTING, previewTheme, registerSlotSettings, setAppearanceMode, startThemeService, type ThemeEntry } from "./themeService";

registerSettings([
  {
    key: MODE_SETTING,
    type: "string",
    enum: ["system", "dark", "light"],
    enumDescriptions: [t("Follow the operating system's appearance."), t("Always dark."), t("Always light.")],
    default: "system",
    description: t("Whether the app is dark or light. Each appearance has its own color theme: `workbench.preferredDarkColorTheme` and `workbench.preferredLightColorTheme`."),
    // The menus, dialogs and every window share it, so a workspace cannot change it.
    scope: "application",
    category: t("Workbench › Appearance"),
  },
]);
effect(registerSlotSettings);

const MODES: { mode: AppearanceMode; command: string; title: string }[] = [
  { mode: "system", command: "twominal.appearance.useSystem", title: t("Use System Appearance") },
  { mode: "dark", command: "twominal.appearance.useDark", title: t("Use Dark Appearance") },
  { mode: "light", command: "twominal.appearance.useLight", title: t("Use Light Appearance") },
];

const SLOT_THEMES: Readonly<Record<Slot, string>> = { dark: t("dark themes"), light: t("light themes") };

type ThemeItem = QuickPickItem & { theme: ThemeEntry };

/** The installed themes, those for the appearance in use first. */
export function themeItems(themes: readonly ThemeEntry[], current: Slot): ThemeItem[] {
  const order: Slot[] = current === "dark" ? ["dark", "light"] : ["light", "dark"];
  return order.flatMap((slot) =>
    themes
      .filter((t) => slotOf(t) === slot)
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((theme, i) => ({ label: theme.label, separator: i === 0 ? SLOT_THEMES[slot] : undefined, theme })),
  );
}

/** Chooses a theme for its appearance, showing each one on the way. */
export async function selectTheme(): Promise<void> {
  const items = themeItems(colorThemes.peek(), currentSlot.peek());
  const before = activeTheme.peek();
  const chosen = await quickInput.pick(items, {
    placeholder: t("Select Color Theme (Up/Down Keys to Preview)"),
    activeItem: items.find((i) => i.theme.id === before.id),
    onActive: (item) => (previewTheme.value = item?.theme),
  });
  await endPreview(chosen && (() => chooseTheme(chosen.theme)));
  if (!chosen) return;
  const slot = slotOf(chosen.theme);
  if (slot === currentSlot.peek()) return;
  // It is saved, but the window goes back to the other appearance.
  const { label } = chosen.theme;
  notifications.info(slot === "dark" ? t("{0} is now the theme for the Dark appearance.", label) : t("{0} is now the theme for the Light appearance.", label), {
    actions: [
      slot === "dark"
        ? { label: t("Use Dark Appearance"), run: () => executeCommand("twominal.appearance.useDark") }
        : { label: t("Use Light Appearance"), run: () => executeCommand("twominal.appearance.useLight") },
    ],
  });
}

/** Chooses among themes of icons, showing each one on the way. */
async function selectIcons<T extends string | null>(options: { key: string; placeholder: string; items: { id: T; label: string }[]; current: unknown; preview: (id: T | undefined) => void }): Promise<void> {
  const items = options.items.map(({ id, label }) => ({ label, id }));
  const chosen = await quickInput.pick(items, {
    placeholder: options.placeholder,
    keepOrder: true,
    activeItem: items.find((item) => item.id === options.current),
    onActive: (item) => options.preview(item?.id),
  });
  try {
    const { workspace, default: usual } = configuration.inspect(options.key);
    if (chosen) await configuration.update(options.key, workspace === undefined && chosen.id === usual ? undefined : chosen.id, workspace === undefined ? "user" : "workspace");
  } finally {
    options.preview(undefined);
  }
}

const byLabel = <T extends { label: string }>(list: readonly T[]) => [...list].sort((a, b) => a.label.localeCompare(b.label));

const selectFileIcons = () =>
  selectIcons<string | null>({
    key: FILE_ICONS_SETTING,
    placeholder: t("Select File Icon Theme (Up/Down Keys to Preview)"),
    items: [{ id: SHIPPED_FILE_ICONS, label: "Twominal" }, ...byLabel(fileIconThemes.peek()), { id: null, label: t("None") }],
    current: chosenFileIcons.peek(),
    preview: (id) => (previewFileIcons.value = id === undefined ? undefined : { id }),
  });

const selectProductIcons = () =>
  selectIcons({
    key: PRODUCT_ICONS_SETTING,
    placeholder: t("Select Product Icon Theme (Up/Down Keys to Preview)"),
    items: [{ id: SHIPPED_PRODUCT_ICONS, label: t("Default") }, ...byLabel(productIconThemes.peek())],
    current: chosenProductIcons.peek(),
    preview: (id) => (previewProductIcons.value = id),
  });

export function startThemes(): void {
  startThemeService();
  startFileIcons();
  startProductIcons();
  const category = t("Preferences");
  for (const { mode, command, title } of MODES) {
    registerCommand({ id: command, title, category, run: () => setAppearanceMode(mode) });
  }
  registerCommand({ id: "workbench.action.selectTheme", title: t("Color Theme"), category, run: selectTheme });
  registerCommand({ id: "workbench.action.selectIconTheme", title: t("File Icon Theme"), category, run: selectFileIcons });
  registerCommand({ id: "workbench.action.selectProductIconTheme", title: t("Product Icon Theme"), category, run: selectProductIcons });
  registerCommand({
    id: "workbench.action.toggleLightDarkThemes",
    title: t("Toggle between Light/Dark Themes"),
    category,
    run: () => setAppearanceMode(currentSlot.peek() === "dark" ? "light" : "dark"),
  });
}
