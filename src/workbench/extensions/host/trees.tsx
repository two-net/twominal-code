// The trees of extensions in the window's views (SRS EXT-6). The host says
// what is in them; here is what is open, selected and checked.

import { computed, effect, signal, type ReadonlySignal } from "@preact/signals";
import { useMemo } from "preact/hooks";
import { plural, t } from "../../../base/l10n";
import { basename } from "../../../base/paths";
import { DisposableStore } from "../../../base/event";
import type { HostRun } from "../../../extension-host/client/hostClient";
import { Reference } from "../../../extension-host/client/sharedTypes";
import type { TreeItemData, TreeOptions, ViewState, WindowTrees } from "../../../extension-host/protocol/views";
import { errorMessage } from "../../../platform/ipc";
import { registerCommand } from "../../commands";
import { fileDecoration } from "../../decorations/decorations";
import { RESOURCES_DRAG_TYPE } from "../../editor/Tabs";
import { contextMenu, type MenuContext } from "../../menus";
import { mainLog } from "../../output/output";
import { quickInput } from "../../quickinput/quickinput";
import { showContextMenu } from "../../ui/contextMenu";
import { AnyIcon, FileIcon } from "../../ui/FileIcon";
import type { HoverText } from "../../ui/hover";
import { folderOf } from "../../ui/paths";
import { Codicon, Highlighted } from "../../ui/labels";
import { MenuActions } from "../../ui/MenuActions";
import { Tree, type TreeRow } from "../../ui/Tree";
import { TreeModel, type TreeNode, type TreeState } from "../../ui/treeModel";
import { paneOf, revealPane, setPaneContent, shownPanes } from "../../views/paneRegistry";
import { workspaceFolders } from "../../workspace";
import { markdownOf } from "./decorations";
import { iconOf } from "./quickInputs";
import { readDrop, transfersOf, typesOf, type Transfers } from "./transfers";

type Node = TreeNode<TreeItemData>;
const ITEM_MENU = "view/item/context";
const STATES: readonly TreeState[] = ["leaf", "folded", "open"];

/** The drag that started in a tree: which kinds of data its extension gave it. */
let dragged: { id: number; types: ReadonlySet<string> } | undefined;
let lastDrag = 0;

const pathOf = ({ resource }: TreeItemData): string | undefined => resource && (resource.scheme === "file" ? resource.fsPath : resource.path);
const textOf = (item: TreeItemData): string => item.label ?? basename(pathOf(item) ?? "");

/** The items around one, from the outside in. */
function folderPath(node: Node): string {
  const names: string[] = [];
  for (let at = node.parent; at; at = at.parent) names.unshift(textOf(at.value));
  return names.join(" › ");
}

function ItemIcon({ item, expanded }: { item: TreeItemData; expanded: boolean }) {
  const { icon, state } = item;
  const path = pathOf(item);
  const themed = icon && "id" in icon && !icon.color && (icon.id === "file" || icon.id === "folder") ? icon.id : undefined;
  // "file" and "folder" are those of the theme for files, as is no icon at all.
  if (themed || (!icon && path !== undefined)) return <FileIcon path={path ?? textOf(item)} kind={themed ?? (state ? "folder" : "file")} expanded={expanded} class="explorer-icon" />;
  return icon ? <AnyIcon icon={iconOf(icon)} class="tree-icon" /> : null;
}

/** What else changes when an item is checked: all in it, and those it is in. */
export function checksWith(node: Node, checked: boolean): Map<Node, boolean> {
  const changes = new Map<Node, boolean>([[node, checked]]);
  const isChecked = (one: Node) => changes.get(one) ?? one.value.checkbox!.checked;
  const down = (one: Node) => {
    for (const child of one.children ?? []) {
      if (child.value.checkbox && child.value.checkbox.checked !== checked) changes.set(child, checked);
      down(child);
    }
  };
  down(node);
  for (let above = node.parent; above; above = above.parent) {
    if (!above.value.checkbox) continue;
    const all = above.children!.filter((child) => child.value.checkbox).every(isChecked);
    if (all !== above.value.checkbox.checked) changes.set(above, all);
  }
  return changes;
}

