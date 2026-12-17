// The explorer's state (selection, focus, inline editing, cut and copy) and
// its file operations: create, rename, move, copy, delete. Editors follow
// renamed and moved files.

import { batch, signal } from "@preact/signals";
import { message } from "@tauri-apps/plugin-dialog";
import { canRestore, moveToTrash } from "../ui/systemWords";
import { plural, t } from "../../base/l10n";
import { basename, dirname, isEqualOrParent, join, relative } from "../../base/paths";
import { excludeMatcher, type GlobExpression } from "../../base/glob";
import { clipboardFiles, clipboardSetFiles, errorMessage, listDir } from "../../platform/ipc";
import { configuration } from "../config/configuration";
import { settingValue } from "../config/settingValue";
import { unsaved } from "../editor/documents";
import { editors, type EditorEntry, type OpenOptions } from "../editor/editors";
import { copyFile, createFile, createFolder, deleteFiles, moveFile } from "../files/fileOperations";
import { restoreMaximizedPanel } from "../layout/layout";
import { notifications } from "../notifications/notifications";
import { product } from "../product";
import { ExplorerItem, ExplorerModel, incrementName, type ExplorerRoot, type SortOrder } from "./explorerModel";

export type EditState =
  | { kind: "new"; parent: ExplorerItem; isDirectory: boolean }
  | { kind: "rename"; item: ExplorerItem };

class Explorer {
  model: ExplorerModel | undefined;
  readonly selection = signal<readonly ExplorerItem[]>([]);
  readonly focused = signal<ExplorerItem | undefined>(undefined);
  /** Where shift-selection extends from. */
  anchor: ExplorerItem | undefined;
  readonly edit = signal<EditState | undefined>(undefined);
  /** Paths cut or copied in the explorer, for Paste. */
  readonly clipboard = signal<{ paths: string[]; cut: boolean } | undefined>(undefined);
  /** The view has keyboard focus. */
  readonly viewFocused = signal(false);
  /** Set by the view while mounted. */
  view?: { focus(): void; reveal(item: ExplorerItem): void };

  private readonly leftOut: ((path: string) => boolean)[] = [];
  /** Leaves out the files that `hidden` says, besides those of `files.exclude`. Refresh the model when it says others. */
  leaveOut(hidden: (path: string) => boolean): void {
    this.leftOut.push(hidden);
  }

  /** Shows the workspace folders; each has its own `files.exclude`. */
  start(roots: readonly ExplorerRoot[]): void {
    // One matcher per folder, made when first needed.
    let matchers = new Map<string, ReturnType<typeof excludeMatcher>>();
    const matcher = (root: string) => {
      let m = matchers.get(root);
      if (!m) matchers.set(root, (m = excludeMatcher(configuration.get<GlobExpression>("files.exclude", { resource: root }))));
      return m;
    };
    configuration.onDidChange((e) => {
      if (e.affects("files.exclude") || e.affects("explorer.sortOrder")) {
        matchers = new Map();
        void this.model?.refreshAll();
      }
    });
    this.model = new ExplorerModel(roots.length === 1 ? roots[0]!.path : roots, {
      list: listDir,
      excluded: (rel, siblings, root) => matcher(root)(rel, siblings) || this.leftOut.some((hidden) => hidden(join(root, rel))),
      sortOrder: () => settingValue<SortOrder>("explorer.sortOrder", "default"),
    });
    void this.model.load(this.model.root);
    // As VS Code: up to five folders start expanded.
    if (this.model.multiRoot) for (const root of this.model.roots().slice(0, 5)) void this.model.expand(root);
  }

  /**
   * Expanded folders, parents first, for the saved state: relative to the
   * folder, or absolute (folders included) in a multi-root workspace.
   */
  expandedFolders(): string[] {
    const model = this.model;
    if (!model) return [];
    const result: string[] = [];
    const walk = (item: ExplorerItem) => {
      for (const child of item.children ?? []) {
        if (!child.expanded) continue;
        if (model.multiRoot) result.push(child.path);
        else {
          const rel = relative(model.root.path, child.path);
          if (rel) result.push(rel);
        }
        walk(child);
      }
    };
    walk(model.root);
    return result;
  }

  /** Expands saved folders again; ones gone since are skipped. */
  async restoreExpanded(folders: readonly string[]): Promise<void> {
    const model = this.model;
    if (!model) return;
    await model.load(model.root);
    if (model.multiRoot) {
      // The saved state says which folders are open, not the default.
      const saved = new Set(folders);
      for (const root of model.roots()) if (!saved.has(root.path)) model.collapse(root);
    }
    for (const saved of folders) {
      const item = model.find(model.multiRoot ? saved : join(model.root.path, saved));
      if (item?.isDirectory) await model.expand(item).catch(() => undefined);
    }
  }

  /** Bumped whenever the tree changes. */
  treeVersion(): number {
    return this.model?.version.value ?? 0;
  }

  // ---- Selection ----

