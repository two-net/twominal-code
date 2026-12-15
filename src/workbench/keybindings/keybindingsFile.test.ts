import { parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";
import {
  addKeybinding,
  changeWhen,
  defineKeybinding,
  EMPTY_KEYBINDINGS_FILE,
  normalizeKey,
  parseKeybindingsFile,
  removeKeybinding,
  resetKeybinding,
} from "./keybindingsFile";

const list = (text: string) => parse(text, [], { allowTrailingComma: true });

describe("keybindings.json", () => {
  it("reads entries and reports bad ones", () => {
    const { entries, errors } = parseKeybindingsFile(`[
      // mine
      { "key": "cmd+k", "command": "a", "when": "editorFocus" },
      { "key": "cmd+j" },
      { "command": "-b" },
    ]`);
    expect(entries.map((e) => [e.command, e.key, e.when, e.index])).toEqual([
      ["a", "cmd+k", "editorFocus", 0],
      ["-b", undefined, undefined, 2],
    ]);
    expect(errors).toEqual(["Entry 2 of keybindings.json has no command."]);
    expect(parseKeybindingsFile("{}").errors[0]).toMatch(/must be a list/);
  });

  it("normalizes keys", () => {
    expect(normalizeKey("Cmd+Shift+P")).toBe("shift+cmd+p");
    expect(normalizeKey("shift+cmd+p")).toBe("shift+cmd+p");
    expect(normalizeKey("cmd+k  cmd+s")).toBe("cmd+k cmd+s");
    expect(normalizeKey("ctrl++")).toBe("ctrl++");
  });

  it("changes a default binding with an addition and a removal (WB-11)", () => {
    const text = defineKeybinding("", { command: "x.run", key: "cmd+r", when: "editorFocus", isDefault: true }, "cmd+e");
    expect(text.startsWith("// Place your key bindings")).toBe(true);
    expect(list(text)).toEqual([
      { key: "cmd+e", command: "x.run", when: "editorFocus" },
      { key: "cmd+r", command: "-x.run", when: "editorFocus" },
    ]);
  });

  it("changes the user's own binding in place, keeping comments", () => {
    const before = `[
    // my binding
    { "key": "cmd+u", "command": "x.run" }
]`;
    const text = defineKeybinding(before, { command: "x.run", key: "Cmd+U", isDefault: false }, "cmd+i");
    expect(text).toContain("// my binding");
    expect(list(text)).toEqual([{ key: "cmd+i", command: "x.run" }]);
    expect(list(changeWhen(text, { command: "x.run", key: "cmd+i", isDefault: false }, "textInputFocus"))).toEqual([
      { key: "cmd+i", command: "x.run", when: "textInputFocus" },
    ]);
  });

  it("adds, removes and resets", () => {
    let text = addKeybinding(EMPTY_KEYBINDINGS_FILE, "x.run", "cmd+1");
    text = removeKeybinding(text, { command: "x.run", key: "cmd+1", isDefault: false });
    expect(list(text)).toEqual([]);
    text = removeKeybinding(text, { command: "y.go", key: "f5", when: "debugging", isDefault: true });
    expect(list(text)).toEqual([{ key: "f5", command: "-y.go", when: "debugging" }]);
    text = addKeybinding(text, "y.go", "f6");
    text = addKeybinding(text, "z.other", "f7");
    expect(list(resetKeybinding(text, "y.go"))).toEqual([{ key: "f7", command: "z.other" }]);
  });

  it("refuses to change a file that is not a list", () => {
    expect(() => addKeybinding("{}", "x", "f1")).toThrow(/must be a list/);
  });
});
