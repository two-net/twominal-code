// The editor area's state (SRS WB-4): a grid of editor groups, each with its
// tabs and an active editor; the active group; and every operation on them.
// Rendering is in EditorArea.tsx and EditorGroupView.tsx.

import { batch, computed, signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import type { monaco } from "../../editor-core/monaco";
import { textFiles } from "../../editor-core/textFiles";
import { BinaryFileError, type TextFile } from "../../editor-core/textFile";
import { basename, extname } from "../../base/paths";
import { stat } from "../../platform/ipc";
import {
  evenSizes,
  fromSpec,
  groupsOf,
  leaf,
  neighbour,
  remove,
  resize,
  split,
  type Branch,
  type Direction,
  type GridNode,
  type LayoutSpec,
  type Orientation,
} from "./grid";
import { settingValue } from "../config/settingValue";
import type { ItemIcon } from "../ui/FileIcon";

// ---- Inputs: what a tab shows ----

export interface TextInput {
  kind: "text";
  id: string;
  file: TextFile;
}

export interface DiffInput {
  kind: "diff";
  id: string;
  label: string;
  original: monaco.editor.ITextModel;
  modified: TextFile;
  /**
   * Shown on the right in place of `modified`'s text, read-only, such as
   * a replace preview; `modified` still names the file.
   */
  modifiedModel?: monaco.editor.ITextModel;
  /** Disposes the models that belong to this input. */
  dispose(): void;
}

export interface BinaryInput {
  kind: "binary";
  id: string;
  path: string;
}

export interface ImageInput {
  kind: "image";
  id: string;
  path: string;
}

/** An editor that is drawn by the workbench itself, such as Settings, or by an extension. */
export interface CustomInput {
  kind: "custom";
  /** One tab per id. */
  id: string;
  /** May change if it reads a signal, as may the icon. */
  readonly title: string;
  readonly icon: ItemIcon;
  /** There is one tab of it at most, in whichever group. */
  single?: boolean;
  /** The `activeEditor` context key's value, if not the id. */
  type?: string;
  /** What menus and key bindings know about it. */
  context?: Readonly<Record<string, unknown>>;
  render(): ComponentChildren;
  /** Takes the keyboard focus. Without it, its first control does. */
  focus?(): void;
  /** No tab shows it any more. */
  dispose?(): void;
  /** What a saved layout keeps, for what `registerEditorType` was given. */
  save?(): { type: string; data: unknown } | undefined;
}

export type EditorInput = TextInput | DiffInput | BinaryInput | ImageInput | CustomInput;

export function inputPath(input: EditorInput): string | undefined {
  switch (input.kind) {
    case "text":
      return input.file.path;
    case "diff":
      return input.modified.path;
    case "custom":
      return undefined;
    default:
      return input.path;
  }
}

export function inputName(input: EditorInput): string {
  switch (input.kind) {
    case "text":
      return input.file.name.value;
    case "diff":
      return input.label;
    case "custom":
      return input.title;
    default:
      return basename(input.path);
  }
}

export function inputFile(input: EditorInput): TextFile | undefined {
  return input.kind === "text" ? input.file : input.kind === "diff" ? input.modified : undefined;
}

const isSingle = (input: EditorInput) => input.kind === "custom" && !!input.single;

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".avif"]);

export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.has(extname(path).toLowerCase());
}

// ---- Groups ----

export interface EditorEntry {
  input: EditorInput;
  /** A preview tab is replaced by the next file opened as a preview. */
  preview: boolean;
  /** Cursor, scroll and folding, kept while another tab is showing. */
  viewState?: monaco.editor.ICodeEditorViewState | monaco.editor.IDiffEditorViewState | null;
  /** A selection to reveal when the editor next shows this entry. */
  pendingSelection?: monaco.IRange;
}

let nextGroupId = 1;

