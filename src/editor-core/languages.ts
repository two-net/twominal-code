// Which languages there are, and which one a file is in.
//
// Monaco brings about eighty languages of its own. Those that extensions
// contribute, the built-in ones included, come before them: they have VS
// Code's ids and names. Monaco's stay for safe mode (SRS EXT-14), and for
// file types that no extension knows.

import * as monaco from "monaco-editor";
import { ModesRegistry } from "monaco-editor/editor/common/languages/modesRegistry";
import { ILanguageService } from "monaco-editor/editor/common/languages/language";
import { StandaloneServices } from "monaco-editor/editor/standalone/browser/standaloneServices";
import { debounce, Emitter, toDisposable, type Disposable } from "../base/event";
import { matchGlob } from "../base/glob";
import { basename } from "../base/paths";
import { settings } from "./settings";

export interface LanguageDescription {
  id: string;
  /** The first is its name. */
  aliases?: readonly string[];
  /** With the dot, such as ".d.ts". */
  extensions?: readonly string[];
  filenames?: readonly string[];
  filenamePatterns?: readonly string[];
  /** A regular expression for the first line of a file. */
  firstLine?: string;
  mimetypes?: readonly string[];
}

const contributed: LanguageDescription[] = [];
/** The same, as Monaco has them. */
const inMonaco = new Set<unknown>();
const changes = new Emitter<void>();
/** Languages came or went; soon after, once for many. */
export const onDidChangeLanguages = changes.event;
const changed = debounce(() => changes.fire(), 0);

/** Adds a language, or more file types to one that exists. */
export function registerLanguage(language: LanguageDescription): Disposable {
  contributed.push(language);
  const own = { ...language } as monaco.languages.ILanguageExtensionPoint;
  inMonaco.add(own);
  const registration = ModesRegistry.registerLanguage(own);
  changed();
  return toDisposable(() => {
    contributed.splice(contributed.indexOf(language), 1);
    registration.dispose();
    inMonaco.delete(own);
    changed();
  });
}

const monacos = () => (monaco.languages.getLanguages() as LanguageDescription[]).filter((l) => !inMonaco.has(l));

/** Parts of one language's description, put together. */
function merged(parts: readonly LanguageDescription[]): LanguageDescription[] {
  const byId = new Map<string, LanguageDescription>();
  for (const part of parts) {
    const known = byId.get(part.id);
    const both = (key: "extensions" | "filenames" | "filenamePatterns" | "mimetypes") => [...(known?.[key] ?? []), ...(part[key] ?? [])];
    byId.set(part.id, {
      id: part.id,
      aliases: known?.aliases?.length ? [...known.aliases, ...(part.aliases ?? [])] : part.aliases,
      extensions: both("extensions"),
      filenames: both("filenames"),
      filenamePatterns: both("filenamePatterns"),
      mimetypes: both("mimetypes"),
      firstLine: known?.firstLine ?? part.firstLine,
    });
  }
  return [...byId.values()];
}

/** The languages to offer: the contributed ones, and those of Monaco's that they leave something to. */
export function knownLanguages(): LanguageDescription[] {
  const ours = merged(contributed);
  const ids = new Set(ours.map((l) => l.id));
  const taken = new Set(ours.flatMap((l) => l.extensions ?? []).map((ext) => ext.toLowerCase()));
  const rest = merged(monacos()).filter((l) => !ids.has(l.id)).filter((l) => !ours.length || !l.extensions?.length || l.extensions.some((ext) => !taken.has(ext.toLowerCase())));
  return [...ours, ...rest.filter((l) => l.id === "plaintext" || l.extensions?.length || l.filenames?.length || !ours.length)];
}

/** A language by its id or one of its names, in any case: what a code block in Markdown says. */
export function findLanguage(name: string): LanguageDescription | undefined {
  const wanted = name.toLowerCase();
  const all = [...merged(contributed), ...merged(monacos())];
  return (
    all.find((l) => l.id.toLowerCase() === wanted) ??
    all.find((l) => l.aliases?.some((alias) => alias.toLowerCase() === wanted)) ??
    all.find((l) => l.extensions?.some((ext) => ext.toLowerCase() === `.${wanted}`))
  );
}