  select(items: readonly ExplorerItem[], focus = items[items.length - 1]): void {
    batch(() => {
      this.selection.value = items;
      this.focused.value = focus;
    });
    if (focus) this.view?.reveal(focus);
  }

  /** The items a command acts on: the selection if it holds the focus, else the focus. */
  targets(): ExplorerItem[] {
    const focused = this.focused.value;
    const selection = this.selection.value;
    if (focused && !selection.includes(focused)) return [focused];
    return [...selection];
  }

  /** The folder new entries and pastes go to: the focus if a folder, else its parent. */
  targetFolder(): ExplorerItem | undefined {
    const item = this.focused.value;
    if (!item) return this.model?.defaultFolder();
    return item.isDirectory ? item : item.parent;
  }

  // ---- Open ----

  /** Opens a file in an editor. A maximized panel makes room for it, as in VS Code. */
  openFile(path: string, options: OpenOptions = {}): Promise<EditorEntry> {
    restoreMaximizedPanel();
    return editors.openFile(path, options);
  }

  // ---- Create and rename ----

  async startNew(isDirectory: boolean, parent = this.targetFolder()): Promise<void> {
    if (!this.model || !parent) return;
    await this.model.expand(parent);
    this.edit.value = { kind: "new", parent, isDirectory };
  }

  startRename(item = this.focused.value): void {
    if (!item || this.model?.isRoot(item)) return;
    this.edit.value = { kind: "rename", item };
  }

  cancelEdit(): void {
    this.edit.value = undefined;
    this.view?.focus();
  }

  async commitNew(parent: ExplorerItem, isDirectory: boolean, name: string): Promise<void> {
    this.edit.value = undefined;
    const path = join(parent.path, ...name.trim().split(/[\\/]/));
    try {
      if (isDirectory) await createFolder(path);
      else await createFile(path, undefined, { overwrite: true });
    } catch (err) {
      notifications.error(t("Cannot create '{0}': {1}", name, errorMessage(err)));
      return;
    }
    await this.model?.load(parent);
    const item = await this.model?.reveal(path);
    if (item) this.select([item]);
    if (isDirectory) this.view?.focus();
    else await this.openFile(path, { preview: false });
  }

  async commitRename(item: ExplorerItem, name: string): Promise<void> {
    this.edit.value = undefined;
    this.view?.focus();
    const trimmed = name.trim();
    if (trimmed === item.name) return;
    const to = join(dirname(item.path), ...trimmed.split(/[\\/]/));
    await this.moveTo(item.path, to, false);
    const moved = await this.model?.reveal(to);
    if (moved) this.select([moved]);
  }

  /**
   * Renames or moves `from` to `to`, making folders on the way, and moves
   * open editors with it.
   */
  private async moveTo(from: string, to: string, overwrite: boolean): Promise<boolean> {
    try {
      await moveFile(from, to, overwrite);
    } catch (err) {
      notifications.error(t("Cannot move '{0}': {1}", basename(from), errorMessage(err)));
      return false;
    }
    await this.reloadParents([from, to]);
    return true;
  }

  private async reloadParents(paths: string[]): Promise<void> {
    const folders = new Set<ExplorerItem>();
    for (const path of paths) {
      const parent = this.model?.find(dirname(path));
      if (parent?.children) folders.add(parent);
    }
    await Promise.all([...folders].map((f) => this.model!.load(f)));
  }

  // ---- Move and copy ----

  /** Drag and drop: moves (or copies) `paths` into `folder`. */
  async drop(paths: string[], folder: ExplorerItem, copyItems: boolean): Promise<void> {
    const sources = paths.filter((p) => !isEqualOrParent(folder.path, p) && (copyItems || dirname(p) !== folder.path));
    if (sources.length === 0) return;
    if (!copyItems && settingValue("explorer.confirmDragAndDrop", true)) {
      const question =
        sources.length === 1
          ? t("Are you sure you want to move '{0}' into '{1}'?", basename(sources[0]), folder.name)
          : plural(sources.length, "Are you sure you want to move the following file/folder into '{1}'?", "Are you sure you want to move the following {0} files/folders into '{1}'?", folder.name);
      const answer = await message(question, {
        title: product.name,
        kind: "warning",
        buttons: { ok: t("Move"), cancel: t("Cancel") },
      });
      if (answer !== t("Move") && answer !== "Ok") return;
    }
    await this.transfer(sources, folder, copyItems);
  }

