// Path helpers for native absolute paths, on any platform. Windows paths are
// compared case-insensitively and accept both separators.

export function isWindowsPath(path: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith("\\\\");
}

export function separatorOf(path: string): "/" | "\\" {
  return isWindowsPath(path) ? "\\" : "/";
}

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

export function basename(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed;
}

export function dirname(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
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
    result = result.replace(/[\\/]+$/, "") + sep + part.replace(/^[\\/]+/, "");
  }
  return result;
}

/** `path` relative to `folder`, with forward slashes; undefined if outside. */
export function relative(folder: string, path: string): string | undefined {
  if (!isEqualOrParent(path, folder)) return undefined;
  const rest = path.slice(folder.replace(/[\\/]+$/, "").length).replace(/^[\\/]+/, "");
  return rest.replace(/\\/g, "/");
}

export function extname(path: string): string {
  const name = basename(path);
  const index = name.lastIndexOf(".");
  return index > 0 ? name.slice(index) : "";
}