export class EditorGroup {
  readonly id = nextGroupId++;
  readonly editors = signal<readonly EditorEntry[]>([]);
  readonly active = signal<EditorEntry | undefined>(undefined);
  /** Most recently active first. */
  mru: EditorEntry[] = [];
  /** Keyboard focus should move here when the view can take it. */
  focusRequested = false;
  /** Only what is opened in it on purpose goes here, for a group that stands for something, such as a chat. */
  readonly locked = signal(false);
  /** Bumped when the group's view mounts or unmounts. */
  readonly viewVersion = signal(0);
  /** Set by the group's view while it is mounted. */
  view?: {
    focus(): void;
    codeEditor(): monaco.editor.ICodeEditor | undefined;
    /** All that show text: a diff has two, the original first. */
    codeEditors(): monaco.editor.ICodeEditor[];
    saveViewState(): void;
    /** Shows `input` no more, if it is a comparison that the view still has. */
    letGo(input: DiffInput): void;
    /** Applies the shown entry's `pendingSelection`, if it has one. */
    applyPendingSelection(): void;
  };

  get isEmpty(): boolean {
    return this.editors.value.length === 0;
  }

  find(id: string): EditorEntry | undefined {
    return this.editors.value.find((e) => e.input.id === id);
  }

  indexOf(entry: EditorEntry): number {
    return this.editors.value.indexOf(entry);
  }

  /** Shows `entry`, which must be in this group. */
  activate(entry: EditorEntry): void {
    if (this.active.value === entry) return;
    this.view?.saveViewState();
    this.mru = [entry, ...this.mru.filter((e) => e !== entry)];
    this.active.value = entry;
  }

  insert(entry: EditorEntry, index?: number): void {
    const list = [...this.editors.value];
    const at = index ?? (this.active.value ? this.indexOf(this.active.value) + 1 : list.length);
    list.splice(Math.max(0, Math.min(at, list.length)), 0, entry);
    this.editors.value = list;
  }

  /** Takes `entry` out of the group and activates the next one. */
  detach(entry: EditorEntry): void {
    const list = this.editors.value;
    const index = list.indexOf(entry);
    if (index < 0) return;
    this.editors.value = list.filter((e) => e !== entry);
    this.mru = this.mru.filter((e) => e !== entry);
    if (this.active.value === entry) {
      const next = settingValue<boolean>("workbench.editor.focusRecentEditorAfterClose", true)
        ? this.mru[0]
        : (this.editors.value[index] ?? this.editors.value[index - 1]);
      this.active.value = undefined;
      if (next) this.activate(next);
    }
  }

  move(entry: EditorEntry, index: number): void {
    const list = this.editors.value.filter((e) => e !== entry);
    list.splice(Math.max(0, Math.min(index, list.length)), 0, entry);
    this.editors.value = list;
  }
}

/** Takes or drops the input's hold on its text file. */
function retain(input: EditorInput): void {
  const file = inputFile(input);
  if (file) textFiles.acquire(file);
}

function releaseInput(input: EditorInput): void {
  // A diff editor has to let go of its texts before they are gone.
  if (input.kind === "diff") for (const group of editors.groups.peek()) group.view?.letGo(input);
  const file = inputFile(input);
  if (file) textFiles.release(file);
  if (input.kind === "diff") input.dispose();
  if (input.kind === "custom") input.dispose?.();
}

export interface OpenOptions {
  group?: EditorGroup;
  /** Open as a preview tab; default from `workbench.editor.enablePreview`. */
  preview?: boolean;
  /** Leave keyboard focus where it is. */
  preserveFocus?: boolean;
  selection?: monaco.IRange;
  index?: number;
  /** Only add a tab: what is shown stays, unless nothing is. */
  background?: boolean;
}

/** What `reopenClosedEditor` can bring back. */
interface ClosedEditor {
  path: string;
  groupId: number;
  index: number;
}

