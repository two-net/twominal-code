// Reads file icon themes as extensions bring them, and says which icon a
// file has in one (SRS EXT-5, EXT-11). No files and no page here.

import { parse, type ParseError } from "jsonc-parser";
import { t } from "../../base/l10n";
import { dirname, resolvePath } from "../../base/paths";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const string = (value: unknown) => (typeof value === "string" && value ? value : undefined);

/** A picture, or a character of a font. */
export interface FileIconDefinition {
  /** The file of the picture. */
  image?: string;
  character?: string;
  color?: string;
  size?: string;
  font?: string;
}

export interface IconFont {
  id: string;
  path: string;
  weight?: string;
  style?: string;
  size?: string;
}

const NAMED = ["fileNames", "fileExtensions", "languageIds", "folderNames", "folderNamesExpanded", "rootFolderNames", "rootFolderNamesExpanded"] as const;
const SINGLE = ["file", "folder", "folderExpanded", "rootFolder", "rootFolderExpanded"] as const;

/** Which icon is for what. The names are in lower case. */
type Associations = Record<(typeof NAMED)[number], ReadonlyMap<string, string>> & Partial<Record<(typeof SINGLE)[number], string>>;

export interface FileIconTheme {
  id: string;
  label: string;
  icons: ReadonlyMap<string, FileIconDefinition>;
  fonts: readonly IconFont[];
  base: Associations;
  light?: Associations;
  highContrast?: Associations;
  /** How many folders the longest name of a file names before it: "src/index.ts" has one. */
  depth: number;
  /** The tree needs no arrows: the folders' icons say what is open. */
  hidesArrows: boolean;
  hasFileIcons: boolean;
  hasFolderIcons: boolean;
  /** A language's own icon stands in where this theme has none. */
  usesLanguageIcons: boolean;
}

function associations(value: Json): Associations {
  const result: Partial<Record<string, unknown>> = {};
  for (const key of SINGLE) result[key] = string(value[key]);
  for (const key of NAMED) {
    const names = isObject(value[key]) ? Object.entries(value[key]) : [];
    result[key] = new Map(names.flatMap(([name, icon]) => (typeof icon === "string" ? [[name.toLowerCase(), icon] as const] : [])));
  }
  return result as Associations;
}

/** `\E001` as it is written in a theme, or the character itself. */
export function iconCharacter(text: string): string {
  const code = /^\\([0-9a-f]{1,6})$/i.exec(text)?.[1];
  const point = code === undefined ? undefined : Number.parseInt(code, 16);
  return point !== undefined && point <= 0x10ffff ? String.fromCodePoint(point) : text;
}

/** The fonts of an icon theme. `inside` says where a file is, if it is the extension's. */
export function iconFonts(value: unknown, inside: (path: string) => string | undefined): IconFont[] {
  return (Array.isArray(value) ? value : []).filter(isObject).flatMap((font): IconFont[] => {
    const sources = (Array.isArray(font.src) ? font.src : []).filter(isObject);
    const path = string(sources[0]?.path);
    const file = path && inside(path);
    return string(font.id) && file ? [{ id: font.id as string, path: file, weight: string(font.weight), style: string(font.style), size: string(font.size) }] : [];
  });
}

