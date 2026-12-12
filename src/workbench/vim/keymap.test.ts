import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultKeymap } from "./defaultKeymap";
import { canonicalKey, KeyMatcher, parseKeys, readKeymap, type Action, type Mapping } from "./keymap";

describe("key names", () => {
  it("have one spelling", () => {
    expect(["<c-F>", "<C-S-F>", "<S-a>", "<enter>", "<lt>", " ", "<m-x>", "<s-tab>", "<f5>", "é"].map(canonicalKey)).toEqual([
      "<C-f>", "<C-S-f>", "A", "<CR>", "<", "<Space>", "<A-x>", "<S-Tab>", "<F5>", "é",
    ]);
    expect(canonicalKey("<nonsense>")).toBeUndefined();
  });

  it("split a sequence, with the leader put in", () => {
    expect(parseKeys("<leader>ff", "<Space>")).toEqual(["<Space>", "f", "f"]);
    expect(parseKeys(":w<CR>")).toEqual([":", "w", "<CR>"]);
    expect(parseKeys("a<b")).toEqual(["a", "<", "b"]);
    expect(parseKeys("<nop>")).toEqual([]);
    expect(parseKeys("<C-w><oops>")).toBeUndefined();
  });
});

describe("reading the setting", () => {
  it("puts the user's mappings over the defaults, and null takes one away", () => {
    const { keymap, problems } = readKeymap(
      { normal: { K: { command: "hover" }, gd: { command: "definition" } } },
      { normal: { K: null, gd: "gg", "<leader>w": ":w<CR>", "<leader>f": [{ command: "a" }, { command: "b", args: { c: 1 } }] } },
      ",",
    );
    expect(problems).toEqual([]);
    expect(keymap.normal).toEqual([
      { keys: ["g", "d"], action: { keys: ["g", "g"] }, isDefault: false },
      { keys: [",", "w"], action: { keys: [":", "w", "<CR>"] }, isDefault: false },
      { keys: [",", "f"], action: { commands: [{ command: "a", args: undefined }, { command: "b", args: { c: 1 } }] }, isDefault: false },
    ]);
  });

  it("leaves out what it cannot read, and says so", () => {
    const { keymap, problems } = readKeymap({}, { normal: { "<bad>": "x", a: 5, b: [], c: "ok" }, select: {}, visual: 3 }, "<nonsense>");
    expect(keymap.normal.map((m) => m.keys.join(""))).toEqual(["c"]);
    expect(problems).toHaveLength(6);
    expect(readKeymap({}, [], "\\").problems).toHaveLength(1);
  });

  it("reads every default", () => {
    const { keymap, problems } = readKeymap(defaultKeymap, {}, "\\");
    expect(problems).toEqual([]);
    const keys = keymap.normal.map((m) => m.keys.join(""));
    for (const key of ["gd", "grn", "]d", "zR", "gt", "<C-w>v", "<C-w><C-v>", "<C-w><Left>", "<C-o>"]) expect(keys).toContain(key);
  });
});

describe("matching", () => {
  let out: string[];
  /** Keys that leave the engine in the middle of a command, as `g` and `f` do. */
  let busy: boolean;
  let matcher: KeyMatcher;
  const setup = (user: object, defaults: object = {}) => {
    const maps: Mapping[] = readKeymap({ normal: defaults as never }, { normal: user }, " ").keymap.normal;
    out = [];
    busy = false;
    matcher = new KeyMatcher({
      mappings: () => (busy ? [] : maps),
      timeout: () => 1000,
      press: (key) => {
        out.push(key);
        busy = !busy && key === "g";
      },
      run: (action: Action) => void out.push("keys" in action ? `keys:${action.keys.join("")}` : `run:${action.commands.map((c) => c.command).join()}`),
    });
  };
  /** Keys as the controller gives them: what no mapping wants goes to the engine. */
  const type = (...keys: string[]) => {
    for (const key of keys) {
      if (matcher.feed(key)) continue;
      out.push(key);
      busy = !busy && key === "g";
    }
  };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("leaves keys alone that no mapping starts with", () => {
    setup({ "<leader>w": ":w<CR>" });
    expect(matcher.feed("j")).toBe(false);
  });

  it("waits for a longer mapping over a key with a meaning of its own", () => {
    setup({ "<leader>w": ":w<CR>" });
    type("<Space>");
    expect(matcher.pending).toBe("<Space>");
    type("w");
    expect(out).toEqual(["keys::w<CR>"]);
    expect(matcher.pending).toBe("");
  });

  it("gives the keys to the engine when the time is up", () => {
    setup({ "<leader>w": ":w<CR>" });
    type("<Space>");
    vi.advanceTimersByTime(999);
    expect(out).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(out).toEqual(["<Space>"]);
  });

  it("gives back keys that turn out not to be a mapping, and looks again from the next", () => {
    setup({ jk: "<Esc>", kx: { command: "c" } });
    type("j", "j", "k");
    expect(out).toEqual(["j", "keys:<Esc>"]);
    type("j", "x");
    expect(out.slice(2)).toEqual(["j", "x"]);
  });

  it("runs the shorter of two once the time is up, or when the next key rules the longer out", () => {
    setup({ a: { command: "short" }, ab: { command: "long" } });
    type("a", "b");
    type("a");
    vi.advanceTimersByTime(1000);
    type("a", "x");
    expect(out).toEqual(["run:long", "run:short", "run:short", "x"]);
  });

  it("waits for a default as long as it takes, and leaves the engine its own keys", () => {
    setup({}, { gd: { command: "definition" } });
    type("g");
    vi.advanceTimersByTime(60_000);
    type("d");
    type("g", "g");
    type("g", "U");
    expect(out).toEqual(["run:definition", "g", "g", "g", "U"]);
  });

  it("drops only the user's longer mapping when a default has begun, too", () => {
    setup({ gx: { command: "mine" } }, { gd: { command: "definition" } });
    type("g");
    vi.advanceTimersByTime(1000);
    type("d");
    expect(out).toEqual(["run:definition"]);
    type("g", "x");
    expect(out).toEqual(["run:definition", "run:mine"]);
  });

  it("forgets what was waiting", () => {
    setup({ ab: "x" });
    type("a");
    matcher.reset();
    vi.advanceTimersByTime(1000);
    type("b");
    expect(out).toEqual(["b"]);
  });
});
