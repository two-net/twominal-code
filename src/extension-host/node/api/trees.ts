// Tree views (SRS EXT-6). An extension's provider says what is in the tree,
// item by item, when the window needs it. Its objects stay here; each has a
// handle that the window knows it by.

import type * as vscode from "vscode";
import { basename } from "../../../base/paths";
import { isCancelled } from "../../protocol/rpc";
import type { HostTrees, TreeItemData, ViewState } from "../../protocol/views";
import { fromIcon, fromMarkdown, tokenFor } from "../convert";
import type { Extension } from "../extension";
import type { Host } from "../host";
import { registerReference } from "../references";
import { toTransfer } from "../transfers";
import { isUri, type Uri } from "./basics";
import type { Commands } from "./commands";
import { TreeItemCheckboxState } from "./enums";
import { Disposable, EventEmitter } from "./events";
import { DataTransfer } from "./objects";
import { extend, observed, soon } from "./observed";

/** Providers often say several times in a row that something has changed. */
const REFRESH_DELAY = 30;

interface Node<T> {
  handle: string;
  element: T;
  item: vscode.TreeItem;
  parent: Node<T> | undefined;
  children?: Node<T>[];
}

const labelOf = ({ label, resourceUri }: vscode.TreeItem): string => (typeof label === "object" && label !== null ? String(label.label) : label !== undefined && label !== null ? String(label) : resourceUri ? basename(resourceUri.path) : "");

class Tree<T> {
  private readonly nodes = new Map<string, Node<T>>();
  private readonly byElement = new Map<T, Node<T>>();
  private top: Node<T>[] = [];
  /** What is being read, by the item that it is in. */
  private readonly reading = new Map<string | undefined, Promise<Node<T>[]>>();
  private changed: Set<T> | "all" | undefined;
  private visible = false;
  private selection: readonly T[] = [];
  private readonly provider: vscode.TreeDataProvider<T>;
  readonly expandedEvent = new EventEmitter<vscode.TreeViewExpansionEvent<T>>();
  readonly collapsedEvent = new EventEmitter<vscode.TreeViewExpansionEvent<T>>();
  readonly selectionEvent = new EventEmitter<vscode.TreeViewSelectionChangeEvent<T>>();
  readonly visibleEvent = new EventEmitter<vscode.TreeViewVisibilityChangeEvent>();
  readonly checkedEvent = new EventEmitter<vscode.TreeCheckboxChangeEvent<T>>();
  readonly subscription: vscode.Disposable | undefined;

  constructor(
    readonly view: string,
    readonly extension: Extension,
    readonly options: vscode.TreeViewOptions<T>,
    private readonly host: Host,
  ) {
    this.provider = options.treeDataProvider;
    const { onDidChangeTreeData } = this.provider;
    this.subscription = onDidChangeTreeData && extension.run(() => onDidChangeTreeData.call(this.provider, (what) => this.onChanged(what as T | T[] | null | undefined)));
  }

  element(handle: string): T | undefined {
    return this.nodes.get(handle)?.element;
  }
  elements(handles: readonly string[]): T[] {
    return handles.flatMap((handle) => {
      const node = this.nodes.get(handle);
      return node ? [node.element] : [];
    });
  }

  private warn(text: string, error: unknown): void {
    if (!isCancelled(error)) this.host.log("error", `${text} of the view ${this.view}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`, this.extension.id);
  }

  // ---- Reading ----

  async children(handle: string | undefined): Promise<TreeItemData[]> {
    return (await this.read(handle)).map((node) => this.data(node));
  }

  private async read(parent: string | undefined): Promise<Node<T>[]> {
    const own: Promise<Node<T>[]> = this.ask(parent).then((items) => {
      // The last one to start counts, and those before it give the same.
      const last = this.reading.get(parent);
      return last && last !== own ? last : this.put(parent, items);
    });
    this.reading.set(parent, own);
    try {
      return await own;
    } finally {
      if (this.reading.get(parent) === own) this.reading.delete(parent);
    }
  }

  private async ask(parent: string | undefined): Promise<{ element: T; item: vscode.TreeItem }[]> {
    const node = parent === undefined ? undefined : this.nodes.get(parent);
    // It went while the window asked.
    if (parent !== undefined && !node) return [];
    const found = await this.extension.run(() => this.provider.getChildren(node?.element));
    const elements = (Array.isArray(found) ? found : []).filter((element) => element !== undefined && element !== null);
    const items = await Promise.all(
      elements.map(async (element) => {
        try {
          return { element, item: (await this.extension.run(() => this.provider.getTreeItem(element))) as vscode.TreeItem };
        } catch (error) {
          this.warn("Cannot read an item", error);
          return undefined;
        }
      }),
    );
    return items.filter((one) => one !== undefined && typeof one.item === "object" && one.item !== null) as { element: T; item: vscode.TreeItem }[];
  }

