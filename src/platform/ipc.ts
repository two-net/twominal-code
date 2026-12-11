// Typed client for the Rust services (src-tauri/src). No logic lives here:
// each function is one command.

import { invoke } from "@tauri-apps/api/core";

export interface AppPaths {
  userDir: string;
  dataDir: string;
  logDir: string;
  homeDir: string | null;
}

export interface WindowTarget {
  path: string;
  name: string;
  kind: "folder" | "file";
  exists: boolean;
}

export interface WindowContext {
  productName: string;
  version: string;
  os: string;
  label: string;
  target: WindowTarget | null;
  paths: AppPaths;
}

export const windowContext = () => invoke<WindowContext>("window_context");
export const openPaths = (paths: string[]) => invoke<void>("open_paths", { paths });
export const newWindow = () => invoke<void>("new_window");
export const closeWindow = () => invoke<void>("close_window");

// ---- Files ----

export interface Stat {
  kind: "file" | "directory" | "other";
  size: number;
  /** Milliseconds since the epoch, with sub-millisecond precision. */
  mtime: number;
  readonly: boolean;
  symlink: boolean;
}

/** The error every platform command rejects with. */
export interface PlatformError {
  code: string;
  message: string;
}

export function isPlatformError(err: unknown, code?: string): err is PlatformError {
  return (
    typeof err === "object" &&
    err !== null &&
    typeof (err as PlatformError).code === "string" &&
    (code === undefined || (err as PlatformError).code === code)
  );
}

export function errorMessage(err: unknown): string {
  if (isPlatformError(err)) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

export const stat = (path: string) => invoke<Stat>("fs_stat", { path });

export async function readFile(path: string): Promise<Uint8Array> {
  const buffer = await invoke<ArrayBuffer>("fs_read", { path });
  return new Uint8Array(buffer);
}

export interface WriteOptions {
  /** Fail with `EEXIST` rather than replace an existing file. */
  noOverwrite?: boolean;
  /** Create missing parent folders. */
  mkdirp?: boolean;
  /** Fail with `ECONFLICT` unless the file on disk still has this version. */
  expect?: { mtime: number; size: number };
}

export function writeFile(path: string, contents: Uint8Array, options: WriteOptions = {}) {
  const headers: Record<string, string> = { "x-path": encodeURIComponent(path) };
  if (options.noOverwrite) headers["x-no-overwrite"] = "1";
  if (options.mkdirp) headers["x-mkdirp"] = "1";
  if (options.expect) {
    headers["x-etag-mtime"] = String(options.expect.mtime);
    headers["x-etag-size"] = String(options.expect.size);
  }
  return invoke<Stat>("fs_write", contents, { headers });
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Reads a UTF-8 file, or `undefined` if it does not exist. */
export async function readTextFile(path: string): Promise<string | undefined> {
  try {
    return decoder.decode(await readFile(path));
  } catch (err) {
    if (isPlatformError(err, "ENOENT")) return undefined;
    throw err;
  }
}

export function writeTextFile(path: string, text: string, options: WriteOptions = {}) {
  return writeFile(path, encoder.encode(text), options);
}
