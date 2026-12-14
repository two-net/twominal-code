// How the Search view reads what is typed in it, apart from the view so it
// can be tested on its own.

import { buildReplaceStringWithCasePreserved } from "monaco-editor/base/common/search";
import { parseReplaceString } from "monaco-editor/editor/contrib/find/browser/replacePattern";
import { plural, t } from "../../base/l10n";
import { isAbsolutePath, isEqualOrParent, relative } from "../../base/paths";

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
    const inside = folder && isAbsolutePath(pattern) ? relative(folder, pattern) : undefined;
    pattern = pattern.replace(/\\/g, "/");
    let anchored = false;
    if (pattern.startsWith("./")) {
      pattern = pattern.slice(2);
      anchored = true;
    } else if (inside !== undefined) {
      pattern = inside;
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

export interface FolderPatterns {
  /** The folders to search, with their own include and exclude globs. */
  folders: { path: string; includes: string[]; excludes: string[] }[];
  /** Why the patterns cannot be used, e.g. a `./name` naming no folder. */
  error?: string;
}

/**
 * "files to include" and "files to exclude" for each workspace folder. With
 * one folder this is `expandSearchPatterns`. With several, as in VS Code,
 * `./name/...` (and an absolute path) applies only to the folder called
 * `name` (that contains it); an include like that limits the search to
 * those folders. Other patterns apply in every folder.
 */
export function expandFolderPatterns(includes: string, excludes: string, folders: readonly { path: string; name: string }[]): FolderPatterns {
  if (folders.length === 1) {
    const folder = folders[0]!.path;
    return { folders: [{ path: folder, includes: expandSearchPatterns(includes, folder), excludes: expandSearchPatterns(excludes, folder) }] };
  }
  let error: string | undefined;
  // Which folders a pattern belongs to, and the pattern as written for them.
  const scope = (pattern: string): { folders: string[]; pattern: string } | undefined => {
    const slashed = pattern.replace(/\\/g, "/");
    const absolute = isAbsolutePath(pattern) ? folders.filter((f) => isEqualOrParent(pattern, f.path)) : [];
    if (absolute.length) return { folders: absolute.map((f) => f.path), pattern: slashed };
    if (!slashed.startsWith("./")) return undefined;
    const rest = slashed.slice(2);
    if (!rest) return { folders: [], pattern: "" };
    const named = folders.filter((f) => rest === f.name || rest.startsWith(`${f.name}/`));
    if (named.length === 0) {
      error ??= t("Workspace folder does not exist: {0}", rest.split("/")[0]);
      return { folders: [], pattern: "" };
    }
    return { folders: named.map((f) => f.path), pattern: `./${rest.slice(named[0]!.name.length + 1)}` };
  };
  const split = (value: string) => {
    const general: string[] = [];
    const scoped = new Map<string, string[]>();
    for (const pattern of splitGlobList(value)) {
      const s = scope(pattern);
      if (!s) {
        general.push(pattern);
        continue;
      }
      for (const folder of s.folders) scoped.set(folder, [...(scoped.get(folder) ?? []), s.pattern]);
    }
    return { general, scoped };
  };
  const inc = split(includes);
  const exc = split(excludes);
  const limited = inc.scoped.size > 0;
  const result = folders
    .filter((f) => !limited || inc.scoped.has(f.path))
    .map((f) => {
      const own = (patterns: string[] | undefined) => (patterns ?? []).join(",");
      const join = (...parts: string[]) => parts.filter(Boolean).join(",");
      // "./" alone (the whole folder) makes an empty scoped pattern: it includes everything.
      const scopedIncludes = inc.scoped.get(f.path) ?? [];
      const whole = scopedIncludes.some((p) => p === "./" || p === "");
      return {
        path: f.path,
        includes: whole ? [] : expandSearchPatterns(join(own(scopedIncludes), inc.general.join(",")), f.path),
        excludes: expandSearchPatterns(join(own(exc.scoped.get(f.path)), exc.general.join(",")), f.path),
      };
    });
  return { folders: error ? [] : result, error };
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
  const r = plural(results, "1 result", "{0} results");
  const f = plural(files, "1 file", "{0} files");
  return t("{0} in {1}", r, f);
}
