// Git status as the Source Control view and decorations show it, following
// VS Code's Git extension (MIT): its resource groups, status letters,
// colours and folder propagation, plus the change bars of the editor gutter.

import { t } from "../../base/l10n";
import { diffLines } from "../../base/lines";
import type { GitFileStatus, GitHead } from "../../platform/ipc";

export type GroupId = "merge" | "index" | "workingTree" | "untracked";

export type StatusType =
  | "INDEX_MODIFIED"
  | "INDEX_ADDED"
  | "INDEX_DELETED"
  | "INDEX_RENAMED"
  | "INDEX_COPIED"
  | "MODIFIED"
  | "DELETED"
  | "UNTRACKED"
  | "IGNORED"
  | "INTENT_TO_ADD"
  | "INTENT_TO_RENAME"
  | "TYPE_CHANGED"
  | "ADDED_BY_US"
  | "ADDED_BY_THEM"
  | "DELETED_BY_US"
  | "DELETED_BY_THEM"
  | "BOTH_ADDED"
  | "BOTH_DELETED"
  | "BOTH_MODIFIED";

export interface GitResource {
  group: GroupId;
  type: StatusType;
  /** Relative to the repository root, with forward slashes. */
  rel: string;
  /** A rename's or copy's source. */
  origRel?: string;
  /** The repository's root, set by the repository. */
  root?: string;
}

export type UntrackedChanges = "mixed" | "separate" | "hidden";

const CONFLICTS: Record<string, StatusType> = {
  DD: "BOTH_DELETED",
  AU: "ADDED_BY_US",
  UD: "DELETED_BY_THEM",
  UA: "ADDED_BY_THEM",
  DU: "DELETED_BY_US",
  AA: "BOTH_ADDED",
  UU: "BOTH_MODIFIED",
};

const INDEX: Record<string, StatusType> = {
  M: "INDEX_MODIFIED",
  A: "INDEX_ADDED",
  D: "INDEX_DELETED",
  R: "INDEX_RENAMED",
  C: "INDEX_COPIED",
  T: "TYPE_CHANGED",
};

const WORKING_TREE: Record<string, StatusType> = {
  M: "MODIFIED",
  D: "DELETED",
  A: "INTENT_TO_ADD",
  R: "INTENT_TO_RENAME",
  T: "TYPE_CHANGED",
};

export type ResourceGroups = Record<GroupId, GitResource[]>;

/** Sorts status entries into VS Code's groups: Merge, Staged, Changes and (if separate) Untracked. */
export function resourceGroups(files: readonly GitFileStatus[], untracked: UntrackedChanges = "mixed"): ResourceGroups {
  const groups: ResourceGroups = { merge: [], index: [], workingTree: [], untracked: [] };
  for (const file of files) {
    if (file.xy === "??") {
      if (untracked === "hidden") continue;
      groups[untracked === "separate" ? "untracked" : "workingTree"].push({ group: untracked === "separate" ? "untracked" : "workingTree", type: "UNTRACKED", rel: file.path });
      continue;
    }
    const conflict = CONFLICTS[file.xy];
    if (conflict) {
      groups.merge.push({ group: "merge", type: conflict, rel: file.path });
      continue;
    }
    const [x = ".", y = "."] = file.xy;
    const staged = INDEX[x];
    if (staged) groups.index.push({ group: "index", type: staged, rel: file.path, origRel: file.origPath });
    const changed = WORKING_TREE[y];
    if (changed) groups.workingTree.push({ group: "workingTree", type: changed, rel: file.path });
  }
  for (const list of Object.values(groups)) list.sort((a, b) => compareRel(a.rel, b.rel));
  return groups;
}