class Editors {
  readonly root = signal<GridNode<EditorGroup>>(leaf(new EditorGroup()));
  readonly groups = computed(() => groupsOf(this.root.value));
  readonly activeGroup = signal<EditorGroup>(this.groups.value[0]);
  readonly activeEntry = computed(() => this.activeGroup.value.active.value);
  private closed: ClosedEditor[] = [];

  /** The input every group's active tab shows, for the window title and status bar. */
  get activeInput(): EditorInput | undefined {
    return this.activeEntry.value?.input;
  }

  activeCodeEditor(): monaco.editor.ICodeEditor | undefined {
    return this.activeGroup.value.view?.codeEditor();
  }

  setActiveGroup(group: EditorGroup): void {
    if (this.activeGroup.value !== group) this.activeGroup.value = group;
  }

  /**
   * Makes `group` active and moves keyboard focus to it once it is on
   * screen. A later request for another group cancels this one.
   */
  focusGroup(group: EditorGroup): void {
    this.setActiveGroup(group);
    for (const g of this.groups.peek()) g.focusRequested = g === group;
    requestAnimationFrame(() => this.applyFocus(group));
  }

  /** Focuses `group` if that is still wanted; its view calls this as it mounts, too. */
  applyFocus(group: EditorGroup): void {
    if (!group.focusRequested || !group.view || this.activeGroup.peek() !== group) return;
    group.focusRequested = false;
    group.view.focus();
  }

  // ---- Opening ----

  /** Opens a file: text, image, or the binary placeholder. */
  async openFile(path: string, options: OpenOptions & { forceText?: boolean; allowMissing?: boolean } = {}): Promise<EditorEntry> {
    const group = options.group ?? this.groupToOpenIn((one) => !!this.findInGroup(one, path));
    const existing = this.findInGroup(group, path);
    if (existing && !options.forceText) return this.openInput(existing.input, options);
    if (isImagePath(path) && !options.forceText) {
      return this.openInput({ kind: "image", id: `image:${path}`, path }, options);
    }
    try {
      const file = await textFiles.open(path, { forceText: options.forceText, allowMissing: options.allowMissing });
      return this.openInput({ kind: "text", id: file.resource.toString(), file }, options);
    } catch (err) {
      if (err instanceof BinaryFileError) {
        return this.openInput({ kind: "binary", id: `binary:${path}`, path }, options);
      }
      throw err;
    }
  }

  /** Opens the text at any address: of a file, an untitled file, or one that an extension provides. */
  async openResource(uri: monaco.Uri, options: OpenOptions = {}): Promise<EditorEntry> {
    const file = await textFiles.openResource(uri);
    return this.openInput({ kind: "text", id: file.resource.toString(), file }, options);
  }

  /** Opens what is at an address, as a click on a link or "Go to Definition" does. */
  openPlace(uri: monaco.Uri, options: OpenOptions = {}): Promise<EditorEntry> {
    return uri.scheme === "file" ? this.openFile(uri.fsPath, options) : this.openResource(uri, options);
  }

  /** The active group, or another one if that is locked and does not have the editor already. */
  private groupToOpenIn(has: (group: EditorGroup) => boolean): EditorGroup {
    const active = this.activeGroup.value;
    if (!active.locked.peek() || has(active)) return active;
    return this.groups.peek().find((group) => !group.locked.peek()) ?? this.splitGroup(active, "right", false);
  }

  private findInGroup(group: EditorGroup, path: string): EditorEntry | undefined {
    return group.editors.value.find((e) => e.input.kind !== "diff" && inputPath(e.input) === path);
  }

