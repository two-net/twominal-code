// The app's own icons: more of them, and other looks for them, from
// extensions (`icons` and `productIconThemes`, SRS EXT-5). An icon is a
// codicon class, so one rule of CSS for each is all it takes, and Monaco's
// own parts follow as well.

import { computed, effect, signal, untracked } from "@preact/signals";
import { parse, type ParseError } from "jsonc-parser";
// Fills the table of the characters.
import "monaco-editor/base/common/codicons";
import { getCodiconFontCharacters } from "monaco-editor/base/common/codiconsUtil";
import { toDisposable, type Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import { errorMessage } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { mainLog } from "../output/output";
import { iconCharacter, iconFonts, type IconFont } from "./fileIconTheme";
import { iconFontFamily } from "./iconFonts";

export const PRODUCT_ICONS_SETTING = "workbench.productIconTheme";
export const SHIPPED_PRODUCT_ICONS = t("Default");

/** A character of a font, or another icon's id. */
export type IconLook = { character: string; font?: Pick<IconFont, "path" | "weight" | "style"> };
export interface ContributedIcon {
  id: string;
  description: string;
  look: IconLook | string;
}

export interface ProductIconTheme {
  id: string;
  label: string;
  icons: ReadonlyMap<string, IconLook>;
}
export interface ProductIconThemeEntry extends Pick<ProductIconTheme, "id" | "label"> {
  read: () => Promise<ProductIconTheme>;
}

export const contributedIcons = signal<ReadonlyMap<string, ContributedIcon>>(new Map());
export const productIconThemes = signal<readonly ProductIconThemeEntry[]>([]);

/** VS Code's rule for the names of icons. Also what keeps a name from being more than a name in CSS. */
export const ICON_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;

export function registerIcons(icons: readonly ContributedIcon[]): Disposable {
  const added = icons.filter((icon) => ICON_ID.test(icon.id));
  contributedIcons.value = new Map([...contributedIcons.peek(), ...added.map((icon) => [icon.id, icon] as const)]);
  return toDisposable(() => {
    const next = new Map(contributedIcons.peek());
    for (const icon of added) if (next.get(icon.id) === icon) next.delete(icon.id);
    contributedIcons.value = next;
  });
}

export function registerProductIconTheme(entry: ProductIconThemeEntry): Disposable {
  productIconThemes.value = [...productIconThemes.peek().filter((one) => one.id !== entry.id), entry];
  return toDisposable(() => (productIconThemes.value = productIconThemes.peek().filter((one) => one !== entry)));
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads VS Code's file format. `inside` says where a file beside the theme is. */
export function readProductIconTheme(known: { id: string; label: string }, text: string, path: string, inside: (path: string) => string | undefined): ProductIconTheme {
  const errors: ParseError[] = [];
  const json = parse(text, errors, { allowTrailingComma: true }) as unknown;
  if (!isObject(json)) throw new Error(t("{0} is not a product icon theme.", path));
  const fonts = iconFonts(json.fonts, inside);
  const icons = Object.entries(isObject(json.iconDefinitions) ? json.iconDefinitions : {}).flatMap(([id, icon]): [string, IconLook][] => {
    if (!ICON_ID.test(id) || !isObject(icon) || typeof icon.fontCharacter !== "string") return [];
    return [[id, { character: iconCharacter(icon.fontCharacter), font: fonts.find((font) => font.id === icon.fontId) ?? fonts[0] }]];
  });
  return { ...known, icons: new Map(icons) };
}

/** A character as CSS writes it. */
const cssText = (character: string) => `"${[...character].map((c) => `\\${c.codePointAt(0)!.toString(16)} `).join("")}"`;

/** The CSS for icons that extensions add or change. */
export function iconCss(icons: ReadonlyMap<string, ContributedIcon>, theme: ProductIconTheme | undefined, family: (font: Pick<IconFont, "path" | "weight" | "style">) => string): string {
  const codicons = getCodiconFontCharacters();
  const rule = (id: string, look: IconLook) => `.codicon.codicon-${id}::before { content: ${cssText(look.character)}; font-family: ${look.font ? family(look.font) : "codicon"}; }`;
  const lookOf = (icon: ContributedIcon, seen = new Set<string>()): IconLook | undefined => {
    if (typeof icon.look !== "string") return icon.look;
    const other = icon.look;
    const themed = theme?.icons.get(other);
    if (themed) return themed;
    const code = codicons[other];
    if (code) return { character: String.fromCodePoint(code) };
    const next = icons.get(other);
    // Two can name each other.
    return next && !seen.has(other) ? lookOf(next, seen.add(other)) : undefined;
  };
  const own = [...icons.values()].flatMap((icon) => {
    const look = theme?.icons.has(icon.id) ? undefined : lookOf(icon);
    return look ? [rule(icon.id, look)] : [];
  });
  return [...own, ...[...(theme?.icons ?? [])].map(([id, look]) => rule(id, look))].join("\n");
}

function registerSetting(): void {
  const themes = productIconThemes.value;
  untracked(() =>
    registerSettings([
      {
        key: PRODUCT_ICONS_SETTING,
        type: "string",
        enum: [SHIPPED_PRODUCT_ICONS, ...themes.map((theme) => theme.id)],
        enumLabels: [t("Default"), ...themes.map((theme) => theme.label)],
        default: SHIPPED_PRODUCT_ICONS,
        description: t("The app's own icons."),
        category: t("Workbench › Appearance"),
      },
    ]),
  );
}

/** Shown in place of the chosen one while the user looks through the list. */
export const previewProductIcons = signal<string | undefined>(undefined);
export const chosenProductIcons = computed(() => {
  void configuration.version.value;
  return configuration.get<unknown>(PRODUCT_ICONS_SETTING);
});

export function startProductIcons(): void {
  effect(registerSetting);
  const theme = signal<ProductIconTheme | undefined>(undefined);
  const wanted = computed(() => productIconThemes.value.find((entry) => entry.id === (previewProductIcons.value ?? chosenProductIcons.value)));
  effect(() => {
    const entry = wanted.value;
    void Promise.resolve(untracked(() => entry?.read())).then(
      (read) => {
        if (wanted.peek() === entry) theme.value = read;
      },
      (error: unknown) => mainLog.error(`Cannot read the product icon theme ${entry?.label}: ${errorMessage(error)}`),
    );
  });
  const style = document.createElement("style");
  style.id = "contributed-icons";
  document.head.append(style);
  effect(() => void (style.textContent = iconCss(contributedIcons.value, theme.value, iconFontFamily)));
}
