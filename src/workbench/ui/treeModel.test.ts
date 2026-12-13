import { describe, expect, it, vi } from "vitest";
import { TreeModel, type TreeNode, type TreeState } from "./treeModel";

interface Item {
  id: string;
  state?: TreeState;
  text?: string;
}
/** A tree from a table: what is in each item. */
function treeOf(table: Record<string, Item[]>) {
  const children = vi.fn(async (parent: Item | undefined): Promise<Item[]> => table[parent?.id ?? ""] ?? []);
  const events = { onExpanded: vi.fn(), onSelection: vi.fn(), onError: vi.fn() };
  const model = new TreeModel<Item>({ children, idOf: ({ id }) => id, stateOf: ({ id, state }) => state ?? (table[id] ? "folded" : "leaf") }, events);
  const shown = () => model.rows().map(({ id, depth }) => `${" ".repeat(depth)}${id}`);
  return { table, children, events, model, shown, node: (id: string) => model.node(id)! };
}
const ids = (nodes: readonly TreeNode<Item>[]) => nodes.map(({ id }) => id);

describe("a tree that is read as it is opened", () => {
  it("reads what is open, and nothing else", async () => {
    const { model, shown, children, node, events } = treeOf({ "": [{ id: "a" }, { id: "b", state: "open" }], a: [{ id: "a1" }], b: [{ id: "b1" }] });
    await model.load();
    expect(shown()).toEqual(["a", "b", " b1"]);
    expect(children).toHaveBeenCalledTimes(2);
    await model.expand(node("a"));
    expect(shown()).toEqual(["a", " a1", "b", " b1"]);
    model.collapse(node("a"));
    await model.expand(node("a"));
    // It was read already.
    expect(children).toHaveBeenCalledTimes(3);
    expect(events.onExpanded.mock.calls.map(([one, open]) => [(one as TreeNode<Item>).id, open])).toEqual([["a", true], ["a", false], ["a", true]]);
  });

  it("stays as the user left it when it is read again", async () => {
    const { model, shown, table, node, events } = treeOf({ "": [{ id: "a" }, { id: "b", state: "open" }, { id: "c" }], a: [{ id: "a1" }], b: [{ id: "b1" }] });
    await model.load();
    await model.expand(node("a"));
    model.collapse(node("b"));
    model.focus(node("a1"));
    model.focus(node("c"), "toggle");
    table[""] = [{ id: "b", state: "open" }, { id: "a", text: "new" }];
    table.a = [{ id: "a1" }, { id: "a2" }];
    await model.refresh();
    expect(shown()).toEqual(["b", "a", " a1", " a2"]);
    expect(node("a").value.text).toBe("new");
    // One of the two that were selected is gone.
    expect(ids(model.selection.value)).toEqual(["a1"]);
    expect(events.onSelection).toHaveBeenCalledTimes(3);
    // The source says something else: that counts.
    table[""] = [{ id: "b", state: "open" }, { id: "a", state: "leaf" }];
    await model.refresh();
    expect(shown()).toEqual(["b", "a"]);
  });

  it("reads single items again", async () => {
    const { model, shown, table, node, children } = treeOf({ "": [{ id: "a" }, { id: "b" }], a: [{ id: "a1" }], b: [{ id: "b1" }] });
    await model.load();
    await model.expand(node("a"));
    await model.expand(node("b"));
    model.collapse(node("b"));
    children.mockClear();
    table.a = [{ id: "a2" }];
    table.b = [{ id: "b2" }];
    await model.refresh([{ id: "a" }, { id: "b" }, { id: "gone" }]);
    expect(children).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual(["a", " a2", "b"]);
    await model.expand(node("b"));
    expect(shown()).toEqual(["a", " a2", "b", " b2"]);
  });

  it("uses the last answer, whichever comes first", async () => {
    const waiting: ((items: Item[]) => void)[] = [];
    const model = new TreeModel<Item>({ children: () => new Promise((done) => waiting.push(done)), idOf: ({ id }) => id, stateOf: () => "leaf" });
    const loads = [model.load(), model.load()];
    expect(model.reading.value).toBe(2);
    waiting[1]!([{ id: "new" }]);
    waiting[0]!([{ id: "old" }]);
    await Promise.all(loads);
    expect(ids(model.rows())).toEqual(["new"]);
    expect([model.reading.value, model.loaded.value]).toEqual([0, true]);
  });

  it("is done with a reading only when the items are there, also if a newer one overtook it", async () => {
    const waiting: ((items: Item[]) => void)[] = [];
    const model = new TreeModel<Item>({ children: () => new Promise((done) => waiting.push(done)), idOf: ({ id }) => id, stateOf: () => "leaf" });
    const seen: string[][] = [];
    const first = model.load().then(() => seen.push(ids(model.rows())));
    const second = model.load();
    waiting[0]!([{ id: "old" }]);
    await new Promise((done) => setTimeout(done));
    expect(seen).toEqual([]);
    waiting[1]!([{ id: "new" }]);
    await Promise.all([first, second]);
    expect(seen).toEqual([["new"]]);
  });

  it("goes on when something cannot be read", async () => {
    const { model, children, events, shown, node } = treeOf({ "": [{ id: "a" }], a: [{ id: "a1" }] });
    await model.load();
    children.mockRejectedValueOnce(new Error("no"));
    await model.expand(node("a"));
    expect(shown()).toEqual(["a"]);
    expect(events.onError).toHaveBeenCalledOnce();
  });

  it("finds an item by the way to it, and opens several levels", async () => {
    const { model, shown, node } = treeOf({ "": [{ id: "a" }, { id: "b" }], a: [{ id: "a1" }], a1: [{ id: "x" }], b: [{ id: "b1" }], b1: [{ id: "y" }] });
    expect((await model.find(["a", "a1", "x"]))?.id).toBe("x");
    expect(shown()).toEqual(["a", " a1", "  x", "b"]);
    expect(await model.find(["a", "nothing"])).toBeUndefined();
    await model.expand(node("b"), 2);
    expect(shown()).toEqual(["a", " a1", "  x", "b", " b1", "  y"]);
    model.focus(node("x"));
    model.collapseAll();
    expect(shown()).toEqual(["a", "b"]);
    expect(model.focused.value?.id).toBe("a");
  });

  it("selects one, several and ranges", async () => {
    const { model, node } = treeOf({ "": [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }] });
    await model.load();
    const selected = () => ids(model.selection.value);
    model.focus(node("b"));
    model.focus(node("d"), "range");
    expect(selected()).toEqual(["b", "c", "d"]);
    model.focus(node("a"), "range");
    expect(selected()).toEqual(["a", "b"]);
    model.focus(node("d"), "toggle");
    expect(selected()).toEqual(["a", "b", "d"]);
    model.focus(node("a"), "toggle");
    expect(selected()).toEqual(["b", "d"]);
    model.focus(node("c"), "keep");
    expect([selected(), model.focused.value?.id]).toEqual([["b", "d"], "c"]);
  });
});