  openInput(input: EditorInput, options: OpenOptions = {}): EditorEntry {
    const group = (isSingle(input) && this.groups.value.find((g) => g.find(input.id))) || (options.group ?? this.groupToOpenIn((one) => !!one.find(input.id)));
    const enablePreview = settingValue<boolean>("workbench.editor.enablePreview", true);
    const preview = (options.preview ?? true) && enablePreview;
    let entry = group.find(input.id);
    batch(() => {
      if (entry) {
        if (!preview) entry.preview = false;
        if (entry.input !== input) releaseInputIfOther(entry, input);
      } else {
        retain(input);
        entry = { input, preview };
        const previewEntry = preview ? group.editors.value.find((e) => e.preview) : undefined;
        if (previewEntry) {
          // The new preview takes the old one's place.
          const index = group.indexOf(previewEntry);
          group.detach(previewEntry);
          releaseInput(previewEntry.input);
          group.insert(entry, index);
        } else {
          group.insert(entry, options.index);
        }
      }
      if (options.background && group.active.peek()) {
        group.editors.value = [...group.editors.value];
        return;
      }
      if (options.selection) entry.pendingSelection = options.selection;
      const wasActive = group.active.peek() === entry;
      group.activate(entry);
      // Showing it already: nothing else will apply the selection.
      if (wasActive && options.selection) group.view?.applyPendingSelection();
      // A new tab, a changed preview flag: re-render the tabs.
      group.editors.value = [...group.editors.value];
      this.setActiveGroup(group);
    });
    if (!options.preserveFocus && !options.background) this.focusGroup(group);
    return entry!;
  }

  /** Turns a preview tab into a normal one. */
  pin(group: EditorGroup, entry: EditorEntry): void {
    if (!entry.preview) return;
    entry.preview = false;
    group.editors.value = [...group.editors.value];
  }

  // ---- Closing ----

  /**
   * Closes editors. Unsaved files whose last editor is closing are confirmed
   * first; returns false if the user cancelled.
   */
  async close(group: EditorGroup, entries: readonly EditorEntry[], confirm: (files: TextFile[]) => Promise<boolean>): Promise<boolean> {
    const hadFocus = group.view?.codeEditor()?.hasWidgetFocus();
    const closing = new Set(entries);
    const stillShown = new Set<TextFile>();
    for (const g of this.groups.value) {
      for (const e of g.editors.value) {
        if (g === group && closing.has(e)) continue;
        const file = inputFile(e.input);
        if (file) stillShown.add(file);
      }
    }
    const dirty = [...new Set(entries.map((e) => inputFile(e.input)).filter((f): f is TextFile => !!f && f.dirty.value && !stillShown.has(f)))];
    if (dirty.length > 0 && !(await confirm(dirty))) return false;
    batch(() => {
      for (const entry of entries) {
        if (group.indexOf(entry) < 0) continue;
        const path = inputPath(entry.input);
        if (path && entry.input.kind !== "diff") {
          this.closed.push({ path, groupId: group.id, index: group.indexOf(entry) });
          if (this.closed.length > 20) this.closed.shift();
        }
        group.detach(entry);
        releaseInput(entry.input);
      }
      if (group.isEmpty && this.groups.value.length > 1 && settingValue<boolean>("workbench.editor.closeEmptyGroups", true)) {
        this.removeGroup(group);
      } else if (hadFocus) {
        // A file that goes takes the keyboard focus with it, so the next tab has to get it.
        this.focusGroup(group);
      }
    });
    return true;
  }

  async reopenClosed(): Promise<void> {
    const last = this.closed.pop();
    if (!last) return;
    const group = this.groups.value.find((g) => g.id === last.groupId);
    await this.openFile(last.path, { group, preview: false, index: last.index });
  }

  // ---- Groups ----

  /** Adds a group next to `reference`, optionally showing a copy of its active editor. */
  splitGroup(reference: EditorGroup, direction: Direction, copyActive = true): EditorGroup {
    const group = new EditorGroup();
    this.root.value = split(this.root.value, reference, group, direction);
    const active = reference.active.value;
    if (copyActive && active && active.input.kind !== "diff" && !isSingle(active.input)) {
      reference.view?.saveViewState();
      const copy = this.openInput(active.input, { group, preview: false, preserveFocus: true });
      copy.viewState = active.viewState;
    }
    this.focusGroup(group);
    return group;
  }