function compareRel(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function statusLetter(type: StatusType): string {
  switch (type) {
    case "INDEX_MODIFIED":
    case "MODIFIED":
      return "M";
    case "INDEX_ADDED":
    case "INTENT_TO_ADD":
      return "A";
    case "INDEX_DELETED":
    case "DELETED":
      return "D";
    case "INDEX_RENAMED":
    case "INTENT_TO_RENAME":
      return "R";
    case "TYPE_CHANGED":
      return "T";
    case "UNTRACKED":
      return "U";
    case "IGNORED":
      return "I";
    case "INDEX_COPIED":
      return "C";
    default:
      // Conflicts: "!" rather than ⚠, as in VS Code.
      return "!";
  }
}

const TEXTS: Record<StatusType, string> = {
  INDEX_MODIFIED: t("Index Modified"),
  MODIFIED: t("Modified"),
  INDEX_ADDED: t("Index Added"),
  INDEX_DELETED: t("Index Deleted"),
  DELETED: t("Deleted"),
  INDEX_RENAMED: t("Index Renamed"),
  INDEX_COPIED: t("Index Copied"),
  UNTRACKED: t("Untracked"),
  IGNORED: t("Ignored"),
  INTENT_TO_ADD: t("Intent to Add"),
  INTENT_TO_RENAME: t("Intent to Rename"),
  TYPE_CHANGED: t("Type Changed"),
  BOTH_DELETED: t("Conflict: Both Deleted"),
  ADDED_BY_US: t("Conflict: Added By Us"),
  DELETED_BY_THEM: t("Conflict: Deleted By Them"),
  ADDED_BY_THEM: t("Conflict: Added By Them"),
  DELETED_BY_US: t("Conflict: Deleted By Us"),
  BOTH_ADDED: t("Conflict: Both Added"),
  BOTH_MODIFIED: t("Conflict: Both Modified"),
};

export function statusText(type: StatusType): string {
  return TEXTS[type];
}

export type GitColor = "added" | "modified" | "deleted" | "renamed" | "untracked" | "ignored" | "conflicting" | "stageModified" | "stageDeleted";

/** The `gitDecoration.*ResourceForeground` colour a status shows in. */
export function statusColor(type: StatusType): GitColor {
  switch (type) {
    case "INDEX_MODIFIED":
      return "stageModified";
    case "MODIFIED":
    case "TYPE_CHANGED":
      return "modified";
    case "INDEX_DELETED":
      return "stageDeleted";
    case "DELETED":
      return "deleted";
    case "INDEX_ADDED":
    case "INTENT_TO_ADD":
      return "added";
    case "INDEX_COPIED":
    case "INDEX_RENAMED":
    case "INTENT_TO_RENAME":
      return "renamed";
    case "UNTRACKED":
      return "untracked";
    case "IGNORED":
      return "ignored";
    default:
      return "conflicting";
  }
}

/** Deleted files keep their colour to themselves; everything else colours its folders. */
export function propagates(type: StatusType): boolean {
  return type !== "DELETED" && type !== "INDEX_DELETED";
}

export interface GitDecoration {
  letter?: string;
  color: GitColor;
  tooltip: string;
  strikethrough?: boolean;
}

/** Which colour a folder takes when its files differ: the first in this list wins. */
const FOLDER_ORDER: GitColor[] = ["conflicting", "modified", "stageModified", "added", "renamed", "untracked"];

export interface Decorations {
  /** By path relative to the root. */
  files: Map<string, GitDecoration>;
  /** Folders (relative, "" is the root) that contain decorated files. */
  folders: Map<string, GitColor>;
  /** Ignored paths; folders end with "/". */
  ignored: string[];
}

/**
 * The explorer's and tabs' decorations. As in VS Code, Changes override
 * Staged, and Merge overrides both.
 */
export function decorations(groups: ResourceGroups, ignored: readonly string[]): Decorations {
  const files = new Map<string, GitDecoration>();
  const order: GroupId[] = ["index", "untracked", "workingTree", "merge"];
  for (const id of order) {
    for (const r of groups[id]) {
      files.set(r.rel, {
        letter: statusLetter(r.type),
        color: statusColor(r.type),
        tooltip: statusText(r.type),
        strikethrough: r.type === "DELETED" || r.type === "INDEX_DELETED",
      });
    }
  }
  const folders = new Map<string, GitColor>();
  for (const id of order) {
    for (const r of groups[id]) {
      if (!propagates(r.type)) continue;
      const color = files.get(r.rel)!.color;
      for (let folder = parentOf(r.rel); folder !== undefined; folder = parentOf(folder)) {
        const current = folders.get(folder);
        if (current === undefined || rank(color) < rank(current)) folders.set(folder, color);
      }
    }
  }
  return { files, folders, ignored: [...ignored] };
}

function rank(color: GitColor): number {
  const index = FOLDER_ORDER.indexOf(color);
  return index < 0 ? FOLDER_ORDER.length : index;
}

/** "a/b/c" → "a/b" → "a" → "" → undefined. */
function parentOf(rel: string): string | undefined {
  if (rel === "") return undefined;
  const slash = rel.lastIndexOf("/");
  return slash < 0 ? "" : rel.slice(0, slash);
}

/** Whether `rel` is ignored: listed itself, or inside an ignored folder. */
export function isIgnored(rel: string, ignored: readonly string[]): boolean {
  // There can be thousands, and every row of the Explorer asks.
  let entries = ignoredSets.get(ignored);
  if (!entries) ignoredSets.set(ignored, (entries = new Set(ignored)));
  if (entries.has(rel)) return true;
  for (let end = rel.length; end > 0; end = rel.lastIndexOf("/", end - 1)) if (entries.has(`${rel.slice(0, end)}/`)) return true;
  return false;
}
const ignoredSets = new WeakMap<readonly string[], ReadonlySet<string>>();

/** The text of a `.gitignore` with more files in it, each on a line of its own at the end, as VS Code adds them. */
export function withIgnored(text: string, rels: readonly string[]): string {
  // "[" begins a set of characters, and "#" and "!" mean something at the start of a line.
  const lines = rels.map((rel) => rel.replace(/\[/g, "\\[").replace(/^[#!]/, "\\$&"));
  const last = text.slice(text.lastIndexOf("\n") + 1);
  return `${text}${last.trim() ? "\n" : ""}${lines.join("\n")}\n`;
}

/** The status bar's branch: "main", "main*" with changes, "+" staged, "!" conflicts; a detached commit by its short id. */
export function branchLabel(head: GitHead, groups: ResourceGroups): string {
  const name = head.branch ?? (head.commit ? head.commit.slice(0, 8) : "");
  const dirty = groups.workingTree.length > 0 || groups.untracked.length > 0 ? "*" : "";
  const staged = groups.index.length > 0 ? "+" : "";
  const merge = groups.merge.length > 0 ? "!" : "";
  return `${name}${dirty}${staged}${merge}`;
}

export interface DirtyChange {
  kind: "added" | "modified" | "deleted";
  /** 1-based lines in the modified text. A deletion sits after `startLine` (0: before the first line). */
  startLine: number;
  endLine: number;
}

/** The lines of a text, whatever ends them. */
export const linesOf = (text: string): string[] => text.split(/\r\n|\r|\n/);

/** The editor gutter's change bars for the lines `modified` against `original`. */
export function dirtyChanges(original: readonly string[], modified: readonly string[]): DirtyChange[] {
  return diffLines(original, modified).map((c) => {
    if (c.originalLength === 0) return { kind: "added", startLine: c.modifiedStart + 1, endLine: c.modifiedStart + c.modifiedLength };
    if (c.modifiedLength === 0) return { kind: "deleted", startLine: c.modifiedStart, endLine: c.modifiedStart };
    return { kind: "modified", startLine: c.modifiedStart + 1, endLine: c.modifiedStart + c.modifiedLength };
  });
}