  private put(above: string | undefined, items: readonly { element: T; item: vscode.TreeItem }[]): Node<T>[] {
    const parent = above === undefined ? undefined : this.nodes.get(above);
    if (above !== undefined && !parent) return [];
    const before = (parent ? parent.children : this.top) ?? [];
    const taken = new Set<string>();
    const nameOf = ({ element, item }: { element: T; item: vscode.TreeItem }) => {
      if (item.id !== undefined && item.id !== null) return `#${item.id}`;
      const known = this.byElement.get(element);
      return known && known.parent === parent && known.item.id === undefined ? known.handle : undefined;
    };
    const names = items.map(nameOf);
    for (const [i, name] of names.entries()) {
      if (name === undefined) continue;
      if (taken.has(name)) names[i] = undefined;
      else taken.add(name);
    }
    const nodes = items.map(({ element, item }, i): Node<T> => {
      let handle = names[i];
      if (handle === undefined) {
        // The same label means the same item, when the extension makes new objects each time.
        const name = `${parent?.handle ?? ""}/${labelOf(item)}`;
        handle = name;
        for (let n = 1; taken.has(handle); n++) handle = `${name}:${n}`;
        taken.add(handle);
      }
      const known = this.nodes.get(handle);
      return { handle, element, item, parent, children: known?.children };
    });
    for (const node of before) if (!taken.has(node.handle)) this.forget(node);
    for (const node of nodes) {
      const known = this.nodes.get(node.handle);
      if (known && this.byElement.get(known.element) === known) this.byElement.delete(known.element);
      for (const child of node.children ?? []) child.parent = node;
      this.nodes.set(node.handle, node);
      this.byElement.set(node.element, node);
    }
    if (parent) parent.children = nodes;
    else this.top = nodes;
    return nodes;
  }

  private forget(node: Node<T>): void {
    for (const child of node.children ?? []) this.forget(child);
    if (this.nodes.get(node.handle) === node) this.nodes.delete(node.handle);
    if (this.byElement.get(node.element) === node) this.byElement.delete(node.element);
  }

  private data({ handle, item }: Node<T>): TreeItemData {
    const { label, description, resourceUri, iconPath, tooltip, command, collapsibleState, contextValue, accessibilityInformation, checkboxState } = item;
    const check = typeof checkboxState === "object" && checkboxState !== null ? checkboxState : checkboxState === undefined ? undefined : { state: checkboxState };
    const named = typeof label === "object" && label !== null ? label : undefined;
    const more = !!this.provider.resolveTreeItem;
    return {
      handle,
      label: label === undefined || label === null ? undefined : labelOf(item),
      highlights: named?.highlights,
      description: description === true ? true : description ? String(description) : undefined,
      resource: isUri(resourceUri) ? (resourceUri as Uri) : undefined,
      icon: fromIcon(this.extension, iconPath),
      tooltip: tooltip === undefined || tooltip === null ? undefined : typeof tooltip === "string" ? tooltip : fromMarkdown(tooltip),
      command: !!command,
      more: more && (tooltip === undefined || tooltip === null),
      state: collapsibleState ?? 0,
      context: contextValue,
      accessibility: accessibilityInformation && { label: accessibilityInformation.label, role: accessibilityInformation.role },
      checkbox: check && { checked: check.state === TreeItemCheckboxState.Checked, tooltip: check.tooltip, label: check.accessibilityInformation?.label },
    };
  }

  // ---- Changes ----

  private onChanged(what: T | T[] | null | undefined): void {
    if (this.changed === undefined) setTimeout(() => void this.flush(), REFRESH_DELAY);
    if (what === undefined || what === null) this.changed = "all";
    else if (this.changed !== "all") {
      this.changed ??= new Set();
      // A tree whose own elements are lists says it with one of those.
      for (const element of Array.isArray(what) && !this.byElement.has(what as T) ? (what as T[]) : [what as T]) this.changed.add(element);
    }
  }