  removeGroup(group: EditorGroup): void {
    if (this.groups.value.length <= 1) return;
    const neighbourGroup =
      neighbour(this.root.value, group, "left") ??
      neighbour(this.root.value, group, "up") ??
      neighbour(this.root.value, group, "right") ??
      neighbour(this.root.value, group, "down");
    // Editors still in the group move to its neighbour.
    for (const entry of [...group.editors.value]) {
      group.detach(entry);
      const target = neighbourGroup ?? this.groups.value.find((g) => g !== group)!;
      if (target.find(entry.input.id)) releaseInput(entry.input);
      else target.insert(entry);
    }
    this.root.value = remove(this.root.value, group);
    if (this.activeGroup.value === group) {
      this.focusGroup(neighbourGroup ?? this.groups.value[0]);
    }
  }

  /** Moves (or copies) an editor to another group. */
  moveEditor(from: EditorGroup, entry: EditorEntry, to: EditorGroup, options: { copy?: boolean; index?: number; preserveFocus?: boolean } = {}): void {
    if (from === to) {
      if (options.index !== undefined) from.move(entry, options.index);
      return;
    }
    from.view?.saveViewState();
    const existing = to.find(entry.input.id);
    const copy = options.copy && !isSingle(entry.input);
    batch(() => {
      if (!copy) {
        from.detach(entry);
        if (existing) releaseInput(entry.input);
      } else if (!existing) {
        retain(entry.input);
      }
      const moved = existing ?? { ...entry, preview: false };
      if (!existing) to.insert(moved, options.index);
      to.activate(moved);
      to.editors.value = [...to.editors.value];
      if (!copy && from.isEmpty && this.groups.value.length > 1 && settingValue<boolean>("workbench.editor.closeEmptyGroups", true)) {
        this.removeGroup(from);
      }
    });
    if (options.preserveFocus) this.setActiveGroup(to);
    else this.focusGroup(to);
  }

  resizeBranch(branch: Branch<EditorGroup>, sizes: number[]): void {
    this.root.value = resize(this.root.value, branch, sizes);
  }

  evenGroupSizes(): void {
    this.root.value = evenSizes(this.root.value);
  }

  /** Replaces the layout, reusing groups in order; editors of dropped groups move to the last one kept. */
  setLayout(spec: LayoutSpec): void {
    const existing = this.groups.value;
    let taken = 0;
    const root = fromSpec(spec, () => existing[taken++] ?? new EditorGroup());
    const kept = groupsOf(root);
    const last = kept[kept.length - 1];
    for (const group of existing.slice(taken)) {
      for (const entry of [...group.editors.value]) {
        group.detach(entry);
        if (last.find(entry.input.id)) releaseInput(entry.input);
        else last.insert(entry);
      }
    }
    this.root.value = root;
    if (!kept.includes(this.activeGroup.value)) this.focusGroup(kept[0]);
  }

  neighbourOf(group: EditorGroup, direction: Direction): EditorGroup | undefined {
    return neighbour(this.root.value, group, direction);
  }

  /** Replaces one file's editors with another's, after a rename or Save As. */
  replaceFile(from: TextFile, to: TextFile): void {
    batch(() => {
      for (const group of this.groups.value) {
        for (const entry of group.editors.value) {
          if (entry.input.kind !== "text" || entry.input.file !== from) continue;
          const existing = group.find(to.resource.toString());
          if (existing) {
            if (group.active.value === entry) group.activate(existing);
            group.detach(entry);
          } else {
            textFiles.acquire(to);
            replaceEntry(group, entry, { ...entry, input: { kind: "text", id: to.resource.toString(), file: to } });
          }
          textFiles.release(from);
        }
      }
    });
  }