/** The path extensions know a language by, for a file with code in it: ".ts". */
export const languageExtension = (id: string): string | undefined => findLanguage(id)?.extensions?.[0];

export function languageName(id: string): string {
  const named = [...contributed, ...monacos()].find((l) => l.id === id && l.aliases?.length);
  return named?.aliases?.[0] ?? id;
}

/**
 * The language of a file among `languages`. A name counts more than a
 * pattern, and that more than an extension, of which the longest counts:
 * ".d.ts" before ".ts". The first line is the last resort. If two are as
 * good, the one that was added last wins, as in VS Code.
 */
export function guessLanguage(languages: readonly LanguageDescription[], path: string, firstLine?: string): string | undefined {
  const name = basename(path).toLowerCase();
  const normalized = path.replace(/\\/g, "/").toLowerCase();
  const longest = (found: readonly string[]) => Math.max(0, ...found.map((text) => text.length));
  const best = { id: undefined as string | undefined, rank: -1, length: 0 };
  const consider = (id: string, rank: number, length: number) => {
    if (rank > best.rank || (rank === best.rank && length >= best.length)) Object.assign(best, { id, rank, length });
  };
  for (const language of languages) {
    if (language.filenames?.some((f) => f.toLowerCase() === name)) consider(language.id, 3, 0);
    const pattern = longest((language.filenamePatterns ?? []).filter((p) => matchGlob(p.toLowerCase(), p.includes("/") ? normalized : name)));
    if (pattern) consider(language.id, 2, pattern);
    const extension = longest((language.extensions ?? []).filter((e) => name.endsWith(e.toLowerCase())));
    if (extension) consider(language.id, 1, extension);
  }
  if (best.id !== undefined || !firstLine) return best.id;
  for (const language of languages) if (language.firstLine && test(language.firstLine, firstLine)) consider(language.id, 0, 0);
  return best.id;
}

const patterns = new Map<string, RegExp | undefined>();
/** Whether a pattern that somebody wrote matches. One that is not a pattern matches nothing. */
function test(pattern: string, text: string): boolean {
  if (!patterns.has(pattern)) {
    let re: RegExp | undefined;
    try {
      re = new RegExp(pattern.startsWith("^") ? pattern : `^(?:${pattern})`);
    } catch {
      // An extension's mistake.
    }
    patterns.set(pattern, re);
  }
  return patterns.get(pattern)?.test(text) ?? false;
}

/**
 * The language for a file: `files.associations` first (a pattern with a `/`
 * matches the whole path, others the file name), then what the languages say.
 */
export function languageFor(path: string, firstLine?: string): string | undefined {
  const associations = settings().get<Record<string, string>>("files.associations", { resource: path }) ?? {};
  const name = basename(path);
  const normalized = path.replace(/\\/g, "/");
  for (const [pattern, language] of Object.entries(associations)) {
    const target = pattern.includes("/") ? normalized : name;
    if (matchGlob(pattern, target) || (pattern.includes("/") && matchGlob(`**/${pattern}`, normalized))) return language;
  }
  return guessLanguage(contributed, path, firstLine) ?? guessLanguage(monacos(), path, firstLine);
}

// ---- Languages in use ----

const inUse = new Set<string>();
const used = new Emitter<string>();

/** From the start, so that none is missed. */
export function watchLanguages(): void {
  StandaloneServices.get(ILanguageService).onDidRequestBasicLanguageFeatures((id: string) => {
    inUse.add(id);
    used.fire(id);
  });
}

export const isLanguageUsed = (id: string): boolean => inUse.has(id);

/** Calls `use` once, when text in the language is shown; now, if it has been. */
export function whenLanguageUsed(id: string, use: () => void): Disposable {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    use();
  };
  if (inUse.has(id)) {
    once();
    return toDisposable(() => undefined);
  }
  return used.event((now) => now === id && once());
}
