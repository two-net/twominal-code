// Path helpers for native absolute paths, on any platform. Windows paths are
// compared case-insensitively and accept both separators.
//
// Windows takes several texts for one path. The app has one of them for each:
// `c:\a\b`, as `fsPath` has it, and as the native side gives it
// (src-tauri/src/platform/paths.rs). What comes from elsewhere, such as a
// dialog, a setting, a program's output or an agent, goes through `spelled`
// or `resolvePath`. Then `===` is right for two paths of the app.

export function isWindowsPath(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("\\\\");
}

export function separatorOf(path: string): "/" | "\\" {
  return isWindowsPath(path) ? "\\" : "/";
}

export const isAbsolutePath = (path: string): boolean => path.startsWith("/") || isWindowsPath(path);

/** The one way in which the app spells a path. */
export function spelled(path: string): string {
  if (!isWindowsPath(path)) return path;
  return path.replace(/\//g, "\\").replace(/^[A-Z]:/, (drive) => drive.toLowerCase());
}

/** `path` with `/` between its parts. On Unix a backslash is part of a name. */
export const slashed = (path: string): string => (isWindowsPath(path) ? path.replace(/\\/g, "/") : path);

/** Whether `path` ends with `tail`, which is written with `/`: ".vscode/launch.json". */
export const endsIn = (path: string, tail: string): boolean => slashed(path).endsWith(`/${tail}`);

/** Whether two paths are one, also if somebody else has written one of them. */
export const samePath = (a: string, b: string): boolean => a === b || normalizeForCompare(a) === normalizeForCompare(b);

function normalizeForCompare(path: string): string {
  if (isWindowsPath(path)) {
    return path.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  }
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

/** Whether `path` is `folder` or lies inside it. */
export function isEqualOrParent(path: string, folder: string): boolean {
  const p = normalizeForCompare(path);
  const f = normalizeForCompare(folder);
  if (p === f) return true;
  const sep = isWindowsPath(folder) ? "\\" : "/";
  return p.startsWith(f.endsWith(sep) ? f : f + sep);
}

/** Where the last part of a path starts, less one. On Unix a backslash is part of a name. */
const lastSeparator = (path: string): number => (path.startsWith("/") ? path.lastIndexOf("/") : Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));

export function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = lastSeparator(trimmed);
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

export function dirname(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = lastSeparator(trimmed);
  if (index < 0) return trimmed;
  if (index === 0) return trimmed.slice(0, 1);
  // Keep the separator of a drive root ("C:\").
  if (/^[a-zA-Z]:$/.test(trimmed.slice(0, index))) return trimmed.slice(0, index + 1);
  return trimmed.slice(0, index);
}

export function join(base: string, ...parts: string[]): string {
  const sep = separatorOf(base);
  let result = base;
  for (const part of parts) {
    if (!part) continue;
    const inside = part.replace(/^[\\/]+/, "");
    result = result.replace(/[\\/]+$/, "") + sep + (sep === "\\" ? inside.replace(/\//g, "\\") : inside);
  }
  return result;
}

/** `path` relative to `folder`, with forward slashes; undefined if outside. */
export function relative(folder: string, path: string): string | undefined {
  if (!isEqualOrParent(path, folder)) return undefined;
  const rest = path.slice(folder.replace(/[\\/]+$/, "").length).replace(/^[\\/]+/, "");
  return isWindowsPath(folder) ? rest.replace(/\\/g, "/") : rest;
}

export function extname(path: string): string {
  const name = basename(path);
  const index = name.lastIndexOf(".");
  return index > 0 ? name.slice(index) : "";
}

/** `path` with "." and ".." segments resolved; `base` makes a relative path absolute. */
export function resolvePath(base: string, path: string): string {
  const absolute = spelled(isAbsolutePath(path) ? path : join(base, path));
  const windows = isWindowsPath(absolute);
  const sep = windows ? "\\" : "/";
  const root = windows ? (absolute.match(/^([a-zA-Z]:|\\\\[^\\/]+[\\/][^\\/]+)/)?.[0] ?? "") : "";
  const segments: string[] = [];
  for (const segment of absolute.slice(root.length).split(windows ? /[\\/]+/ : /\/+/)) {
    if (!segment || segment === ".") continue;
    if (segment === "..") segments.pop();
    else segments.push(segment);
  }
  return `${root}${sep}${segments.join(sep)}`;
}

/**
 * `to` relative to the folder `from`, with forward slashes, going up with
 * ".." where needed; undefined when they are on different drives.
 */
export function relativePath(from: string, to: string): string | undefined {
  const a = resolvePath("/", from);
  const b = resolvePath("/", to);
  if (isWindowsPath(a) !== isWindowsPath(b)) return undefined;
  const windows = isWindowsPath(a);
  const split = (p: string) => p.split(/[\\/]+/).filter(Boolean);
  const from_ = split(a);
  const to_ = split(b);
  const same = (x: string, y: string) => (windows ? x.toLowerCase() === y.toLowerCase() : x === y);
  if (windows && !same(from_[0] ?? "", to_[0] ?? "")) return undefined;
  let common = 0;
  while (common < from_.length && common < to_.length && same(from_[common]!, to_[common]!)) common++;
  const ups = from_.slice(common).map(() => "..");
  return [...ups, ...to_.slice(common)].join("/");
}
