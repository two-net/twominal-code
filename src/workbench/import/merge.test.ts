import { describe, expect, it } from "vitest";
import { parse } from "jsonc-parser";
import { mergeKeybindingsFile, mergeObjectFile } from "./merge";
import { EMPTY_KEYBINDINGS_FILE } from "../keybindings/keybindingsFile";

const THEIR_SETTINGS = `{
	// from VS Code
	"editor.fontSize": 14,
	"files.autoSave": "afterDelay",
	"[python]": { "editor.tabSize": 4, "editor.formatOnSave": true },
}`;

describe("mergeObjectFile (WB-15)", () => {
  it("copies theirs whole into an empty or missing file", () => {
    for (const ours of [undefined, "", "{}", "{\n}\n"]) {
      const result = mergeObjectFile(ours, THEIR_SETTINGS, "settings.json");
      expect(result).toEqual({ text: THEIR_SETTINGS, added: 3, kept: 0, copied: true });
    }
  });

  it("adds what we lack, keeps what we set, and keeps our comments", () => {
    const ours = `{
    // mine
    "editor.fontSize": 16,
    "files.autoSave": "afterDelay",
    "[python]": {
        "editor.tabSize": 2
    }
}
`;
    const result = mergeObjectFile(ours, THEIR_SETTINGS, "settings.json");
    expect(result.copied).toBe(false);
    expect(result.added).toBe(1); // [python] editor.formatOnSave
    expect(result.kept).toBe(2); // fontSize, [python] tabSize
    expect(result.text).toContain("// mine");
    expect(parse(result.text)).toEqual({
      "editor.fontSize": 16,
      "files.autoSave": "afterDelay",
      "[python]": { "editor.tabSize": 2, "editor.formatOnSave": true },
    });
  });

  it("a file with only our comments is merged, not replaced", () => {
    const ours = "// keep me\n{}\n";
    const result = mergeObjectFile(ours, `{"a": 1}`, "settings.json");
    expect(result.copied).toBe(false);
    expect(result.text).toContain("// keep me");
    expect(parse(result.text)).toEqual({ a: 1 });
  });

  it("refuses files that are not objects", () => {
    expect(() => mergeObjectFile("{}", "[1]", "settings.json")).toThrow("VS Code's settings.json is not a JSON object.");
    expect(() => mergeObjectFile(`{"a": }`, `{"b": 1}`, "settings.json")).toThrow("Your settings.json is not valid JSON.");
  });
});

describe("mergeKeybindingsFile (WB-15)", () => {
  const theirs = `// Place your key bindings in this file to override the defaults
[
	{ "key": "cmd+k cmd+t", "command": "workbench.action.selectTheme" },
	{ "key": "shift+cmd+d", "command": "editor.action.copyLinesDownAction", "when": "editorTextFocus" },
	{ "key": "cmd+i", "command": "-editor.action.triggerSuggest" }
]`;

  it("copies theirs into our untouched template", () => {
    expect(mergeKeybindingsFile(EMPTY_KEYBINDINGS_FILE, theirs, EMPTY_KEYBINDINGS_FILE)).toMatchObject({ text: theirs, added: 3, copied: true });
    expect(mergeKeybindingsFile(undefined, theirs)).toMatchObject({ copied: true });
  });

  it("appends the bindings we lack, matching keys however they are written", () => {
    const ours = `// mine
[
    { "key": "Cmd+Shift+D", "command": "editor.action.copyLinesDownAction", "when": "editorTextFocus" }
]
`;
    const result = mergeKeybindingsFile(ours, theirs, EMPTY_KEYBINDINGS_FILE);
    expect(result.added).toBe(2);
    expect(result.text).toContain("// mine");
    expect((parse(result.text) as { command: string }[]).map((b) => b.command)).toEqual([
      "editor.action.copyLinesDownAction",
      "workbench.action.selectTheme",
      "-editor.action.triggerSuggest",
    ]);
    // Importing again adds nothing.
    expect(mergeKeybindingsFile(result.text, theirs, EMPTY_KEYBINDINGS_FILE)).toMatchObject({ added: 0, text: result.text });
  });
});
