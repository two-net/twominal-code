// What an extension's manifest adds to the app without running anything
// (SRS EXT-5): languages, themes, menus and so on. Each kind is a
// contribution point, under its key in `contributes`.
//
// A point puts in what one extension wrote, and gives back how to take it
// out again. So an extension that is installed, enabled, disabled or removed
// takes effect at once.

import { batch, effect, untracked, type ReadonlySignal } from "@preact/signals";
import { DisposableStore, type Disposable } from "../../base/event";
import { t } from "../../base/l10n";
import { isEqualOrParent, resolvePath } from "../../base/paths";
import type { ExtensionEntry } from "../../extension-host/client/catalog";
import { errorMessage, readTextFile } from "../../platform/ipc";
import { batchSettings } from "../config/schema";
import { mainLog } from "../output/output";

/** One extension, for a contribution point. */
export interface Contributor {
  readonly id: string;
  readonly name: string;
  readonly builtin: boolean;
  /** Its folder. */
  readonly path: string;
  /** A file of the extension, by its path in the manifest. Undefined for one that is not inside its folder. */
  file(path: unknown): string | undefined;
  /** The same for a full path, as from a file of the extension that names others. */
  owns(path: string): string | undefined;
  /** Whether its manifest asks for this event to start it, word by word. */
  startsOn(event: string): boolean;
  /** Tells the log that something in the manifest is wrong. The rest still counts. */
  warn(message: string): void;
}

export type ContributionPoint = (extension: Contributor, value: unknown) => Disposable | void;

const points = new Map<string, ContributionPoint>();
/** Names a point. All have to be there before `startContributions`. */
export function contributionPoint(key: string, add: ContributionPoint): void {
  points.set(key, add);
}

export type Json = Record<string, unknown>;
export const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
/** A point's value as a list of objects. Most are one; some allow a single object. */
export const objects = (value: unknown): Json[] => (Array.isArray(value) ? value : [value]).filter(isObject);
export const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);
export const texts = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === "string" && v !== "");

/** Reads a file of an extension; a missing one is an error. */
export async function readExtensionFile(path: string): Promise<string> {
  const found = await readTextFile(path);
  if (found === undefined) throw new Error(t("{0} does not exist.", path));
  return found;
}

export function contributorOf(entry: Pick<ExtensionEntry, "id" | "name" | "builtin" | "installed"> & { manifest?: ExtensionEntry["manifest"] }): Contributor {
  const { path } = entry.installed;
  const owns = (full: string) => (isEqualOrParent(full, path) ? full : undefined);
  return {
    id: entry.id,
    name: entry.name,
    builtin: entry.builtin,
    path,
    file: (inside) => {
      if (typeof inside !== "string" || !inside) return undefined;
      return owns(resolvePath(path, inside.replace(/^\/+/, "")));
    },
    owns,
    startsOn: (event) => !!entry.manifest?.activationEvents.includes(event),
    warn: (message) => mainLog.warn(`Extension ${entry.id}: ${message}`),
  };
}

function contribute(entry: ExtensionEntry): Disposable {
  const store = new DisposableStore();
  const extension = contributorOf(entry);
  const contributes = entry.manifest?.contributes ?? {};
  // In the order the points were named: what others build on comes first.
  for (const [key, add] of points) {
    const value = contributes[key];
    if (value === undefined || value === null) continue;
    try {
      const added = add(extension, value);
      if (added) store.add(added);
    } catch (error) {
      extension.warn(`"${key}" cannot be used: ${errorMessage(error)}`);
    }
  }
  return store;
}

/** Follows which extensions are on. Where two say different things, the later one counts: the app's own come first. */
export function startContributions(enabled: ReadonlySignal<readonly ExtensionEntry[]>): void {
  const active = new Map<string, { path: string; added: Disposable }>();
  effect(() => {
    const now = [...enabled.value].sort((a, b) => Number(b.builtin) - Number(a.builtin));
    const change = () => {
      const wanted = new Map(now.map((entry) => [entry.key, entry.installed.path]));
      for (const [key, { path, added }] of active) {
        if (wanted.get(key) === path) continue;
        active.delete(key);
        added.dispose();
      }
      for (const entry of now) {
        if (!active.has(entry.key)) active.set(entry.key, { path: entry.installed.path, added: contribute(entry) });
      }
    };
    untracked(() => batch(() => batchSettings(change)));
  });
}
