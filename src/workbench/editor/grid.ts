// The editor area's layout: a tree of splits whose leaves are editor groups,
// as in VS Code. A branch lays its children out in a row (side by side) or
// a column (stacked); sizes are fractions of the branch.

import { t } from "../../base/l10n";

export type Orientation = "row" | "column";
export type Direction = "left" | "right" | "up" | "down";

export interface Leaf<G> {
  type: "leaf";
  group: G;
}

export interface Branch<G> {
  type: "branch";
  orientation: Orientation;
  children: { node: GridNode<G>; size: number }[];
}

export type GridNode<G> = Leaf<G> | Branch<G>;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const orientationOf = (direction: Direction): Orientation => (direction === "left" || direction === "right" ? "row" : "column");

export function leaf<G>(group: G): Leaf<G> {
  return { type: "leaf", group };
}

/** The groups in visual order: left to right, top to bottom. */
export function groupsOf<G>(node: GridNode<G>): G[] {
  return node.type === "leaf" ? [node.group] : node.children.flatMap((c) => groupsOf(c.node));
}

function findParent<G>(node: GridNode<G>, group: G): { parent: Branch<G> | undefined; index: number } | undefined {
  if (node.type === "leaf") return node.group === group ? { parent: undefined, index: 0 } : undefined;
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i].node;
    if (child.type === "leaf" && child.group === group) return { parent: node, index: i };
    const found = findParent(child, group);
    if (found) return found;
  }
  return undefined;
}

/** Returns a new tree with `added` placed next to `reference` in `direction`. */
export function split<G>(root: GridNode<G>, reference: G, added: G, direction: Direction): GridNode<G> {
  const orientation = orientationOf(direction);
  const after = direction === "right" || direction === "down";
  const rebuild = (node: GridNode<G>): GridNode<G> => {
    if (node.type === "leaf") {
      if (node.group !== reference) return node;
      const pair = after ? [node, leaf(added)] : [leaf(added), node];
      return { type: "branch", orientation, children: pair.map((n) => ({ node: n, size: 0.5 })) };
    }
    const index = node.children.findIndex((c) => c.node.type === "leaf" && c.node.group === reference);
    if (index >= 0 && node.orientation === orientation) {
      // Same direction as the branch: share the reference's space.
      const children = node.children.map((c) => ({ ...c }));
      const half = children[index].size / 2;
      children[index].size = half;
      children.splice(after ? index + 1 : index, 0, { node: leaf(added), size: half });
      return { ...node, children };
    }
    return { ...node, children: node.children.map((c) => ({ node: rebuild(c.node), size: c.size })) };
  };
  return rebuild(root);
}

/** Returns a new tree without `group`. Its space goes to its neighbours. */
export function remove<G>(root: GridNode<G>, group: G): GridNode<G> {
  const rebuild = (node: GridNode<G>): GridNode<G> | undefined => {
    if (node.type === "leaf") return node.group === group ? undefined : node;
    const children = node.children
      .map((c) => ({ node: rebuild(c.node), size: c.size }))
      .filter((c): c is { node: GridNode<G>; size: number } => c.node !== undefined);
    if (children.length === 0) return undefined;
    if (children.length === 1) return children[0].node;
    const total = children.reduce((sum, c) => sum + c.size, 0);
    return { ...node, children: children.map((c) => ({ ...c, size: c.size / total })) };
  };
  const result = rebuild(root);
  if (!result) throw new Error(t("Cannot remove the last editor group."));
  return flatten(result);
}

/** Merges a branch into its parent when both split the same way. */
function flatten<G>(node: GridNode<G>): GridNode<G> {
  if (node.type === "leaf") return node;
  const children: { node: GridNode<G>; size: number }[] = [];
  for (const child of node.children) {
    const flat = flatten(child.node);
    if (flat.type === "branch" && flat.orientation === node.orientation) {
      for (const grandchild of flat.children) children.push({ node: grandchild.node, size: grandchild.size * child.size });
    } else {
      children.push({ node: flat, size: child.size });
    }
  }
  return { ...node, children };
}