  private async flush(): Promise<void> {
    const { changed } = this;
    this.changed = undefined;
    const { trees } = this.host.window;
    if (changed === undefined) return;
    if (changed === "all") return trees.onRefresh(this.view, undefined);
    const nodes = [...changed].map((element) => this.byElement.get(element)).filter((node) => node !== undefined);
    const items = await Promise.all(
      nodes.map(async (node) => {
        try {
          node.item = await this.extension.run(() => this.provider.getTreeItem(node.element));
          return this.nodes.get(node.handle) === node ? this.data(node) : undefined;
        } catch (error) {
          this.warn("Cannot read an item", error);
          return undefined;
        }
      }),
    );
    const known = items.filter((item) => item !== undefined);
    if (known.length) trees.onRefresh(this.view, known);
  }

  // ---- What the window asks and tells ----

  private async resolveItem(node: Node<T>, token?: vscode.CancellationToken): Promise<vscode.TreeItem> {
    const { resolveTreeItem } = this.provider;
    if (!resolveTreeItem) return node.item;
    const found = await this.extension.run(() => resolveTreeItem.call(this.provider, node.item, node.element, tokenFor(token as never)));
    return found ? (node.item = found) : node.item;
  }

  async resolve(handle: string, token?: vscode.CancellationToken): Promise<TreeItemData | undefined> {
    const node = this.nodes.get(handle);
    if (!node) return undefined;
    await this.resolveItem(node, token);
    return { ...this.data(node), more: false };
  }

  async run(handle: string, commands: Commands): Promise<void> {
    const node = this.nodes.get(handle);
    if (!node) return;
    const command = node.item.command ?? (await this.resolveItem(node)).command;
    if (command) await commands.execute(this.extension, command.command, command.arguments ?? []);
  }

  onExpanded(handle: string, expanded: boolean): void {
    const node = this.nodes.get(handle);
    if (node) (expanded ? this.expandedEvent : this.collapsedEvent).fire({ element: node.element });
  }
  onSelection(handles: readonly string[]): void {
    this.selection = Object.freeze(this.elements(handles));
    this.selectionEvent.fire({ selection: this.selection });
  }
  onVisible(visible: boolean): void {
    if (visible === this.visible) return;
    this.visible = visible;
    this.visibleEvent.fire({ visible });
  }
  onChecked(changes: readonly [string, boolean][]): void {
    const items = changes.flatMap(([handle, checked]): [T, TreeItemCheckboxState][] => this.elements([handle]).map((element) => [element, checked ? TreeItemCheckboxState.Checked : TreeItemCheckboxState.Unchecked]));
    if (items.length) this.checkedEvent.fire({ items });
  }

  /** The items on the way to one, from the top. */
  private async pathTo(element: T): Promise<Node<T>[]> {
    const known = this.byElement.get(element);
    if (known) {
      const path = [known];
      while (path[0]!.parent) path.unshift(path[0]!.parent);
      return path;
    }
    const { getParent } = this.provider;
    if (!getParent) throw new Error("Required registered TreeDataProvider to implement 'getParent' method to access 'reveal' method");
    const parent = await this.extension.run(() => getParent.call(this.provider, element));
    const above = parent === undefined || parent === null ? [] : await this.pathTo(parent);
    const nodes = await this.read(above.at(-1)?.handle);
    let node = nodes.find((one) => one.element === element);
    if (!node) {
      // Another object may stand for the same.
      const item = await this.extension.run(() => this.provider.getTreeItem(element));
      node = nodes.find((one) => (item.id === undefined ? one.item.id === undefined && labelOf(one.item) === labelOf(item) : one.item.id === item.id));
    }
    if (!node) throw new Error(`Cannot resolve tree item for element in the view ${this.view}`);
    return [...above, node];
  }

  async reveal(element: T, { select = true, focus = false, expand = false }: NonNullable<Parameters<vscode.TreeView<T>["reveal"]>[1]> = {}): Promise<void> {
    const path = element === undefined || element === null ? [] : await this.pathTo(element);
    await this.host.window.trees.reveal(
      this.view,
      path.map(({ handle }) => handle),
      { select, focus, expand: typeof expand === "number" ? expand : expand ? 1 : 0 },
    );
  }

  /** What the extension reads of its view. */
  facts() {
    const tree = this;
    return {
      get selection() {
        return tree.selection;
      },
      get visible() {
        return tree.visible;
      },
    };
  }
}

export class Trees {
  private readonly trees = new Map<string, Tree<unknown>>();
  private readonly drags = new Map<number, { transfer: DataTransfer }>();

  constructor(
    private readonly host: Host,
    private readonly commands: Commands,
  ) {
    registerReference("treeItem", (data) => {
      const [view, handle] = data as [string, string];
      return this.trees.get(view)?.element(handle);
    });
  }

