import type { collect } from "./texts.mjs";

type LanguageFile = Record<string, string | Record<string, string>>;

export function update(language: string, before: LanguageFile, texts?: ReturnType<typeof collect>): LanguageFile;
export function wrongPlaces(file: LanguageFile, texts?: ReturnType<typeof collect>): string[];