/** Each group's rectangle in a unit square. */
export function rects<G>(root: GridNode<G>): Map<G, Rect> {
  const result = new Map<G, Rect>();
  const walk = (node: GridNode<G>, rect: Rect) => {
    if (node.type === "leaf") {
      result.set(node.group, rect);
      return;
    }
    let offset = 0;
    for (const child of node.children) {
      const childRect =
        node.orientation === "row"
          ? { x: rect.x + offset * rect.width, y: rect.y, width: child.size * rect.width, height: rect.height }
          : { x: rect.x, y: rect.y + offset * rect.height, width: rect.width, height: child.size * rect.height };
      walk(child.node, childRect);
      offset += child.size;
    }
  };
  walk(root, { x: 0, y: 0, width: 1, height: 1 });
  return result;
}

/** The group next to `group` in `direction`, by position on screen. */
export function neighbour<G>(root: GridNode<G>, group: G, direction: Direction): G | undefined {
  const all = rects(root);
  const from = all.get(group);
  if (!from) return undefined;
  const eps = 1e-6;
  const centre = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  let best: { group: G; distance: number } | undefined;
  for (const [candidate, r] of all) {
    if (candidate === group) continue;
    let touches = false;
    let distance = 0;
    switch (direction) {
      case "left":
        touches = Math.abs(r.x + r.width - from.x) < eps && r.y < from.y + from.height - eps && r.y + r.height > from.y + eps;
        distance = Math.abs(r.y + r.height / 2 - centre.y);
        break;
      case "right":
        touches = Math.abs(r.x - (from.x + from.width)) < eps && r.y < from.y + from.height - eps && r.y + r.height > from.y + eps;
        distance = Math.abs(r.y + r.height / 2 - centre.y);
        break;
      case "up":
        touches = Math.abs(r.y + r.height - from.y) < eps && r.x < from.x + from.width - eps && r.x + r.width > from.x + eps;
        distance = Math.abs(r.x + r.width / 2 - centre.x);
        break;
      case "down":
        touches = Math.abs(r.y - (from.y + from.height)) < eps && r.x < from.x + from.width - eps && r.x + r.width > from.x + eps;
        distance = Math.abs(r.x + r.width / 2 - centre.x);
        break;
    }
    if (touches && (!best || distance < best.distance)) best = { group: candidate, distance };
  }
  return best?.group;
}

/** Sets the sizes of a branch's children (fractions, renormalised). */
export function resize<G>(root: GridNode<G>, branch: Branch<G>, sizes: number[]): GridNode<G> {
  const total = sizes.reduce((a, b) => a + b, 0);
  const rebuild = (node: GridNode<G>): GridNode<G> => {
    if (node.type === "leaf") return node;
    if (node === branch) {
      return { ...node, children: node.children.map((c, i) => ({ node: c.node, size: sizes[i] / total })) };
    }
    return { ...node, children: node.children.map((c) => ({ node: rebuild(c.node), size: c.size })) };
  };
  return rebuild(root);
}

/** Makes every split of the tree even. */
export function evenSizes<G>(node: GridNode<G>): GridNode<G> {
  if (node.type === "leaf") return node;
  const size = 1 / node.children.length;
  return { ...node, children: node.children.map((c) => ({ node: evenSizes(c.node), size })) };
}

/** A layout description, as VS Code's `vscode.setEditorLayout` takes. */
export interface LayoutSpec {
  orientation: Orientation;
  /** The sizes of those that say one are parts of the whole, and count if all do and they make 1. */
  groups: (Partial<LayoutSpec> & { size?: number })[];
}

/** Builds a tree for `spec`, taking groups from `take` in visual order. */
export function fromSpec<G>(spec: LayoutSpec, take: () => G): GridNode<G> {
  const sized = Math.abs(spec.groups.reduce((sum, { size = NaN }) => sum + size, 0) - 1) < 0.01;
  const children = spec.groups.map((g) => ({
    node: g.groups && g.orientation ? fromSpec({ orientation: g.orientation, groups: g.groups }, take) : leaf(take()),
    size: sized ? g.size! : 1 / spec.groups.length,
  }));
  if (children.length === 1) return children[0].node;
  return { type: "branch", orientation: spec.orientation, children };
}

export { findParent };
