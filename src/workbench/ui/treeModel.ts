// What is in a tree that is read as it is opened: which of its items are
// there, open and selected. `Tree.tsx` draws it. The trees of extensions and
// the call hierarchy use it.

import { batch, signal } from "@preact/signals";

/** Whether something is in an item, and whether it starts open. */
export type TreeState = "leaf" | "folded" | "open";

export interface TreeSource<T> {
  /** What is in an item, or at the top. */
  children(parent: T | undefined): Promise<readonly T[]>;
  /** Names an item, in the whole tree. */
  idOf(item: T): string;
  stateOf(item: T): TreeState;
}

export interface TreeNode<T> {
  readonly id: string;
  readonly parent: TreeNode<T> | undefined;
  /** 0 at the top. */
  readonly depth: number;
  value: T;
  /** As the source last said. */
  state: TreeState;
  expanded: boolean;
  /** Undefined until they are read. */
  children: readonly TreeNode<T>[] | undefined;
}

export interface TreeEvents<T> {
  /** The user, or the source's owner, opened or folded an item. */
  onExpanded?(node: TreeNode<T>, expanded: boolean): void;
  onSelection?(nodes: readonly TreeNode<T>[]): void;
  onError?(error: unknown): void;
}

export interface TreeViewport<T> {
  focus(): void;
  show(node: TreeNode<T>): void;
}

export class TreeModel<T> {
  /** Grows with every change of the items. */
  readonly version = signal(0);
  readonly selection = signal<readonly TreeNode<T>[]>([]);
  readonly focused = signal<TreeNode<T> | undefined>(undefined);
  /** How many items are being read. */
  readonly reading = signal(0);
  /** The top was read once. */
  readonly loaded = signal(false);
  /** Set while the tree is drawn. */
  viewport: TreeViewport<T> | undefined;
  private top: readonly TreeNode<T>[] = [];
  private readonly nodes = new Map<string, TreeNode<T>>();
  /** Where a range of selected items starts. */
  private anchor: TreeNode<T> | undefined;
  /** The last reading of each item: only its answer is used. */
  private readonly readings = new Map<string, Promise<void>>();

  constructor(
    private readonly source: TreeSource<T>,
    private readonly events: TreeEvents<T> = {},
  ) {}

  /** Those on the screen, from top to bottom. */
  rows(): TreeNode<T>[] {
    void this.version.value;
    const rows: TreeNode<T>[] = [];
    const add = (nodes: readonly TreeNode<T>[]) => {
      for (const node of nodes) {
        rows.push(node);
        if (node.expanded && node.children) add(node.children);
      }
    };
    add(this.top);
    return rows;
  }
  /** Those in the same item, with it. */
  siblings(node: TreeNode<T>): readonly TreeNode<T>[] {
    return (node.parent ? node.parent.children : this.top) ?? [];
  }
  node(id: string): TreeNode<T> | undefined {
    return this.nodes.get(id);
  }
  get isEmpty(): boolean {
    void this.version.value;
    return this.top.length === 0;
  }

  private isThere(node: TreeNode<T>): boolean {
    return this.nodes.get(node.id) === node;
  }

  // ---- Reading ----

  /** Reads what is in an item, or at the top, with all that is open in it. Done when it is there. */
  load(parent?: TreeNode<T>): Promise<void> {
    const key = parent ? `/${parent.id}` : "";
    const own: Promise<void> = this.read(parent, () => {
      const last = this.readings.get(key);
      return last === own ? undefined : last;
    });
    this.readings.set(key, own);
    return own;
  }

  /** `newer`: the reading that came after this one, if there is one. */
  private async read(parent: TreeNode<T> | undefined, newer: () => Promise<void> | undefined): Promise<void> {
    this.reading.value++;
    let values: readonly T[];
    try {
      values = await this.source.children(parent?.value);
    } catch (error) {
      this.events.onError?.(error);
      values = [];
    } finally {
      this.reading.value--;
    }
    // Who waits for this one wants the items, which the newer one brings.
    const last = newer();
    if (last) return last;
    if (parent && !this.isThere(parent)) return;
    const children = this.put(parent, values);
    batch(() => {
      if (!parent) this.loaded.value = true;
      this.version.value++;
      this.clean();
    });
    await Promise.all(children.filter((node) => node.expanded).map((node) => this.load(node)));
  }

  private put(parent: TreeNode<T> | undefined, values: readonly T[]): readonly TreeNode<T>[] {
    const before = (parent ? parent.children : this.top) ?? [];
    const seen = new Set<string>();
    const nodes: TreeNode<T>[] = [];
    for (const value of values) {
      const id = this.source.idOf(value);
      if (seen.has(id)) continue;
      seen.add(id);
      const known = this.nodes.get(id);
      const state = this.source.stateOf(value);
      if (known && known.parent === parent) {
        this.update(known, value);
        nodes.push(known);
        continue;
      }
      // One that moved stays as open as it was.
      const node: TreeNode<T> = { id, parent, depth: parent ? parent.depth + 1 : 0, value, state, expanded: known && known.state === state ? known.expanded : state === "open", children: undefined };
      this.nodes.set(id, node);
      nodes.push(node);
    }
    for (const node of before) if (!seen.has(node.id)) this.forget(node);
    if (parent) parent.children = nodes;
    else this.top = nodes;
    return nodes;
  }

