// How the Search view reads what is typed in it, apart from the view so it
// can be tested on its own.

import { buildReplaceStringWithCasePreserved } from "monaco-editor/base/common/search";
import { parseReplaceString } from "monaco-editor/editor/contrib/find/browser/replacePattern";

/**
 * What replaces a match, as in VS Code: a literal search replaces with the
 * text as it is; a regular expression's replace text may use `$1`, `$&`,
 * `\n`, `\t` and the case changes `\u` `\U` `\l` `\L`. Preserve case
 * gives the replacement the match's case.
 */
export function buildReplacement(replaceText: string, matched: string, groups: string[] | null, isRegExp: boolean, preserveCase: boolean): string {
  if (!isRegExp) return preserveCase ? buildReplaceStringWithCasePreserved([matched], replaceText) : replaceText;
  return parseReplaceString(replaceText).buildReplaceString(groups ?? [matched], preserveCase);
}

/** Splits a comma-separated list of globs, leaving commas inside braces. */
export function splitGlobList(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const c of value) {
    if (c === "{") depth++;
    else if (c === "}") depth = Math.max(0, depth - 1);
    if (c === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += c;
    }
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/**
 * "files to include" and "files to exclude" as globs relative to the
 * folder, read as VS Code reads them: a pattern matches at any depth and
 * takes in what is under it (`src` is `**\/src` and `**\/src/**`); one that
 * starts with `./`, or is an absolute path inside `folder`, starts at the
 * folder instead.
 */
export function expandSearchPatterns(value: string, folder?: string): string[] {
  const globs: string[] = [];
  for (let pattern of splitGlobList(value)) {
    pattern = pattern.replace(/\\/g, "/");
    let anchored = false;
    if (pattern.startsWith("./")) {
      pattern = pattern.slice(2);
      anchored = true;
    } else if (folder && (pattern === folder || pattern.startsWith(`${folder}/`))) {
      pattern = pattern.slice(folder.length + 1);
      anchored = true;
    }
    pattern = pattern.replace(/\/+$/, "");
    if (!pattern) {
      // "./" alone: the whole folder.
      if (anchored) globs.push("**");
      continue;
    }
    const base = anchored || pattern.startsWith("**") ? pattern : `**/${pattern}`;
    globs.push(base, `${base}/**`.replace(/\*\*\/\*\*$/, "**"));
  }
  return [...new Set(globs)];
}

/**
 * A match's line split for the results list: the text before it (shortened
 * from the left, with "…"), the match, and the text after it.
 */
export function previewParts(
  match: { line: number; column: number; endLine: number; endColumn: number; preview: string; previewColumn: number },
  maxBefore = 26,
): { before: string; match: string; after: string } {
  const start = Math.max(0, match.column - match.previewColumn);
  const end = match.endLine === match.line ? Math.max(start, match.endColumn - match.previewColumn) : match.preview.length;
  let before = match.preview.slice(0, start).trimStart();
  if (before.length > maxBefore) before = `…${before.slice(before.length - maxBefore).trimStart()}`;
  else if (match.previewColumn > 0) before = `…${before}`;
  return {
    before,
    match: match.preview.slice(start, end),
    after: match.preview.slice(end) + (match.endLine > match.line ? " ⏎" : ""),
  };
}

/** "1 result in 1 file", "12 results in 3 files". */
export function resultsMessage(results: number, files: number): string {
  const r = results === 1 ? "1 result" : `${results} results`;
  const f = files === 1 ? "1 file" : `${files} files`;
  return `${r} in ${f}`;
}
