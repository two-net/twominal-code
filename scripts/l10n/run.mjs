// `npm run l10n -- de`: makes src/locales/de.json with all texts of the
// interface, or brings it up to date: new texts come in with nothing beside
// them, those that are gone go, and what is translated stays. A text with
// nothing beside it is shown in English. Without a language it says how far
// each of them is.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { collect } from "./texts.mjs";

const folder = join(import.meta.dirname, "../../src/locales");
const path = (language) => join(folder, `${language}.json`);
const read = (language) => (existsSync(path(language)) ? JSON.parse(readFileSync(path(language), "utf8")) : {});
const isDone = (text) => (typeof text === "string" ? text !== "" : Object.values(text ?? {}).every((form) => form !== ""));
const places = (text) => [...new Set(text.match(/\{\d+\}/g))].sort().join();

/** The file of a language as it should be, from what it was. */
export function update(language, before, texts = collect()) {
  const forms = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
  const after = {};
  for (const key of [...texts.keys()].sort()) {
    const known = before[key];
    if (!texts.get(key).plural) after[key] = typeof known === "string" ? known : "";
    else after[key] = Object.fromEntries(forms.map((form) => [form, (typeof known === "object" && known?.[form]) || ""]));
  }
  return after;
}

/** Translations that lack a value of the text, or have one that it has not. */
export function wrongPlaces(file, texts = collect()) {
  return Object.entries(file).flatMap(([key, translation]) => {
    const { text, plural } = texts.get(key) ?? {};
    if (text === undefined) return [];
    // A plural form may write its number out, as in "one file".
    const same = (form) => places(form) === places(text) || (plural && places(`{0}${form}`) === places(text));
    return Object.values(typeof translation === "string" ? [translation] : translation).every((form) => !form || same(form)) ? [] : [key];
  });
}

if (import.meta.filename === process.argv[1]) {
  const texts = collect();
  const [language] = process.argv.slice(2);
  if (language) {
    const tag = language.toLowerCase();
    if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(tag) || /^en\b/.test(tag)) {
      console.error(`"${language}" is not a language to translate to. Give its tag, such as "de" or "pt-br".`);
      process.exit(1);
    }
    mkdirSync(folder, { recursive: true });
    const before = read(tag);
    const after = update(tag, before, texts);
    writeFileSync(path(tag), `${JSON.stringify(after, null, 2)}\n`);
    const gone = Object.keys(before).filter((key) => !(key in after)).length;
    console.log(`src/locales/${tag}.json: ${Object.keys(after).length - Object.keys(before).length + gone} new texts, ${gone} gone.`);
  }
  console.log(`${texts.size} texts in English.`);
  for (const file of existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".json")) : []) {
    const tag = basename(file, ".json");
    const now = read(tag);
    const open = [...texts.keys()].filter((key) => !isDone(now[key]) || !(key in now)).length;
    console.log(`${tag}: ${texts.size - open} translated, ${open} open.`);
    for (const key of wrongPlaces(now, texts)) console.log(`  Not the same values: ${JSON.stringify(key)}`);
  }
}
