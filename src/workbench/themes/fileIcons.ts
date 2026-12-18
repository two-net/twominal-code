// The icons of files and folders: the app's own simple ones, those of a theme
// from an extension, or none (`workbench.iconTheme`, SRS EXT-5, EXT-11).

import { computed, effect, signal, untracked } from "@preact/signals";
import { toDisposable, type Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import { languageFor, onDidChangeLanguages } from "../../editor-core/languages";
import { errorMessage, readFile } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { registerSettings } from "../config/schema";
import { mainLog } from "../output/output";
import { codiconFor } from "../ui/fileCodicons";
import type { ColorThemeType } from "./colorTheme";
import { findIcon, type FileIconTheme, type IconRequest, type IconVariant } from "./fileIconTheme";
import { iconFontFamily } from "./iconFonts";
import { activeTheme } from "./themeService";

export const FILE_ICONS_SETTING = "workbench.iconTheme";
export const SHIPPED_FILE_ICONS = "twominal";
/** VS Code's own, Seti, from the built-in extension. The app's icons stand in while it is not there. */
export const DEFAULT_FILE_ICONS = "vs-seti";

export interface FileIconThemeEntry {
  id: string;
  label: string;
  read: () => Promise<FileIconTheme>;
}

export const fileIconThemes = signal<readonly FileIconThemeEntry[]>([]);

export function registerFileIconTheme(entry: FileIconThemeEntry): Disposable {
  fileIconThemes.value = [...fileIconThemes.peek().filter((one) => one.id !== entry.id), entry];
  return toDisposable(() => (fileIconThemes.value = fileIconThemes.peek().filter((one) => one !== entry)));
}

/** The icons that languages bring, for themes that have none for them. */
const languageIcons = signal<ReadonlyMap<string, { light: string; dark: string }>>(new Map());

export function registerLanguageIcon(language: string, icon: { light: string; dark: string }): Disposable {
  languageIcons.value = new Map(languageIcons.peek()).set(language, icon);
  return toDisposable(() => {
    const next = new Map(languageIcons.peek());
    if (next.get(language) === icon) next.delete(language);
    languageIcons.value = next;
  });
}

/** The setting lists the installed themes, so this runs as an effect. */
function registerSetting(): void {
  const themes = fileIconThemes.value;
  untracked(() =>
    registerSettings([
      {
        key: FILE_ICONS_SETTING,
        type: ["string", "null"],
        enum: [SHIPPED_FILE_ICONS, ...themes.map((theme) => theme.id), null],
        enumLabels: ["Twominal", ...themes.map((theme) => theme.label), t("None")],
        default: DEFAULT_FILE_ICONS,
        description: t("The icons of files and folders."),
        category: t("Workbench › Appearance"),
      },
    ]),
  );
}

/** Shown in place of the chosen one while the user looks through the list. */
export const previewFileIcons = signal<{ id: string | null } | undefined>(undefined);
export const chosenFileIcons = computed(() => {
  void configuration.version.value;
  return configuration.get<unknown>(FILE_ICONS_SETTING);
});
/** The theme from an extension that is in use. */
const theme = signal<FileIconTheme | undefined>(undefined);
/** No icons at all. */
const none = computed(() => (previewFileIcons.value ? previewFileIcons.value.id : chosenFileIcons.value) === null);
const wanted = computed(() => {
  const id = previewFileIcons.value ? previewFileIcons.value.id : chosenFileIcons.value;
  return fileIconThemes.value.find((entry) => entry.id === id);
});
const languagesVersion = signal(0);

let reading: Promise<void> | undefined;
export function startFileIcons(): void {
  effect(registerSetting);
  onDidChangeLanguages(() => {
    known.clear();
    languagesVersion.value++;
  });
  effect(() => {
    const entry = wanted.value;
    untracked(() => (reading = use(entry)));
  });
}

/** For the first frame. */
export const loadChosenFileIcons = async (): Promise<void> => reading;

async function use(entry: FileIconThemeEntry | undefined): Promise<void> {
  let next: FileIconTheme | undefined;
  try {
    next = await entry?.read();
  } catch (error) {
    mainLog.error(`Cannot read the file icon theme ${entry?.label}: ${errorMessage(error)}`);
  }
  // Another one may have been chosen meanwhile.
  if (wanted.peek() !== entry || theme.peek() === next) return;
  const old = [...images.values()];
  images.clear();
  theme.value = next;
  // What is on the screen changes with the next frame.
  setTimeout(() => old.forEach((image) => image.peek() && URL.revokeObjectURL(image.peek()!)), 1000);
}

// ---- Pictures ----

const images = new Map<string, ReturnType<typeof signal<string | undefined>>>();

/** The address of a picture, once it is read. */
function imageAddress(path: string): string | undefined {
  let image = images.get(path);
  if (!image) {
    const address = signal<string | undefined>(undefined);
    images.set(path, (image = address));
    void readFile(path).then(
      (bytes) => {
        if (images.get(path) === address) address.value = URL.createObjectURL(new Blob([bytes as BlobPart], { type: /\.svg$/i.test(path) ? "image/svg+xml" : "image/png" }));
      },
      (error: unknown) => mainLog.warn(`Cannot read the icon ${path}: ${errorMessage(error)}`),
    );
  }
  return image.value;
}

// ---- Asking ----

/** The languages of files whose names say nothing else. */
const known = new Map<string, string | undefined>();
function languageOf(path: string): string | undefined {
  void languagesVersion.value;
  if (!known.has(path)) {
    if (known.size > 5000) known.clear();
    known.set(path, languageFor(path));
  }
  return known.get(path);
}

const VARIANTS: Readonly<Record<ColorThemeType, IconVariant>> = { dark: "dark", light: "light", hcDark: "hcDark", hcLight: "hcLight" };

export type ShownIcon =
  | { kind: "codicon"; name: string }
  /** `address` is missing while it is being read. */
  | { kind: "image"; address: string | undefined }
  | { kind: "character"; text: string; family: string | undefined; color?: string; size?: string };

/**
 * The icon to draw for a file or folder, or undefined for none. A component
 * that asks is drawn again when the answer changes.
 */
export function shownIcon(request: Omit<IconRequest, "language">): ShownIcon | undefined {
  if (none.value) return undefined;
  const current = theme.value;
  if (!current) return { kind: "codicon", name: request.kind === "file" ? codiconFor(request.path) : request.expanded ? "folder-opened" : "folder" };
  const variant = VARIANTS[activeTheme.value.type];
  const { icon, general } = findIcon(current, { ...request, language: () => languageOf(request.path) }, variant);
  if (general && request.kind === "file" && current.usesLanguageIcons) {
    const own = languageIcons.value.get(languageOf(request.path) ?? "");
    if (own) return { kind: "image", address: imageAddress(variant === "light" || variant === "hcLight" ? own.light : own.dark) };
  }
  if (icon?.image) return { kind: "image", address: imageAddress(icon.image) };
  if (icon?.character) {
    const font = current.fonts.find((one) => one.id === icon.font) ?? current.fonts[0];
    return { kind: "character", text: icon.character, family: font && iconFontFamily(font), color: icon.color, size: icon.size ?? font?.size };
  }
  return undefined;
}

/**
 * How the explorer draws its tree: with arrows, and with icons for folders.
 * The app's own icons leave those out. When files have icons and folders have
 * none, a file's icon takes the place of an arrow, so that names at one level
 * line up, as in VS Code ("align-icons-and-twisties").
 */
export const explorerIcons = computed(() => {
  const current = theme.value;
  const files = !none.value && (!current || current.hasFileIcons);
  const folders = !none.value && !!current?.hasFolderIcons;
  return { arrows: !current?.hidesArrows, folders, filesInPlaceOfArrows: files && !folders };
});
