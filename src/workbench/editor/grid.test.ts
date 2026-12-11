import { describe, expect, it } from "vitest";
import { evenSizes, fromSpec, groupsOf, leaf, neighbour, rects, remove, split, type GridNode } from "./grid";

describe("editor grid", () => {
  it("splits right, then down, keeping visual order", () => {
    let root: GridNode<string> = leaf("a");
    root = split(root, "a", "b", "right");
    root = split(root, "b", "c", "down");
    expect(groupsOf(root)).toEqual(["a", "b", "c"]);
    const r = rects(root);
    expect(r.get("a")).toEqual({ x: 0, y: 0, width: 0.5, height: 1 });
    expect(r.get("c")).toEqual({ x: 0.5, y: 0.5, width: 0.5, height: 0.5 });
  });

  it("shares space with the reference when splitting along a row", () => {
    let root: GridNode<string> = leaf("a");
    root = split(root, "a", "b", "right");
    root = split(root, "b", "c", "right");
    expect(root.type === "branch" && root.children.map((c) => c.size)).toEqual([0.5, 0.25, 0.25]);
    root = split(root, "a", "z", "left");
    expect(groupsOf(root)).toEqual(["z", "a", "b", "c"]);
  });

  it("removes a group and collapses single-child branches", () => {
    let root: GridNode<string> = leaf("a");
    root = split(root, "a", "b", "right");
    root = split(root, "b", "c", "down");
    root = remove(root, "c");
    expect(root).toEqual({
      type: "branch",
      orientation: "row",
      children: [
        { node: leaf("a"), size: 0.5 },
        { node: leaf("b"), size: 0.5 },
      ],
    });
    root = remove(root, "a");
    expect(root).toEqual(leaf("b"));
    expect(() => remove(root, "b")).toThrow();
  });

  it("flattens a branch that ends up splitting like its parent", () => {
    let root: GridNode<string> = leaf("a");
    root = split(root, "a", "b", "right");
    root = split(root, "b", "c", "down");
    root = split(root, "c", "d", "right");
    root = remove(root, "b");
    // b's column held only c+d's row: c and d join the outer row.
    expect(groupsOf(root)).toEqual(["a", "c", "d"]);
    expect(root.type === "branch" && root.children.length).toBe(3);
  });

  it("finds neighbours by position", () => {
    let root: GridNode<string> = leaf("a");
    root = split(root, "a", "b", "right");
    root = split(root, "b", "c", "down");
    expect(neighbour(root, "a", "right")).toBe("b");
    expect(neighbour(root, "c", "left")).toBe("a");
    expect(neighbour(root, "b", "down")).toBe("c");
    expect(neighbour(root, "c", "up")).toBe("b");
    expect(neighbour(root, "a", "left")).toBeUndefined();
  });

  it("builds layouts and evens them out", () => {
    let n = 0;
    const take = () => `g${n++}`;
    const grid = fromSpec({ orientation: "column", groups: [{ orientation: "row", groups: [{}, {}] }, { orientation: "row", groups: [{}, {}] }] } as never, take);
    expect(groupsOf(grid)).toEqual(["g0", "g1", "g2", "g3"]);
    let root: GridNode<string> = leaf("a");
    root = split(root, "a", "b", "right");
    root = split(root, "b", "c", "right");
    expect(evenSizes(root).type === "branch" && (evenSizes(root) as { children: { size: number }[] }).children.map((c) => c.size)).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });
});