class HostTree {
  readonly model: TreeModel<TreeItemData>;
  readonly state = signal<ViewState>({});
  readonly store = new DisposableStore();
  /** It has to be read again before it is seen. */
  private stale = true;

  constructor(
    private readonly run: HostRun,
    readonly view: string,
    readonly options: TreeOptions,
    private readonly transfers: Transfers,
  ) {
    const { trees } = run.host;
    this.model = new TreeModel<TreeItemData>(
      { children: async (parent) => (await trees.children(view, parent?.handle)) ?? [], idOf: ({ handle }) => handle, stateOf: ({ state }) => STATES[state] ?? "leaf" },
      {
        onExpanded: ({ id }, expanded) => trees.onExpanded(view, id, expanded),
        onSelection: (nodes) => trees.onSelection(view, nodes.map(({ id }) => id), this.model.focused.peek()?.id),
        onError: (error) => mainLog.warn(`Cannot read the view ${view}: ${errorMessage(error)}`),
      },
    );
    const field = <K extends keyof ViewState>(name: K): ReadonlySignal<ViewState[K]> => computed(() => this.state.value[name]);
    this.store.add(
      setPaneContent(view, {
        render: () => <TreeView key={view} tree={this} />,
        actions: () => options.collapseAll && <CollapseAll model={this.model} />,
        title: field("title"),
        description: field("description"),
        message: field("message"),
        badge: field("badge"),
        isEmpty: computed(() => this.model.loaded.value && this.model.isEmpty),
        busy: computed(() => this.model.reading.value > 0),
        focus: () => this.model.viewport?.focus(),
      }),
    );
    let visible = false;
    this.store.add({
      dispose: effect(() => {
        const now = shownPanes.value.has(view);
        if (now === visible) return;
        visible = now;
        trees.onVisible(view, now);
        if (now && this.stale) this.load();
      }),
    });
    this.store.add(registerCommand({ id: `workbench.actions.treeView.${view}.collapseAll`, title: t("Collapse All in {0}", paneOf(view)?.name ?? view), category: t("View"), precondition: `view.${view}.visible`, run: () => this.model.collapseAll() }));
    if (options.drag && options.drop.length) this.store.add(registerCommand({ id: `twominal.treeView.${view}.move`, title: t("Move Selected Items in {0}...", paneOf(view)?.name ?? view), category: t("View"), precondition: `view.${view}.visible`, run: () => this.move() }));
    this.store.add(registerCommand({ id: `workbench.actions.treeView.${view}.refresh`, title: t("Refresh {0}", paneOf(view)?.name ?? view), category: t("View"), precondition: `view.${view}.visible`, run: () => this.load() }));
  }

  private load(): Promise<void> {
    this.stale = false;
    return this.model.load();
  }

  refresh(items: TreeItemData[] | undefined): void {
    if (items) void this.model.refresh(items);
    // Nobody sees it, so it can wait.
    else if (shownPanes.peek().has(this.view)) void this.load();
    else this.stale = true;
  }

  async reveal(path: string[], { select, focus, expand }: { select: boolean; focus: boolean; expand: number }): Promise<void> {
    revealPane(this.view, focus);
    if (this.stale) await this.load();
    const node = await this.model.find(path);
    if (!node) return;
    await this.model.expand(node, expand);
    if (select) this.model.focus(node);
    else this.model.viewport?.show(node);
  }

  // ---- What the user does ----

  context({ value }: Node): MenuContext {
    return { view: this.view, viewItem: value.context ?? "" };
  }
  /** What a command of an item's menu gets: the item, and all that are selected with it. */
  argsOf(node: Node): unknown[] {
    const reference = ({ id }: Node) => new Reference("treeItem", [this.view, id]);
    const selected = this.model.selection.peek();
    return [reference(node), this.options.many && selected.length > 1 && selected.includes(node) ? selected.map(reference) : undefined];
  }

