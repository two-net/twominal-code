// Extensions that start when the workspace has a certain file (SRS EXT-7):
// "workspaceContains:Cargo.toml", or a pattern such as "**/*.csproj".

import { access, glob } from "node:fs/promises";
import { join } from "node:path";
import type { Extension } from "./extension";

const EVENT = "workspaceContains:";
/** A large folder is not searched to the end. */
const LIMIT = 7000;
/** Others' files, of which there can be very many. */
const LEFT_OUT = new Set(["node_modules", ".git", "bower_components"]);

async function has(folder: string, pattern: string, signal: AbortSignal): Promise<boolean> {
  if (!/[*?{[]/.test(pattern)) {
    return access(join(folder, pattern)).then(
      () => true,
      () => false,
    );
  }
  try {
    for await (const _found of glob(pattern, { cwd: folder, exclude: (name) => signal.aborted || LEFT_OUT.has(name) })) return true;
  } catch {
    // A folder that cannot be read has nothing to offer.
  }
  return false;
}

/** The event that holds, if one does. */
export async function containedEvent(extension: Extension, folders: readonly string[]): Promise<string | undefined> {
  const events = extension.manifest.activationEvents.filter((event) => event.startsWith(EVENT));
  if (!events.length) return undefined;
  const ended = new AbortController();
  const timer = setTimeout(() => ended.abort(), LIMIT);
  try {
    // Names first: they need no search.
    for (const event of events.sort((a, b) => Number(/[*?{[]/.test(a)) - Number(/[*?{[]/.test(b)))) {
      for (const folder of folders) if (!ended.signal.aborted && (await has(folder, event.slice(EVENT.length), ended.signal))) return event;
    }
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