  /** The layout and its editors, for the workspace's saved state. */
  serialize(): SerializedEditors {
    for (const group of this.groups.peek()) group.view?.saveViewState();
    const toEditor = (entry: EditorEntry): SerializedEditor | undefined => {
      const input = entry.input;
      const preview = entry.preview || undefined;
      switch (input.kind) {
        case "text":
          return { kind: "text", resource: input.id, path: input.file.path, preview, viewState: entry.viewState ?? undefined };
        case "image":
        case "binary":
          return { kind: input.kind, path: input.path, preview };
        case "custom": {
          const saved = input.save?.();
          if (saved) return { kind: "typed", ...saved, preview };
          return customEditors.has(input.id) ? { kind: "custom", id: input.id, preview } : undefined;
        }
        default:
          // A diff belongs to the view that opened it.
          return undefined;
      }
    };
    const toGroup = (group: EditorGroup): SerializedGroup => {
      const kept = group.editors.peek().flatMap((entry) => {
        const editor = toEditor(entry);
        return editor ? [{ entry, editor }] : [];
      });
      const entries = kept.map((k) => k.entry);
      const active = entries.indexOf(group.active.peek()!);
      return {
        editors: kept.map((k) => k.editor),
        active: active >= 0 ? active : undefined,
        mru: group.mru.map((e) => entries.indexOf(e)).filter((i) => i >= 0),
      };
    };
    const toNode = (node: GridNode<EditorGroup>): SerializedNode =>
      node.type === "leaf"
        ? { type: "leaf", group: toGroup(node.group) }
        : { type: "branch", orientation: node.orientation, children: node.children.map((c) => ({ size: c.size, node: toNode(c.node) })) };
    return { root: toNode(this.root.peek()), activeGroup: Math.max(0, this.groups.peek().indexOf(this.activeGroup.peek())) };
  }

  /**
   * Puts back a saved layout. Files gone since are left out; `unsaved`
   * (restored backups, by resource) supplies untitled files, and any of them
   * the layout does not show opens in the active group.
   */
  async restore(state: SerializedEditors | undefined, unsaved: ReadonlyMap<string, TextFile>): Promise<void> {
    const shown = new Set<string>();
    const resolve = async (editor: SerializedEditor): Promise<EditorEntry | undefined> => {
      let input: EditorInput;
      try {
        if (editor.kind === "text") {
          const file = unsaved.get(editor.resource) ?? (editor.path ? await textFiles.open(editor.path) : undefined);
          // An untitled file with no backup was empty.
          if (!file) return undefined;
          input = { kind: "text", id: file.resource.toString(), file };
        } else if (editor.kind === "image" || editor.kind === "binary") {
          await stat(editor.path);
          input = { kind: editor.kind, id: `${editor.kind}:${editor.path}`, path: editor.path } as EditorInput;
        } else if (editor.kind === "custom") {
          const create = customEditors.get(editor.id);
          if (!create) return undefined;
          input = create();
        } else if (editor.kind === "typed") {
          const restored = await editorTypes.get(editor.type)?.(editor.data);
          if (!restored) return undefined;
          input = restored;
        } else return undefined;
      } catch {
        // Deleted or unreadable since.
        return undefined;
      }
      shown.add(input.id);
      retain(input);
      const viewState = editor.kind === "text" ? (editor.viewState as EditorEntry["viewState"]) : undefined;
      return { input, preview: !!editor.preview, viewState };
    };
    const toGroup = async (saved: SerializedGroup): Promise<EditorGroup> => {
      const group = new EditorGroup();
      const resolved = await Promise.all(saved.editors.map(resolve));
      const entries: EditorEntry[] = [];
      const byIndex = new Map<number, EditorEntry>();
      resolved.forEach((entry, i) => {
        if (!entry) return;
        if (entries.some((e) => e.input.id === entry.input.id)) {
          releaseInput(entry.input);
          return;
        }
        entries.push(entry);
        byIndex.set(i, entry);
      });
      group.editors.value = entries;
      const mru = (saved.mru ?? []).map((i) => byIndex.get(i)).filter((e): e is EditorEntry => !!e);
      group.mru = [...mru, ...entries.filter((e) => !mru.includes(e))];
      group.active.value = (saved.active !== undefined ? byIndex.get(saved.active) : undefined) ?? group.mru[0];
      return group;
    };
    const toNode = async (node: SerializedNode): Promise<GridNode<EditorGroup>> => {
      if (node.type === "leaf") return leaf(await toGroup(node.group));
      const children = await Promise.all(node.children.map(async (c) => ({ size: c.size, node: await toNode(c.node) })));
      return children.length === 1 ? children[0].node : { type: "branch", orientation: node.orientation, children };
    };
    let root: GridNode<EditorGroup> | undefined;
    try {
      root = state?.root ? await toNode(state.root) : undefined;
    } catch (err) {
      console.error("Cannot restore the editor layout", err);
    }
    batch(() => {
      if (root) {
        // The start-up group is empty and has no view yet.
        this.root.value = root;
        const groups = groupsOf(root);
        this.activeGroup.value = groups[state?.activeGroup ?? 0] ?? groups[0];
      }
      const group = this.activeGroup.value;
      for (const [id, file] of unsaved) {
        if (shown.has(id)) continue;
        const input: EditorInput = { kind: "text", id, file };
        retain(input);
        const entry: EditorEntry = { input, preview: false };
        group.insert(entry);
        group.activate(entry);
      }
    });
    if (root || unsaved.size > 0) this.focusGroup(this.activeGroup.peek());
  }