  private update(node: TreeNode<T>, value: T): void {
    const state = this.source.stateOf(value);
    // What the user did counts until the source says something else.
    if (state !== node.state) node.expanded = state === "open";
    node.state = state;
    node.value = value;
    if (state === "leaf") this.drop(node);
  }

  private drop(node: TreeNode<T>): void {
    for (const child of node.children ?? []) this.forget(child);
    node.children = undefined;
  }
  private forget(node: TreeNode<T>): void {
    this.drop(node);
    if (this.isThere(node)) this.nodes.delete(node.id);
  }

  /** Takes what is gone out of the selection. */
  private clean(): void {
    const selected = this.selection.peek();
    const left = selected.filter((node) => this.isThere(node));
    if (this.anchor && !this.isThere(this.anchor)) this.anchor = undefined;
    const focused = this.focused.peek();
    if (focused && !this.isThere(focused)) this.focused.value = left[0];
    if (left.length !== selected.length) this.setSelection(left);
  }

  /** Reads these again, if they are there, with what is in them; without any, all of it. */
  async refresh(values?: readonly T[]): Promise<void> {
    if (!values) return this.load();
    const loads: Promise<void>[] = [];
    for (const value of values) {
      const node = this.nodes.get(this.source.idOf(value));
      if (!node) continue;
      this.update(node, value);
      if (node.expanded) loads.push(this.load(node));
      // It is read when somebody opens it.
      else this.drop(node);
    }
    this.version.value++;
    this.clean();
    await Promise.all(loads);
  }

  /** An item is drawn another way, with the same in it. */
  redraw(node: TreeNode<T>, value: T): void {
    if (!this.isThere(node)) return;
    node.value = value;
    this.version.value++;
  }

  // ---- Opening ----

  async expand(node: TreeNode<T>, levels = 1): Promise<void> {
    if (node.state === "leaf" || levels <= 0) return;
    if (!node.expanded) {
      node.expanded = true;
      this.version.value++;
      this.events.onExpanded?.(node, true);
    }
    if (!node.children) await this.load(node);
    if (levels > 1) await Promise.all((node.children ?? []).map((child) => this.expand(child, levels - 1)));
  }

  collapse(node: TreeNode<T>): void {
    if (!node.expanded) return;
    node.expanded = false;
    const within = (one: TreeNode<T> | undefined): boolean => !!one && (one === node || within(one.parent));
    // What was selected in it cannot be seen any more.
    const focused = this.focused.peek();
    if (focused !== node && within(focused)) this.focus(node);
    this.version.value++;
    this.events.onExpanded?.(node, false);
  }
  collapseAll(): void {
    // From the inside out, so that the outer ones are folded last.
    for (const node of [...this.nodes.values()].sort((a, b) => b.depth - a.depth)) this.collapse(node);
  }
  toggle(node: TreeNode<T>): Promise<void> {
    if (!node.expanded) return this.expand(node);
    this.collapse(node);
    return Promise.resolve();
  }

  /** Opens all on the way to an item, given by their ids from the top. */
  async find(path: readonly string[]): Promise<TreeNode<T> | undefined> {
    let node: TreeNode<T> | undefined;
    for (const [i, id] of path.entries()) {
      const inside = () => (node ? node.children : this.top)?.find((one) => one.id === id);
      if (!inside()) await this.load(node);
      const next: TreeNode<T> | undefined = inside();
      if (!next) return undefined;
      node = next;
      if (i < path.length - 1) await this.expand(node);
    }
    return node;
  }

  // ---- Selecting ----

  private setSelection(nodes: readonly TreeNode<T>[]): void {
    const before = this.selection.peek();
    if (before.length === nodes.length && before.every((node, i) => node === nodes[i])) return;
    this.selection.value = nodes;
    this.events.onSelection?.(nodes);
  }

  /** Goes to an item: it alone, with those up to it, or as one more or one less. */
  focus(node: TreeNode<T> | undefined, how: "only" | "range" | "toggle" | "keep" = "only"): void {
    if (!node) return;
    batch(() => {
      this.focused.value = node;
      if (how === "keep") return;
      if (how === "range" && this.anchor) {
        const rows = this.rows();
        const [a, b] = [rows.indexOf(this.anchor), rows.indexOf(node)].sort((x, y) => x - y) as [number, number];
        return this.setSelection(rows.slice(Math.max(0, a), b + 1));
      }
      this.anchor = node;
      const selected = this.selection.peek();
      this.setSelection(how === "toggle" ? (selected.includes(node) ? selected.filter((one) => one !== node) : [...selected, node]) : [node]);
    });
    this.viewport?.show(node);
  }
}
