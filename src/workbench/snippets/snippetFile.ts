// Snippet files (SRS WB-12): VS Code's format. A user file named for a
// language (`javascript.json`) holds that language's snippets; a
// `.code-snippets` file, in the user folder or a workspace's .vscode, holds
// snippets for the languages each one's `scope` lists, or for all.

import { parse, type ParseError } from "jsonc-parser";
import { basename } from "../../base/paths";

export type SnippetSource = "user" | "workspace" | "extension";

export interface Snippet {
  name: string;
  /** What to type to get it; none for one used only through Insert Snippet. */
  prefixes: string[];
  body: string;
  description?: string;
  /** Language ids; empty for every language. */
  scopes: string[];
  source: SnippetSource;
  file: string;
  /** The extension's name. */
  extension?: string;
}

interface SnippetJson {
  prefix?: unknown;
  body?: unknown;
  description?: unknown;
  scope?: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isSnippet = (v: unknown): v is SnippetJson => isObject(v) && (typeof v.body === "string" || Array.isArray(v.body));
const lines = (v: unknown) => (typeof v === "string" ? v : Array.isArray(v) ? v.filter((x) => typeof x === "string").join("\n") : undefined);

/** The language a user snippet file is for ("javascript" for javascript.json); none for a .code-snippets file. */
export function fileLanguage(path: string): string | undefined {
  const name = basename(path);
  return name.endsWith(".json") ? name.slice(0, -".json".length) : undefined;
}

export function isSnippetFile(path: string): boolean {
  return path.endsWith(".json") || path.endsWith(".code-snippets");
}

/** `from`: for a file of an extension, its name and the language that the manifest has the file for. */
export function parseSnippetFile(text: string, file: string, source: SnippetSource, from?: { extension: string; language?: string }): { snippets: Snippet[]; errors: ParseError[] } {
  const errors: ParseError[] = [];
  const data = parse(text, errors, { allowTrailingComma: true }) as unknown;
  const snippets: Snippet[] = [];
  if (!isObject(data)) return { snippets, errors };
  const language = source === "extension" ? undefined : fileLanguage(file);
  const add = (name: string, entry: SnippetJson) => {
    const body = lines(entry.body);
    if (body === undefined) return;
    const prefixes = (Array.isArray(entry.prefix) ? entry.prefix : [entry.prefix]).filter((p): p is string => typeof p === "string" && p !== "");
    const scopes = language
      ? [language]
      : typeof entry.scope === "string"
        ? entry.scope
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : from?.language
          ? [from.language]
          : [];
    snippets.push({ name, prefixes, body, description: lines(entry.description), scopes, source, file, ...(from && { extension: from.extension }) });
  };
  for (const [name, value] of Object.entries(data)) {
    if (isSnippet(value)) add(name, value);
    // VS Code still reads the old grouped form: { "group": { "name": {...} } }.
    else if (isObject(value)) for (const [inner, entry] of Object.entries(value)) if (isSnippet(entry)) add(inner, entry);
  }
  return { snippets, errors };
}

export function snippetsFor(snippets: readonly Snippet[], languageId: string): Snippet[] {
  return snippets.filter((s) => s.scopes.length === 0 || s.scopes.includes(languageId));
}

const isWordChar = (ch: string | undefined) => !!ch && /[\p{L}\p{N}_$]/u.test(ch);

/** Whether `pattern`'s characters appear in `word` in order (VS Code's isPatternInWord). */
function inOrder(pattern: string, word: string): boolean {
  let i = 0;
  for (const ch of word) if (ch === pattern[i]) i++;
  return i === pattern.length;
}

/**
 * Where a completion for `prefix` starts in `lineBefore` (the text before
 * the cursor): at the word being typed, or further left when the prefix has
 * other characters ("#region", "log.") that were typed too; undefined when
 * what was typed cannot lead to the prefix.
 */
export function completionStart(lineBefore: string, prefix: string): number | undefined {
  const low = lineBefore.toLowerCase();
  const prefixLow = prefix.toLowerCase();
  let wordStart = low.length;
  while (wordStart > 0 && isWordChar(low[wordStart - 1])) wordStart--;
  // From the start of the text without spaces to the word: the longest typed run the prefix can match.
  let tokenStart = wordStart;
  while (tokenStart > 0 && !/\s/.test(low[tokenStart - 1]!)) tokenStart--;
  for (let start = tokenStart; start <= wordStart; start++) {
    const typed = low.slice(start);
    // A start inside a word does not count.
    if (start > 0 && start < wordStart && isWordChar(low[start - 1]) && isWordChar(low[start])) continue;
    if (typed === "" || (typed[0] === prefixLow[0] && inOrder(typed, prefixLow))) return start;
  }
  return undefined;
}