  /** Every entry for a path, in every group. */
  entriesFor(path: string): { group: EditorGroup; entry: EditorEntry }[] {
    const result: { group: EditorGroup; entry: EditorEntry }[] = [];
    for (const group of this.groups.value) {
      for (const entry of group.editors.value) {
        if (inputPath(entry.input) === path) result.push({ group, entry });
      }
    }
    return result;
  }
}

function releaseInputIfOther(entry: EditorEntry, input: EditorInput): void {
  // The same editor opened again with a new input object (a diff, say): the
  // open one stays, and the new one never took a hold on its file.
  if (entry.input !== input && input.kind === "diff") input.dispose();
}

/** Swaps an entry for a new object, so views showing it update. */
function replaceEntry(group: EditorGroup, old: EditorEntry, entry: EditorEntry): void {
  group.editors.value = group.editors.value.map((e) => (e === old ? entry : e));
  group.mru = group.mru.map((e) => (e === old ? entry : e));
  if (group.active.value === old) group.active.value = entry;
}

export const editors = new Editors();

// ---- Saved layouts (SRS WB-16) ----

export type SerializedEditor =
  | { kind: "text"; resource: string; path?: string; preview?: boolean; viewState?: unknown }
  | { kind: "image" | "binary"; path: string; preview?: boolean }
  | { kind: "custom"; id: string; preview?: boolean }
  | { kind: "typed"; type: string; data: unknown; preview?: boolean };

export interface SerializedGroup {
  editors: SerializedEditor[];
  active?: number;
  /** Indexes into `editors`, most recently active first. */
  mru?: number[];
}

export type SerializedNode =
  | { type: "leaf"; group: SerializedGroup }
  | { type: "branch"; orientation: Orientation; children: { size: number; node: SerializedNode }[] };

export interface SerializedEditors {
  root: SerializedNode;
  activeGroup: number;
}

const customEditors = new Map<string, () => CustomInput>();

/** A custom editor (Settings, say) that a saved layout can bring back. */
export function registerCustomEditor(id: string, create: () => CustomInput): void {
  customEditors.set(id, create);
}

const editorTypes = new Map<string, (data: unknown) => CustomInput | undefined | Promise<CustomInput | undefined>>();

/** Editors of which there are many, and that a saved layout can bring back from what `save` gave. */
export function registerEditorType(type: string, restore: (data: unknown) => CustomInput | undefined | Promise<CustomInput | undefined>): void {
  editorTypes.set(type, restore);
}
