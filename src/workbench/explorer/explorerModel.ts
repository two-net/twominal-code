// The explorer's tree: folders load their children when first expanded,
// `files.exclude` hides entries, and changes on disk refresh the folders
// they touch, keeping what is expanded.

import { signal } from "@preact/signals";
import { isWindows, os } from "../../base/os";
import { t } from "../../base/l10n";
import { basename, dirname, extname, isEqualOrParent, join, relative } from "../../base/paths";
import type { DirEntry, FileChange } from "../../platform/ipc";

export type SortOrder = "default" | "mixed" | "filesFirst" | "type" | "modified" | "foldersNestsFiles";

export class ExplorerItem {
  /** Undefined until loaded. */
  children: ExplorerItem[] | undefined;
  expanded = false;

  constructor(
    public path: string,
    public name: string,
    public readonly isDirectory: boolean,
    public parent: ExplorerItem | undefined,
    public readonly symlink = false,
  ) {}

  get depth(): number {
    let depth = 0;
    for (let p = this.parent; p?.parent; p = p.parent) depth++;
    return depth;
  }
}

export function compareNames(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }) || (a < b ? -1 : a > b ? 1 : 0);
}

export function sortItems(items: ExplorerItem[], order: SortOrder): ExplorerItem[] {
  const byName = (a: ExplorerItem, b: ExplorerItem) => compareNames(a.name, b.name);
  const foldersFirst = (a: ExplorerItem, b: ExplorerItem) => Number(b.isDirectory) - Number(a.isDirectory);
  switch (order) {
    case "mixed":
      return items.sort(byName);
    case "filesFirst":
      return items.sort((a, b) => -foldersFirst(a, b) || byName(a, b));
    case "type":
      return items.sort((a, b) => foldersFirst(a, b) || compareNames(extname(a.name), extname(b.name)) || byName(a, b));
    default:
      return items.sort((a, b) => foldersFirst(a, b) || byName(a, b));
  }
}

export interface ExplorerSource {
  list(path: string): Promise<DirEntry[]>;
  /**
   * Whether a path, relative to its workspace folder `root`, is hidden;
   * siblings for `when` clauses.
   */
  excluded(relativePath: string, siblings: () => string[], root: string): boolean;
  sortOrder(): SortOrder;
}

export interface ExplorerRoot {
  path: string;
  name: string;
}

/**
 * One folder's tree, or, for a multi-root workspace, a tree whose top
 * level is the workspace folders (under an unseen `root`).
 */
export class ExplorerModel {
  readonly root: ExplorerItem;
  /** The workspace folders are the top level of the tree. */
  readonly multiRoot: boolean;
  /** Bumped on every change to the tree, for rendering. */
  readonly version = signal(0);
  private loading = new Map<ExplorerItem, Promise<void>>();

  constructor(
    roots: string | readonly ExplorerRoot[],
    private readonly source: ExplorerSource,
  ) {
    const list = typeof roots === "string" ? [{ path: roots, name: basename(roots) }] : roots;
    this.multiRoot = list.length !== 1;
    if (this.multiRoot) {
      this.root = new ExplorerItem("", "", true, undefined);
      this.root.children = list.map((r) => new ExplorerItem(r.path, r.name, true, this.root));
    } else {
      this.root = new ExplorerItem(list[0]!.path, list[0]!.name, true, undefined);
    }
    this.root.expanded = true;
  }

  /** The workspace folders' items. */
  roots(): ExplorerItem[] {
    return this.multiRoot ? [...(this.root.children ?? [])] : [this.root];
  }

  /** Whether `item` is a workspace folder (or the tree's unseen root). */
  isRoot(item: ExplorerItem): boolean {
    return item === this.root || (this.multiRoot && item.parent === this.root);
  }

  /** The workspace folder `item` is in. */
  rootOf(item: ExplorerItem): ExplorerItem {
    if (!this.multiRoot) return this.root;
    let current = item;
    while (current.parent && current.parent !== this.root) current = current.parent;
    return current;
  }

  /** Where new files go with nothing selected: the (first) folder. */
  defaultFolder(): ExplorerItem | undefined {
    return this.roots()[0];
  }

  /** The workspace folder item that contains `path` (the innermost). */
  private rootFor(path: string): ExplorerItem | undefined {
    let best: ExplorerItem | undefined;
    for (const root of this.roots()) {
      if (isEqualOrParent(path, root.path) && (!best || root.path.length > best.path.length)) best = root;
    }
    return best;
  }

  private changed(): void {
    this.version.value++;
  }

  /** Lists a folder, reusing the items it already had so their state stays. */
  load(item: ExplorerItem): Promise<void> {
    // The unseen root of a multi-root tree holds the folders; nothing to list.
    if (this.multiRoot && item === this.root) return Promise.resolve();
    const pending = this.loading.get(item);
    if (pending) return pending;
    const run = (async () => {
      let entries: DirEntry[];
      try {
        entries = await this.source.list(item.path);
      } catch {
        // Gone or unreadable: show it empty.
        entries = [];
      }
      const names = entries.map((e) => e.name);
      const previous = new Map((item.children ?? []).map((c) => [`${c.name}\0${c.isDirectory}`, c]));
      const children: ExplorerItem[] = [];
      const root = this.rootOf(item).path;
      for (const entry of entries) {
        const path = join(item.path, entry.name);
        const rel = relative(root, path) ?? entry.name;
        if (this.source.excluded(rel, () => names, root)) continue;
        const isDirectory = entry.kind === "directory";
        const existing = previous.get(`${entry.name}\0${isDirectory}`);
        children.push(existing ?? new ExplorerItem(path, entry.name, isDirectory, item, entry.symlink));
      }
      item.children = sortItems(children, this.source.sortOrder());
      this.changed();
    })();
    this.loading.set(item, run);
    run.finally(() => this.loading.delete(item)).catch(() => undefined);
    return run;
  }