  open({ id, value }: Node): void {
    if (value.command || value.more) void this.run.host.trees.run(this.view, id).catch((error) => mainLog.warn(`The command of an item in the view ${this.view} failed: ${errorMessage(error)}`));
  }

  menu(node: Node | undefined): void {
    if (node) void showContextMenu(contextMenu(ITEM_MENU, [], { context: this.context(node), args: this.argsOf(node), without: "inline" }));
  }

  check(node: Node, checked: boolean): void {
    const changes = this.options.checksByHand ? new Map([[node, checked]]) : checksWith(node, checked);
    for (const [one, now] of changes) this.model.redraw(one, { ...one.value, checkbox: { ...one.value.checkbox!, checked: now } });
    this.run.host.trees.onChecked(this.view, [...changes].map(([{ id }, now]) => [id, now]));
  }

  async hover(node: Node): Promise<HoverText | undefined> {
    const item = node.value;
    const found = item.more ? await this.run.host.trees.resolve(this.view, item.handle) : undefined;
    if (found && node.value === item) this.model.redraw(node, found);
    const { tooltip } = found ?? item;
    if (tooltip !== undefined) return typeof tooltip === "object" ? markdownOf(tooltip) : tooltip;
    const decoration = item.resource?.scheme === "file" ? fileDecoration(item.resource.fsPath, item.state > 0)?.tooltip : undefined;
    return [item.resource?.scheme === "file" ? item.resource.fsPath : textOf(item), decoration].filter(Boolean).join(" • ");
  }

  /** What dragging does, without a mouse: the selected items go to one that is picked. */
  async move(): Promise<void> {
    const selected = this.model.selection.peek();
    const focused = this.model.focused.peek();
    const nodes = selected.length ? selected : focused ? [focused] : [];
    if (!nodes.length) return;
    const places = this.model.rows().filter((node) => !nodes.includes(node));
    const top = { label: t("To the top of the view"), node: undefined as Node | undefined };
    const picked = await quickInput.pick([top, ...places.map((node) => ({ label: textOf(node.value), description: folderPath(node), node }))], {
      placeholder: plural(nodes.length, "Where {1} goes", "Where the {0} items go", textOf(nodes[0]!.value)),
      keepOrder: true,
      matchOnDescription: true,
    });
    if (!picked) return;
    const id = ++lastDrag;
    const { trees } = this.run.host;
    try {
      await trees.drag(this.view, nodes.map((node) => node.id), id);
      await this.put(readDrop(null), picked.node, id);
    } finally {
      trees.onDragEnd(id);
    }
  }

  // ---- Dragging ----

  drag(e: DragEvent, nodes: readonly Node[]): void {
    const data = e.dataTransfer;
    if (!data) return;
    const id = ++lastDrag;
    const types = new Set<string>();
    dragged = { id, types };
    data.effectAllowed = "copyMove";
    // Something has to be in it, or it is no drag.
    data.setData(`application/vnd.code.tree.${this.view.toLowerCase()}`, JSON.stringify(nodes.map((node) => node.id)));
    const files = nodes.flatMap(({ value: { resource } }) => (resource?.scheme === "file" ? [resource.fsPath] : []));
    if (files.length) data.setData(RESOURCES_DRAG_TYPE, JSON.stringify(files));
    void this.run.host.trees.drag(this.view, nodes.map((node) => node.id), id).then(
      (found) => found.forEach((type) => types.add(type.toLowerCase())),
      () => undefined,
    );
  }
  dragEnd(): void {
    const id = dragged?.id;
    dragged = undefined;
    if (id !== undefined) this.run.host.trees.onDragEnd(id);
  }
  canDrop(e: DragEvent): boolean {
    const there = new Set([...typesOf(e.dataTransfer), ...(dragged?.types ?? [])]);
    return this.options.drop.some((type) => type === "*/*" || there.has(type) || (type.endsWith("/*") && [...there].some((one) => one.startsWith(type.slice(0, -1)))));
  }
  async drop(e: DragEvent, node: Node | undefined): Promise<void> {
    await this.put(readDrop(e.dataTransfer), node, dragged?.id);
  }
  private async put(transfer: ReturnType<typeof readDrop>, node: Node | undefined, drag: number | undefined): Promise<void> {
    const data = await this.transfers.add(transfer);
    try {
      await this.run.host.trees.drop(this.view, node?.id, data, drag);
    } catch (error) {
      mainLog.warn(`Nothing could be dropped in the view ${this.view}: ${errorMessage(error)}`);
    } finally {
      this.transfers.release(data.id);
    }
  }
}