  readonly service: HostTrees = {
    children: async (view, parent) => this.trees.get(view)?.children(parent),
    resolve: async (view, handle, token) => this.trees.get(view)?.resolve(handle, token as vscode.CancellationToken | undefined),
    run: async (view, handle) => this.trees.get(view)?.run(handle, this.commands),
    onExpanded: (view, handle, expanded) => this.trees.get(view)?.onExpanded(handle, expanded),
    onSelection: (view, handles) => this.trees.get(view)?.onSelection(handles),
    onVisible: (view, visible) => this.trees.get(view)?.onVisible(visible),
    onChecked: (view, changes) => this.trees.get(view)?.onChecked(changes),
    drag: async (view, handles, drag, token) => {
      const tree = this.trees.get(view);
      const controller = tree?.options.dragAndDropController;
      if (!tree || !controller?.handleDrag) return [];
      const transfer = new DataTransfer();
      this.drags.set(drag, { transfer });
      await tree.extension.run(() => controller.handleDrag!(tree.elements(handles), transfer, tokenFor(token)));
      return [...new Set([...transfer].map(([type]) => type))];
    },
    onDragEnd: (drag) => void this.drags.delete(drag),
    drop: async (view, target, data, drag, token) => {
      const tree = this.trees.get(view);
      const controller = tree?.options.dragAndDropController;
      if (!tree || !controller?.handleDrop) return;
      const transfer = toTransfer(this.host, data);
      // From a tree: the very objects that its extension put in.
      for (const [type, item] of (drag === undefined ? undefined : this.drags.get(drag)?.transfer) ?? []) transfer.set(type, item);
      await tree.extension.run(() => controller.handleDrop!(target === undefined ? undefined : tree.element(target), transfer, tokenFor(token)));
    },
  };

  create<T>(extension: Extension, view: string, options: vscode.TreeViewOptions<T>): vscode.TreeView<T> {
    if (typeof options?.treeDataProvider?.getChildren !== "function") throw new Error("Options with treeDataProvider is mandatory");
    const { trees } = this.host.window;
    const tree = new Tree<T>(view, extension, options, this.host);
    this.trees.get(view)?.subscription?.dispose();
    this.trees.set(view, tree as unknown as Tree<unknown>);
    const { dragAndDropController: controller } = options;
    trees.onTree(view, { collapseAll: !!options.showCollapseAll, many: !!options.canSelectMany, checksByHand: !!options.manageCheckboxStateManually, drag: !!controller?.handleDrag, drop: controller?.handleDrop ? [...(controller.dropMimeTypes ?? [])].map((type) => type.toLowerCase()) : [] });

    const fields = { title: undefined as string | undefined, description: undefined as string | undefined, message: undefined as string | undefined, badge: undefined as vscode.ViewBadge | undefined };
    let disposed = false;
    const update = soon(() => !disposed && trees.onState(view, viewState(fields)));
    const usable = <A extends unknown[], R>(what: (...args: A) => R) => (...args: A): R => {
      if (disposed) throw new Error("TreeView is disposed");
      return what(...args);
    };
    return extend(extend(observed(fields, update), tree.facts()), {
      onDidExpandElement: extension.event(tree.expandedEvent.event),
      onDidCollapseElement: extension.event(tree.collapsedEvent.event),
      onDidChangeSelection: extension.event(tree.selectionEvent.event),
      onDidChangeVisibility: extension.event(tree.visibleEvent.event),
      onDidChangeCheckboxState: extension.event(tree.checkedEvent.event),
      reveal: usable(async (element: T, options?: Parameters<vscode.TreeView<T>["reveal"]>[1]) => tree.reveal(element, options)),
      dispose: () => {
        if (disposed) return;
        disposed = true;
        tree.subscription?.dispose();
        if (this.trees.get(view) !== (tree as unknown)) return;
        this.trees.delete(view);
        trees.onTreeGone(view);
      },
    }) as vscode.TreeView<T>;
  }

  register<T>(extension: Extension, view: string, provider: vscode.TreeDataProvider<T>): Disposable {
    const tree = this.create(extension, view, { treeDataProvider: provider });
    return new Disposable(() => tree.dispose());
  }
}

/** What a view says above its content. */
export function viewState({ title, description, message, badge }: { title?: string; description?: string; message?: string; badge?: vscode.ViewBadge }): ViewState {
  return { title, description, message: message || undefined, badge: badge && typeof badge.value === "number" ? { value: badge.value, tooltip: badge.tooltip ?? "" } : undefined };
}
