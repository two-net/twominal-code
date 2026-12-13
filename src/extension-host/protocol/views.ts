// Views that extensions fill (SRS EXT-6): trees, whose items the window
// asks for as it shows them. The extension's own objects stay in the host;
// the window knows each item by a handle.

import type { TransferData } from "./languages";
import type { Token } from "./rpc";
import type { IconData, MarkdownData, UriLike } from "./services";

export interface TreeItemData {
  /** Its name, for as long as it is in the tree. The same thing has the same one when the tree is read again. */
  handle: string;
  /** Without one, the name of `resource`. */
  label?: string;
  highlights?: [start: number, end: number][];
  /** True: the folder that `resource` is in. */
  description?: string | true;
  resource?: UriLike;
  icon?: IconData;
  tooltip?: string | MarkdownData;
  /** A click on it runs something. */
  command: boolean;
  /** `resolve` may add a tooltip or a command. */
  more: boolean;
  /** The API's number: nothing in it, folded or open. */
  state: number;
  /** For the `when` clauses of its menu. */
  context?: string;
  accessibility?: { label?: string; role?: string };
  checkbox?: { checked: boolean; tooltip?: string; label?: string };
}

export interface TreeOptions {
  collapseAll: boolean;
  many: boolean;
  /** The extension itself says what else is checked when an item is. */
  checksByHand: boolean;
  /** Its items can be dragged. */
  drag: boolean;
  /** The kinds of data that can be dropped on it; none if nothing can. */
  drop: string[];
}

export interface ViewState {
  title?: string;
  description?: string;
  message?: string;
  badge?: { value: number; tooltip: string };
}

export interface HostTrees {
  /** What is in an item, or at the top. Undefined if the view has no tree any more. */
  children(view: string, parent: string | undefined, token?: Token): Promise<TreeItemData[] | undefined>;
  /** An item with its tooltip. */
  resolve(view: string, handle: string, token?: Token): Promise<TreeItemData | undefined>;
  /** Runs an item's command. */
  run(view: string, handle: string): Promise<void>;
  onExpanded(view: string, handle: string, expanded: boolean): void;
  onSelection(view: string, handles: string[], focused: string | undefined): void;
  onVisible(view: string, visible: boolean): void;
  onChecked(view: string, changes: [handle: string, checked: boolean][]): void;
  /** Items are being dragged. Gives the kinds of data that the extension put with them. */
  drag(view: string, handles: string[], drag: number, token?: Token): Promise<string[]>;
  onDragEnd(drag: number): void;
  /** `drag` if it started in a tree of this host. */
  drop(view: string, target: string | undefined, data: TransferData, drag: number | undefined, token?: Token): Promise<void>;
}

export interface WindowTrees {
  onTree(view: string, options: TreeOptions): void;
  onTreeGone(view: string): void;
  onState(view: string, state: ViewState): void;
  /** These items are others now, and what is in them. Undefined: all of it. */
  onRefresh(view: string, items: TreeItemData[] | undefined): void;
  /** Shows an item. `path` leads to it from the top. */
  reveal(view: string, path: string[], options: { select: boolean; focus: boolean; expand: number }): Promise<void>;
}