  async expand(item: ExplorerItem): Promise<void> {
    if (!item.isDirectory) return;
    if (!item.children) await this.load(item);
    if (!item.expanded) {
      item.expanded = true;
      this.changed();
    }
  }

  collapse(item: ExplorerItem): void {
    if (!item.expanded || item === this.root) return;
    item.expanded = false;
    this.changed();
  }

  collapseAll(): void {
    const walk = (item: ExplorerItem) => {
      for (const child of item.children ?? []) {
        child.expanded = false;
        walk(child);
      }
    };
    walk(this.root);
    this.changed();
  }

  /** The visible rows: expanded folders' children, in order. */
  rows(): ExplorerItem[] {
    const result: ExplorerItem[] = [];
    const walk = (item: ExplorerItem) => {
      for (const child of item.children ?? []) {
        result.push(child);
        if (child.expanded) walk(child);
      }
    };
    walk(this.root);
    return result;
  }

  /** The loaded item at `path`, if any. */
  find(path: string): ExplorerItem | undefined {
    const root = this.rootFor(path);
    if (!root) return undefined;
    let item: ExplorerItem | undefined = root;
    const rel = relative(root.path, path);
    if (!rel) return root;
    for (const segment of rel.split("/")) {
      item = item?.children?.find((c) => c.name === segment);
      if (!item) return undefined;
    }
    return item;
  }

  /** Expands the folders down to `path` and returns its item. */
  async reveal(path: string): Promise<ExplorerItem | undefined> {
    const root = this.rootFor(path);
    const rel = root ? relative(root.path, path) : undefined;
    if (!root || rel === undefined) return undefined;
    let item = root;
    if (!rel) return item;
    const segments = rel.split("/");
    for (let i = 0; i < segments.length; i++) {
      if (!item.children) await this.load(item);
      const child = item.children?.find((c) => c.name === segments[i]);
      if (!child) return undefined;
      if (i < segments.length - 1) await this.expand(child);
      item = child;
    }
    return item;
  }

  /** Refreshes the loaded folders that `changes` touch. */
  async applyChanges(changes: readonly FileChange[]): Promise<void> {
    const folders = new Set<ExplorerItem>();
    for (const change of changes) {
      if (change.kind === "changed") continue;
      const parent = this.find(dirname(change.path));
      if (parent?.children) folders.add(parent);
    }
    await Promise.all([...folders].map((f) => this.load(f)));
  }

  /** Reloads every loaded folder, e.g. after `files.exclude` changes. */
  async refreshAll(): Promise<void> {
    const loaded: ExplorerItem[] = [];
    const walk = (item: ExplorerItem) => {
      if (!item.children) return;
      loaded.push(item);
      item.children.forEach(walk);
    };
    walk(this.root);
    await Promise.all(loaded.map((f) => this.load(f)));
  }
}

/** "name copy.ext", "name copy 2.ext", ... the first not in `taken`. */
export function incrementName(name: string, isDirectory: boolean, taken: (name: string) => boolean): string {
  const ext = isDirectory ? "" : extname(name);
  const stem = ext ? name.slice(0, -ext.length) : name;
  const base = stem.replace(/ copy( \d+)?$/, "");
  for (let n = 1; ; n++) {
    const candidate = `${base} copy${n > 1 ? ` ${n}` : ""}${ext}`;
    if (!taken(candidate)) return candidate;
  }
}

/** Whether Windows takes it. It has names for devices in every folder, and drops a dot or a space at the end. */
const isWindowsName = (name: string): boolean => !/[:*?"<>|\x00-\x1f]|[. ]$/.test(name) && !/^(con|prn|aux|nul|clock\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(name);

/**
 * Why a name cannot be used for a new or renamed entry, or undefined. A name
 * with slashes makes folders on the way; it may start in an existing folder.
 */
export function validateName(
  name: string,
  siblings: readonly { name: string; isDirectory: boolean }[],
  current?: string,
): string | undefined {
  const trimmed = name.trim();
  if (!trimmed) return t("A file or folder name must be provided.");
  if (/^[\\/]|[\\/]$/.test(trimmed)) return t("A file or folder name cannot start or end with a slash.");
  const segments = trimmed.split(/[\\/]/);
  if (segments.some((s) => s === "." || s === ".." || s === "" || (isWindows() && !isWindowsName(s)))) return t("The name **{0}** is not valid as a file or folder name.", trimmed);
  const first = segments[0];
  // On Linux, names that differ in their case only are two files.
  const same = (one: string, other: string) => (os() === "linux" ? one === other : one.toLowerCase() === other.toLowerCase());
  const clash = siblings.find((s) => same(s.name, first) && s.name !== current);
  if (clash && !(clash.isDirectory && segments.length > 1)) {
    return t("A file or folder **{0}** already exists at this location. Please choose a different name.", first);
  }
  return undefined;
}
