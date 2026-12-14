// The texts of the interface in the user's language (SRS ACC-5). The English
// text is its own key, so the code reads as what the user sees, and what has
// no translation is in English.
//
// A language is one file, src/locales/<language>.json, which `npm run l10n`
// makes. Rust picks it and hands it over before the page runs any module, so
// a text may be looked up anywhere, also where a module begins. Nothing is
// imported here: the splash screen uses it.

/** By the English text. Those with a number in them have one for each of the language's plural forms. */
export type Texts = Readonly<Record<string, string | Readonly<Partial<Record<Intl.LDMLPluralRule, string>>>>>;

/** What the page gets from Rust (`StartInfo` in src-tauri/src/splash.rs). */
export interface Language {
  /** "de", "pt-br"; "pseudo" for finding what cannot be translated. */
  language: string;
  /** All that there are besides English. */
  languages: readonly string[];
  texts: Texts | null;
}

let texts: Texts = {};
/** The language of the texts, for `Intl` and for extensions. English, if there are none in the user's. */
export let language = "en";
/** The languages that there are files for. */
export let languages: readonly string[] = [];
/** Whether every text is marked, for finding those that cannot be translated. */
export let pseudo = false;
let plurals: Intl.PluralRules;
let lists: Partial<Record<Intl.ListFormatType, Intl.ListFormat>>;

/** A text without a comma before "and". */
const forLists = () => (language === "en" ? "en-GB" : language);

/** The page does this by itself, when the first module asks. */
export function setLanguage(given: Partial<Language> | undefined): void {
  pseudo = given?.language === "pseudo";
  language = (!pseudo && given?.language) || "en";
  languages = given?.languages ?? [];
  texts = given?.texts ?? {};
  plurals = new Intl.PluralRules(language);
  lists = {};
}
setLanguage((globalThis as { __TWOMINAL_START__?: Partial<Language> }).__TWOMINAL_START__);

const ACCENTS: Record<string, string> = { a: "å", c: "ç", e: "é", g: "ğ", i: "î", l: "ļ", n: "ñ", o: "ö", r: "ř", s: "š", t: "ţ", u: "ü", y: "ý", z: "ž", A: "Å", C: "Ç", E: "É", G: "Ğ", I: "Î", L: "Ļ", N: "Ñ", O: "Ö", R: "Ř", S: "Š", T: "Ţ", U: "Ü", Y: "Ý", Z: "Ž" };
/** What is for programs: values, icons, code, addresses. */
const NOT_WORDS = /\{\d+\}|\$\([a-z0-9~-]+\)|`[^`]*`|\]\([^)]*\)|https?:\/\/\S+|#[\w.-]+#/g;

/** Marks a text and makes it a third longer, as translations are. What shows up without the marks cannot be translated. */
function pseudoText(text: string): string {
  // Categories of settings are taken apart at this.
  if (text.includes(" › ")) return text.split(" › ").map(pseudoText).join(" › ");
  let out = "";
  let last = 0;
  const words = (part: string) => part.replace(/[a-zA-Z]/g, (letter) => ACCENTS[letter] ?? letter);
  for (const match of text.matchAll(NOT_WORDS)) {
    out += words(text.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
  }
  return `⟦${out}${words(text.slice(last))}${"~".repeat(Math.ceil(text.length / 3))}⟧`;
}

/** The text for a key, with its places for values still in it. */
function textOf(key: string, english: string, count?: number): string {
  if (pseudo) return pseudoText(english);
  const found = texts[key];
  if (typeof found === "string") return found || english;
  return (found && (found[plurals.select(count ?? 0)] ?? found.other)) || english;
}

const PLACE = /\{(\d+)\}/g;
/** Only what reads well in a sentence: no objects and nothing that may be missing. */
type Value = string | number;
const fill = (text: string, values: readonly Value[]) => (values.length ? text.replace(PLACE, (place, at: string) => (Number(at) < values.length ? String(values[Number(at)]) : place)) : text);

/**
 * A text in the user's language: `t("Cannot open {0}: {1}", name, why)`. The
 * text has to be written out here, as `npm run l10n` looks for it in the
 * source. A sentence is one text, since its parts have another order elsewhere.
 */
export const t = (text: string, ...values: readonly Value[]): string => fill(textOf(text, text), values);

/** The same for a word that is another one elsewhere, with what it is here: `tIn("verb", "Open")`. */
export const tIn = (context: string, text: string, ...values: readonly Value[]): string => fill(textOf(`${text}/${context}`, text), values);

/** A text with a number: `plural(n, "1 file in {1}", "{0} files in {1}", folder)`. */
export const plural = (count: number, one: string, many: string, ...values: readonly Value[]): string => fill(textOf(many, count === 1 ? one : many, count), [count, ...values]);

/** A text with elements in it: `tParts("See {0}.", <a>…</a>)`. */
export function tParts<T extends readonly unknown[]>(text: string, ...values: T): (string | T[number])[] {
  const out: (string | T[number])[] = [];
  let last = 0;
  const found = textOf(text, text);
  for (const match of found.matchAll(PLACE)) {
    const at = Number(match[1]);
    if (at >= values.length) continue;
    if (match.index > last) out.push(found.slice(last, match.index));
    out.push(values[at]);
    last = match.index + match[0].length;
  }
  if (last < found.length) out.push(found.slice(last));
  return out;
}

/** "a, b and c", or with "or". */
export const list = (items: readonly string[], type: "conjunction" | "disjunction" = "conjunction"): string => (lists[type] ??= new Intl.ListFormat(forLists(), { type })).format(items);

/** "1,234.5", as the language writes it. */
export const number = (value: number, options?: Intl.NumberFormatOptions): string => new Intl.NumberFormat(language, options).format(value);
