// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  currentQuickInput,
  filterItems,
  hideQuickInput,
  originalItem,
  quickInput,
  registerQuickAccessProvider,
  type QuickPickItem,
} from "./quickinput";

afterEach(() => hideQuickInput(false));

describe("filterItems", () => {
  const items: QuickPickItem[] = [
    { label: "Toggle Panel", separator: "recent" },
    { label: "Toggle Primary Side Bar Visibility" },
    { label: "Open Folder...", description: "File" },
  ];

  it("returns everything, separators kept, for an empty filter", () => {
    expect(filterItems(items, " ")).toEqual(items);
  });

  it("matches, ranks and highlights; drops separators", () => {
    const result = filterItems(items, "tps");
    expect(result.map((i) => i.label)).toEqual(["Toggle Primary Side Bar Visibility"]);
    expect(result[0].separator).toBeUndefined();
    expect(result[0].highlights?.label?.length).toBeGreaterThan(0);
    expect(originalItem(result[0])).toBe(items[1]);
  });

  it("matches descriptions only when asked", () => {
    expect(filterItems(items, "file")).toEqual([]);
    expect(filterItems(items, "file", { matchOnDescription: true }).map((i) => i.label)).toEqual(["Open Folder..."]);
  });
});

describe("quickInput.pick", () => {
  it("resolves with the original item that was accepted", async () => {
    const items = [{ label: "alpha" }, { label: "beta" }];
    const picked = quickInput.pick(items);
    await Promise.resolve();
    const session = currentQuickInput.value!;
    session.onValueChange("bet");
    session.onAccept(session.items.value[0], { sideways: false });
    expect(await picked).toBe(items[1]);
    expect(currentQuickInput.value).toBeUndefined();
  });

  it("resolves undefined when hidden", async () => {
    const picked = quickInput.pick([{ label: "alpha" }]);
    hideQuickInput();
    expect(await picked).toBeUndefined();
  });

  it("a new quick input cancels the open one", async () => {
    const first = quickInput.pick([{ label: "alpha" }]);
    void quickInput.pick([{ label: "beta" }]);
    expect(await first).toBeUndefined();
  });
});

describe("quickInput.pickMany", () => {
  it("resolves with what is checked, also what the filter hides now", async () => {
    const items = [{ label: "alpha" }, { label: "beta" }, { label: "gamma" }];
    const picked = quickInput.pickMany(items, { checked: [items[0]!] });
    const session = currentQuickInput.value!;
    session.onValueChange("gam");
    expect(session.items.value.map(({ label }) => label)).toEqual(["gamma"]);
    session.checked!.value = new Set([...session.checked!.value, session.items.value[0]!]);
    session.onAccept(undefined, { sideways: false });
    expect(await picked).toEqual([items[0], items[2]]);
  });

  it("resolves undefined when hidden, unlike nothing checked", async () => {
    const closed = quickInput.pickMany([{ label: "alpha" }], { checked: [] });
    hideQuickInput(false);
    expect(await closed).toBeUndefined();
    const none = quickInput.pickMany([{ label: "alpha" }], { checked: [] });
    currentQuickInput.value!.onAccept(undefined, { sideways: false });
    expect(await none).toEqual([]);
  });
});

describe("quickInput.input", () => {
  it("refuses to accept while invalid", async () => {
    const value = quickInput.input({ validate: (v) => (v.length < 3 ? "Too short" : undefined) });
    const session = currentQuickInput.value!;
    session.onValueChange("ab");
    expect(session.validation.value).toBe("Too short");
    session.onAccept(undefined, { sideways: false });
    expect(currentQuickInput.value).toBe(session);
    session.onValueChange("abc");
    session.onAccept(undefined, { sideways: false });
    expect(await value).toBe("abc");
  });
});

describe("quickInput.show", () => {
  it("routes by prefix and passes the rest as the filter", () => {
    const provide = vi.fn((filter: string) => [{ label: `cmd ${filter}` }]);
    const accept = vi.fn();
    registerQuickAccessProvider({ prefix: ">", placeholder: "commands", provide, accept });
    registerQuickAccessProvider({ prefix: "", placeholder: "files", provide: () => [{ label: "file" }], accept: () => {} });

    quickInput.show(">tog");
    const session = currentQuickInput.value!;
    expect(provide).toHaveBeenLastCalledWith("tog", expect.anything());
    expect(session.placeholder).toBe("commands");
    expect(session.items.value[0].label).toBe("cmd tog");

    session.onValueChange("abc");
    expect(session.placeholder).toBe("files");
    expect(session.items.value[0].label).toBe("file");

    session.onValueChange(">x");
    session.onAccept(session.items.value[0], { sideways: false });
    expect(accept).toHaveBeenCalledWith({ label: "cmd x" }, { sideways: false });
    expect(currentQuickInput.value).toBeUndefined();
  });

  it("ignores results from a provider call that was superseded", async () => {
    let resolveFirst!: (items: { label: string }[]) => void;
    const calls: string[] = [];
    registerQuickAccessProvider({
      prefix: "#",
      placeholder: "symbols",
      provide: (filter) => {
        calls.push(filter);
        if (filter === "a") return new Promise((r) => (resolveFirst = r));
        return [{ label: "second" }];
      },
      accept: () => {},
    });
    quickInput.show("#a");
    const session = currentQuickInput.value!;
    expect(session.busy.value).toBe(true);
    session.onValueChange("#ab");
    resolveFirst([{ label: "first" }]);
    await Promise.resolve();
    expect(session.items.value.map((i) => i.label)).toEqual(["second"]);
    expect(calls).toEqual(["a", "ab"]);
  });
});
