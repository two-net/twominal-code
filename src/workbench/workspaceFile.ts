// `.code-workspace` files, as VS Code reads and writes them: JSONC with
// `folders` (paths relative to the file, or `file://` URIs), `settings`,
// `tasks`, `launch` and `extensions`. Edits keep comments and formatting.

import { applyEdits, findNodeAtLocation, modify, parse, parseTree, type FormattingOptions, type ParseError } from "jsonc-parser";
import { basename, dirname, isEqualOrParent, relativePath, resolvePath, spelled } from "../base/paths";

export const WORKSPACE_EXTENSION = "code-workspace";

export interface WorkspaceFolderEntry {
  /** Absolute. */
  path: string;
  name: string;
}

export interface ParsedWorkspace {
  folders: WorkspaceFolderEntry[];
  /** The text of the `settings` object, for the settings parser; "" if none. */
  settingsText: string;
  /** The whole file as data, for `tasks`, `launch` and `extensions`. */
  data: Record<string, unknown>;
  errors: number;
}

// VS Code writes workspace files with tabs.
const FORMAT: FormattingOptions = { insertSpaces: false, tabSize: 4, eol: "\n" };

export function isWorkspaceFile(path: string): boolean {
  return path.toLowerCase().endsWith(`.${WORKSPACE_EXTENSION}`);
}

/** A `file://` URI's path; undefined for other schemes (remote folders). */
function uriPath(uri: string): string | undefined {
  const match = /^file:\/\/([^/]*)(\/.*)$/i.exec(uri);
  if (!match) return undefined;
  let path = decodeURIComponent(match[2]!);
  // file://server/share/x → \\server\share\x
  if (match[1] && match[1] !== "localhost") return spelled(`\\\\${match[1]}${path}`);
  // file:///c:/x → c:\x
  if (/^\/[a-zA-Z]:/.test(path)) path = path.slice(1);
  return spelled(path);
}

/** Where a folder entry points, or undefined if it is not a local folder. */
function entryPath(entry: unknown, folder: string): string | undefined {
  if (!entry || typeof entry !== "object") return undefined;
  const { path, uri } = entry as { path?: unknown; uri?: unknown };
  if (typeof path === "string" && path) return resolvePath(folder, path);
  if (typeof uri === "string") {
    const local = uriPath(uri);
    return local ? resolvePath(folder, local) : undefined;
  }
  return undefined;
}

export function parseWorkspace(text: string, file: string): ParsedWorkspace {
  const errors: ParseError[] = [];
  const value = parse(text, errors, { allowTrailingComma: true, disallowComments: false });
  const data = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const folder = dirname(file);
  const folders: WorkspaceFolderEntry[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(data.folders) ? data.folders : []) {
    const path = entryPath(entry, folder);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const name = (entry as { name?: unknown }).name;
    folders.push({ path, name: typeof name === "string" && name ? name : basename(path) || path });
  }
  const tree = parseTree(text, [], { allowTrailingComma: true });
  const settings = tree ? findNodeAtLocation(tree, ["settings"]) : undefined;
  const settingsText = settings?.type === "object" ? text.slice(settings.offset, settings.offset + settings.length) : "";
  return { folders, settingsText, data, errors: errors.length };
}

/** How a folder is written: relative to the file when it can be, absolute in untitled workspaces. */
export function storedPath(folder: string, file: string, absolute: boolean): string {
  if (absolute) return folder;
  const rel = relativePath(dirname(file), folder);
  if (rel === undefined) return folder;
  return rel === "" ? "." : rel;
}

/** A new workspace file's text. */
export function newWorkspaceText(folders: readonly string[], file: string, absolute: boolean): string {
  const entries = folders.map((f) => `\t\t{\n\t\t\t"path": ${JSON.stringify(storedPath(f, file, absolute))}\n\t\t}`);
  return `{\n\t"folders": [\n${entries.join(",\n")}\n\t],\n\t"settings": {}\n}\n`;
}

/** Adds folders (ones already there are skipped), at the end or at `index`. One can have a name of its own. */
export function addFolders(text: string, file: string, folders: readonly (string | { path: string; name?: string })[], absolute: boolean, index?: number): string {
  const current = new Set(parseWorkspace(text, file).folders.map((f) => f.path));
  let result = text.trim() ? text : "{}";
  const data = parse(result, [], { allowTrailingComma: true }) as { folders?: unknown } | undefined;
  let at = index ?? (Array.isArray(data?.folders) ? data.folders.length : 0);
  if (!Array.isArray(data?.folders)) result = applyEdits(result, modify(result, ["folders"], [], { formattingOptions: FORMAT }));
  for (const folder of folders) {
    const { path: given, name } = typeof folder === "string" ? { path: folder, name: undefined } : folder;
    const path = resolvePath("/", given);
    if (current.has(path)) continue;
    current.add(path);
    const edits = modify(result, ["folders", at], { path: storedPath(path, file, absolute), ...(name && { name }) }, { formattingOptions: FORMAT, isArrayInsertion: true });
    result = applyEdits(result, edits);
    at++;
  }
  return result;
}

/** Removes the entries for `folders` (and for folders inside none of the others). */
export function removeFolders(text: string, file: string, folders: readonly string[]): string {
  const data = parse(text, [], { allowTrailingComma: true }) as { folders?: unknown } | undefined;
  if (!Array.isArray(data?.folders)) return text;
  const remove = new Set(folders.map((f) => resolvePath("/", f)));
  const dir = dirname(file);
  let result = text;
  for (let i = data.folders.length - 1; i >= 0; i--) {
    const path = entryPath(data.folders[i], dir);
    if (path && remove.has(path)) result = applyEdits(result, modify(result, ["folders", i], undefined, { formattingOptions: FORMAT }));
  }
  return result;
}

/** The file's text for a new location: relative folder paths still point at the same folders. */
export function rewriteForNewLocation(text: string, oldFile: string, newFile: string, absolute = false): string {
  const data = parse(text, [], { allowTrailingComma: true }) as { folders?: unknown } | undefined;
  if (!Array.isArray(data?.folders)) return text;
  const oldDir = dirname(oldFile);
  let result = text;
  data.folders.forEach((entry, i) => {
    if (!entry || typeof entry !== "object" || typeof (entry as { path?: unknown }).path !== "string") return;
    const path = entryPath(entry, oldDir);
    if (!path) return;
    const stored = storedPath(path, newFile, absolute);
    if (stored !== (entry as { path: string }).path) {
      result = applyEdits(result, modify(result, ["folders", i, "path"], stored, { formattingOptions: FORMAT }));
    }
  });
  return result;
}

/** The innermost of `folders` that contains `path`. */
export function folderContaining<T extends { path: string }>(folders: readonly T[], path: string): T | undefined {
  let best: T | undefined;
  for (const folder of folders) {
    if (isEqualOrParent(path, folder.path) && (!best || folder.path.length > best.path.length)) best = folder;
  }
  return best;
}