function CollapseAll({ model }: { model: TreeModel<TreeItemData> }) {
  return (
    <button type="button" class="action-button" title={t("Collapse All")} aria-label={t("Collapse All")} onClick={() => model.collapseAll()}>
      <Codicon name="collapse-all" />
    </button>
  );
}

function rowOf(tree: HostTree, node: Node): TreeRow {
  const item = node.value;
  const text = textOf(item);
  const file = item.resource?.scheme === "file" ? item.resource.fsPath : undefined;
  const decoration = file === undefined ? undefined : fileDecoration(file, item.state > 0);
  return {
    label: <Highlighted text={text} ranges={item.highlights} />,
    text,
    state: decoration?.tooltip,
    icon: <ItemIcon item={item} expanded={node.expanded} />,
    description: item.description === true ? folderOf(pathOf(item) ?? "", workspaceFolders.value) : item.description,
    end: (
      <>
        <MenuActions menu={ITEM_MENU} shown="inline" hideMore context={tree.context(node)} args={tree.argsOf(node)} />
        {decoration?.letter && (
          <span class="deco-letter" style={decoration.color ? { color: decoration.color } : undefined}>
            {decoration.letter}
          </span>
        )}
      </>
    ),
    hover: () => tree.hover(node),
    checkbox: item.checkbox && { checked: item.checkbox.checked, title: item.checkbox.tooltip, label: item.checkbox.label },
    color: decoration?.color,
    class: decoration?.strikethrough ? "deco-strike" : undefined,
    role: item.accessibility?.role,
    aria: item.accessibility?.label,
  };
}

function TreeView({ tree }: { tree: HostTree }) {
  const { model, options, view, state } = tree;
  const name = useMemo(() => paneOf(view)?.name, [view]);
  // The welcome text is there instead.
  if (model.loaded.value && model.isEmpty && !options.drop.length) return null;
  return (
    <Tree
      model={model}
      label={state.value.title ?? name ?? view}
      row={(node) => rowOf(tree, node)}
      many={options.many}
      foldsOnClick={({ value }) => !value.command && !value.checkbox}
      onOpen={(node) => tree.open(node)}
      onCheck={(node, checked) => tree.check(node, checked)}
      onMenu={(node) => tree.menu(node)}
      onDragStart={options.drag ? (e, nodes) => tree.drag(e, nodes) : undefined}
      onDragEnd={() => tree.dragEnd()}
      canDrop={(e) => tree.canDrop(e)}
      onDrop={(e, node) => void tree.drop(e, node)}
    />
  );
}

export function treeServices(run: HostRun): WindowTrees {
  const trees = new Map<string, HostTree>();
  const remove = (view: string) => {
    trees.get(view)?.store.dispose();
    trees.delete(view);
  };
  run.store.add({ dispose: () => [...trees.keys()].forEach(remove) });
  return {
    onTree: (view, options) => {
      remove(view);
      trees.set(view, new HostTree(run, view, options, transfersOf(run)));
      if (!paneOf(view)) mainLog.warn(`An extension fills the view ${view}, which no manifest has.`);
    },
    onTreeGone: remove,
    onState: (view, state) => {
      const tree = trees.get(view);
      if (tree) tree.state.value = state;
    },
    onRefresh: (view, items) => trees.get(view)?.refresh(items),
    reveal: async (view, path, options) => trees.get(view)?.reveal(path, options),
  };
}