/** `inside` resolves a path of an extension. Paths in a theme start at its file. */
export function readFileIconTheme(known: { id: string; label: string }, text: string, path: string, inside: (path: string) => string | undefined): FileIconTheme {
  const errors: ParseError[] = [];
  const json = parse(text, errors, { allowTrailingComma: true }) as unknown;
  if (!isObject(json)) throw new Error(t("{0} is not a file icon theme.", path));
  const file = (relative: string) => inside(resolvePath(dirname(path), relative));
  const icons = new Map<string, FileIconDefinition>();
  for (const [id, icon] of Object.entries(isObject(json.iconDefinitions) ? json.iconDefinitions : {})) {
    if (!isObject(icon)) continue;
    const image = string(icon.iconPath);
    const character = string(icon.fontCharacter);
    icons.set(id, { image: image && file(image), character: character && iconCharacter(character), color: string(icon.fontColor), size: string(icon.fontSize), font: string(icon.fontId) });
  }
  const base = associations(json);
  const light = isObject(json.light) ? associations(json.light) : undefined;
  const highContrast = isObject(json.highContrast) ? associations(json.highContrast) : undefined;
  const sections = [base, light, highContrast].filter((one) => one !== undefined);
  const names = sections.flatMap((one) => [...one.fileNames.keys(), ...one.fileExtensions.keys()]);
  /** Whether any part of the theme sets one of these, as VS Code tells. */
  const has = (keys: readonly (keyof Associations)[]) =>
    sections.some((one) =>
      keys.some((key) => {
        const value = one[key];
        return typeof value === "string" || (value !== undefined && value.size > 0);
      }),
    );
  return {
    ...known,
    icons,
    fonts: iconFonts(json.fonts, file),
    base,
    light,
    highContrast,
    depth: names.reduce((most, name) => Math.max(most, name.split("/").length - 1), 0),
    hidesArrows: json.hidesExplorerArrows === true,
    hasFileIcons: has(["file", "fileNames", "fileExtensions", "languageIds"]),
    hasFolderIcons: has(["folder", "folderExpanded", "rootFolder", "rootFolderExpanded", "folderNames", "folderNamesExpanded", "rootFolderNames", "rootFolderNamesExpanded"]),
    // A theme with one icon for all files wants them alike.
    usesLanguageIcons: typeof json.showLanguageModeIcons === "boolean" ? json.showLanguageModeIcons : base.fileExtensions.size + base.fileNames.size + base.languageIds.size > 0,
  };
}

export interface IconRequest {
  path: string;
  kind: "file" | "folder" | "rootFolder";
  expanded?: boolean;
  /** Asked for only if the name says nothing. */
  language: () => string | undefined;
}

export type IconVariant = "dark" | "light" | "hcDark" | "hcLight";

export interface FoundIcon {
  icon?: FileIconDefinition;
  /** It is the one for all files or folders: the name and the language say nothing. */
  general: boolean;
}

/** The icon for a file or folder in a theme. The part for the appearance comes before the general one. */
export function findIcon(theme: FileIconTheme, request: IconRequest, variant: IconVariant): FoundIcon {
  const sections = [variant.startsWith("hc") ? theme.highContrast : undefined, variant === "light" || variant === "hcLight" ? theme.light : undefined, theme.base].filter((one) => one !== undefined);
  const segments = request.path.toLowerCase().split(/[\\/]/);
  const name = segments.pop() ?? "";
  const named = (map: (typeof NAMED)[number], key: string) => sections.map((section) => section[map].get(key)).find(Boolean);
  const single = (key: (typeof SINGLE)[number]) => sections.map((section) => section[key]).find(Boolean);
  const result = (id: string | undefined, general = false): FoundIcon => ({ icon: id === undefined ? undefined : theme.icons.get(id), general });

  if (request.kind !== "file") {
    const { expanded } = request;
    const folder = (expanded && named("folderNamesExpanded", name)) || named("folderNames", name);
    const root = request.kind === "rootFolder" ? (expanded && named("rootFolderNamesExpanded", name)) || named("rootFolderNames", name) || (expanded && single("rootFolderExpanded")) || single("rootFolder") : undefined;
    const found = root || (request.kind === "folder" ? folder : undefined);
    return found ? result(found) : result((expanded && single("folderExpanded")) || single("folder"), true);
  }

  /** Looks with the folders before the name first: they say more. */
  const around = (map: "fileNames" | "fileExtensions", key: string) => {
    for (let count = Math.min(theme.depth, segments.length); count >= 0; count--) {
      const found = named(map, [...segments.slice(segments.length - count), key].join("/"));
      if (found) return found;
    }
    return undefined;
  };
  const own = around("fileNames", name);
  if (own) return result(own);
  // "lib.d.ts" is a "d.ts" first, and a "ts" after that.
  for (let dot = name.indexOf("."); dot >= 0; dot = name.indexOf(".", dot + 1)) {
    const found = around("fileExtensions", name.slice(dot + 1));
    if (found) return result(found);
  }
  const language = request.language();
  const found = language && named("languageIds", language.toLowerCase());
  return found ? result(found) : result(single("file"), true);
}