  private async transfer(sources: string[], folder: ExplorerItem, copyItems: boolean): Promise<void> {
    await this.model?.expand(folder);
    const taken = new Set((await listDir(folder.path).catch(() => [])).map((e) => e.name));
    const results: string[] = [];
    for (const source of sources) {
      let name = basename(source);
      const sameFolder = dirname(source) === folder.path;
      if (sameFolder && !copyItems) continue;
      if (taken.has(name)) {
        if (copyItems && sameFolder) {
          name = incrementName(name, false, (n) => taken.has(n));
        } else {
          const answer = await message(t("A file or folder with the name '{0}' already exists in the destination folder. Do you want to replace it?", name), {
            title: product.name,
            kind: "warning",
            buttons: { ok: t("Replace"), cancel: t("Cancel") },
          });
          if (answer !== t("Replace") && answer !== "Ok") continue;
        }
      }
      taken.add(name);
      const target = join(folder.path, name);
      if (copyItems) {
        try {
          await copyFile(source, target, true);
          results.push(target);
        } catch (err) {
          notifications.error(t("Cannot copy '{0}': {1}", basename(source), errorMessage(err)));
        }
      } else if (await this.moveTo(source, target, true)) {
        results.push(target);
      }
    }
    await this.model?.load(folder);
    const items = (await Promise.all(results.map((p) => this.model?.reveal(p)))).filter((i): i is ExplorerItem => !!i);
    if (items.length) this.select(items);
  }

  /** Copies or cuts the selected files, for this window and for other programs. */
  async setClipboard(cut: boolean): Promise<void> {
    const paths = this.targets().filter((i) => !this.model?.isRoot(i)).map((i) => i.path);
    if (!paths.length) return;
    this.clipboard.value = { paths, cut };
    try {
      await clipboardSetFiles(paths);
    } catch (err) {
      this.clipboard.value = undefined;
      notifications.error(t("Cannot copy to the clipboard: {0}", errorMessage(err)));
    }
  }

  /** Files that were cut here move, as long as the clipboard still has them. All others are copied. */
  async paste(): Promise<void> {
    const folder = this.targetFolder();
    if (!folder) return;
    const paths = await clipboardFiles();
    const own = this.clipboard.peek();
    const cut = !!own?.cut && own.paths.length === paths.length && own.paths.every((path) => paths.includes(path));
    // They are gone from there, or something else was copied since.
    if (own?.cut) this.clipboard.value = undefined;
    if (!paths.length) return void notifications.info(t("There are no files on the clipboard."), { source: t("Explorer") });
    // Pasting a folder into itself would never end.
    const sources = paths.filter((p) => !isEqualOrParent(folder.path, p));
    await this.transfer(sources, folder, !cut);
  }

  // ---- Delete ----

  async delete(useTrash: boolean): Promise<void> {
    const items = this.targets().filter((i) => !this.model?.isRoot(i));
    if (items.length === 0) return;
    const trash = useTrash && settingValue("files.enableTrash", true);
    const { length } = items;
    const list = length > 1 ? `\n\n${items.map((i) => i.name).join("\n")}` : "";
    const dirty = unsaved.value.filter((f) => f.path && items.some((i) => isEqualOrParent(f.path!, i.path)));
    const warning = dirty.length ? `\n\n${plural(dirty.length, "You are deleting a file with unsaved changes.", "You are deleting files with unsaved changes.")}` : "";
    if (trash && (settingValue("explorer.confirmDelete", true) || dirty.length)) {
      const question = length === 1 ? t("Are you sure you want to delete '{0}'?", items[0].name) : plural(length, "Are you sure you want to delete the following file/folder?", "Are you sure you want to delete the following {0} files/folders?");
      const answer = await message(`${question}${list}\n\n${canRestore(length)}${warning}`, {
        title: product.name,
        kind: "warning",
        buttons: { ok: moveToTrash(), cancel: t("Cancel") },
      });
      if (answer !== moveToTrash() && answer !== "Ok") return;
    } else if (!trash) {
      const question =
        length === 1 ? t("Are you sure you want to permanently delete '{0}'?", items[0].name) : plural(length, "Are you sure you want to permanently delete the following file/folder?", "Are you sure you want to permanently delete the following {0} files/folders?");
      const answer = await message(`${question}${list}\n\n${t("This action is irreversible!")}${warning}`, {
        title: product.name,
        kind: "warning",
        buttons: { ok: "Delete", cancel: t("Cancel") },
      });
      if (answer !== t("Delete") && answer !== "Ok") return;
    }
    // The next row takes the selection.
    const rows = this.model?.rows() ?? [];
    const last = rows.indexOf(items[items.length - 1]);
    const next = rows.slice(last + 1).find((r) => !items.some((i) => isEqualOrParent(r.path, i.path))) ?? rows[rows.indexOf(items[0]) - 1];
    const failures = await deleteFiles(items.map((i) => i.path), trash);
    for (const { path, error } of failures) notifications.error(t("Cannot delete '{0}': {1}", basename(path), errorMessage(error)));
    await this.reloadParents(items.map((i) => i.path));
    this.select(next ? [next] : []);
  }

  /** Expands to and selects `path`, if it is inside the folder. */
  async revealPath(path: string): Promise<void> {
    if (!this.model) return;
    const item = await this.model.reveal(path);
    if (item && item !== this.model.root && (this.model.multiRoot || item !== this.model.defaultFolder())) this.select([item]);
  }
}

export const explorer = new Explorer();
