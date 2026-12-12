// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Disposable } from "../base/event";

const associations = vi.hoisted(() => ({ value: {} as Record<string, string> }));
vi.mock("./settings", () => ({ settings: () => ({ get: () => associations.value }) }));

const { findLanguage, guessLanguage, knownLanguages, languageFor, languageName, onDidChangeLanguages, registerLanguage } = await import("./languages");
const { parseLanguageConfiguration, regExp } = await import("./languageConfiguration");
await import("./monaco");

const added: Disposable[] = [];
const add = (...languages: Parameters<typeof registerLanguage>[0][]) => added.push(...languages.map(registerLanguage));
afterEach(() => {
  for (const one of added.splice(0)) one.dispose();
  associations.value = {};
});

describe("the language of a file (EXT-5)", () => {
  it("goes by the name, then a pattern, then the longest extension, then the first line", () => {
    const languages = [
      { id: "ts", extensions: [".ts"] },
      { id: "dts", extensions: [".d.ts"] },
      { id: "config", filenames: ["special.ts"] },
      { id: "pattern", filenamePatterns: ["*.conf.ts", "**/.github/*.yml"] },
      { id: "yaml", extensions: [".yml"] },
      { id: "shell", firstLine: "^#!.*\\b(bash|sh)\\b" },
      { id: "broken", firstLine: "(" },
    ];
    const guess = (path: string, line?: string) => guessLanguage(languages, path, line);
    expect(["/a/x.ts", "/a/x.D.TS", "/a/Special.ts", "/a/my.conf.ts", "/a/.github/ci.yml", "/a/ci.yml"].map((p) => guess(p))).toEqual(["ts", "dts", "config", "pattern", "pattern", "yaml"]);
    expect(guess("/a/run", "#!/usr/bin/env bash")).toBe("shell");
    expect(guess("/a/run", "echo")).toBeUndefined();
    expect(guess("/a/x.ts", "#!/bin/sh")).toBe("ts");
  });

  it("prefers what was added last, and the user's associations", () => {
    add({ id: "first", extensions: [".zz"], aliases: ["First"] }, { id: "second", extensions: [".zz"] });
    expect(languageFor("/a/b.zz")).toBe("second");
    associations.value = { "*.zz": "first", "special/*.zz": "other" };
    expect(languageFor("/a/b.zz")).toBe("first");
    associations.value = { "special/*.zz": "other" };
    expect(languageFor("/a/special/b.zz")).toBe("other");
  });

  it("has Monaco's languages where no extension has one", () => {
    expect(languageFor("/a/run.sh")).toBe("shell");
    expect(knownLanguages().map((l) => l.id)).toContain("shell");
    add({ id: "shellscript", extensions: [".sh", ".bash"], aliases: ["Shell Script"] });
    expect(languageFor("/a/run.sh")).toBe("shellscript");
    expect(languageName("shellscript")).toBe("Shell Script");
    const ids = knownLanguages().map((l) => l.id);
    expect(ids).toContain("shellscript");
    expect(ids).not.toContain("shell");
    expect(ids).toContain("kotlin");
    // Gone again, as it was.
    added.splice(0).forEach((one) => one.dispose());
    expect(languageFor("/a/run.sh")).toBe("shell");
  });

  it("puts together what several extensions say about one language", () => {
    add({ id: "zig", aliases: ["Zig"], extensions: [".zig"] }, { id: "zig", extensions: [".zon"] });
    expect(findLanguage("ZIG")).toMatchObject({ id: "zig", extensions: [".zig", ".zon"] });
    expect(findLanguage("zon")?.id).toBe("zig");
    expect(findLanguage("nothing")).toBeUndefined();
  });

  it("tells of changes once for many", async () => {
    const told = vi.fn();
    const listener = onDidChangeLanguages(told);
    add({ id: "a1" }, { id: "a2" }, { id: "a3" });
    await new Promise((done) => setTimeout(done, 5));
    expect(told).toHaveBeenCalledOnce();
    listener.dispose();
  });
});

describe("language-configuration.json", () => {
  it("reads every form that VS Code documents", () => {
    const read = parseLanguageConfiguration(`{
      // comments are fine
      "comments": { "lineComment": { "comment": "//", "noIndent": true }, "blockComment": ["/*", "*/"] },
      "brackets": [["{", "}"], ["(", ")"], ["broken"]],
      "autoClosingPairs": [["(", ")"], { "open": "'", "close": "'", "notIn": ["string", "comment"] }, 7],
      "surroundingPairs": [["<", ">"], { "open": "\`", "close": "\`" }],
      "wordPattern": "\\\\w+",
      "autoCloseBefore": ";:",
      "indentationRules": { "increaseIndentPattern": "{$", "decreaseIndentPattern": { "pattern": "^}", "flags": "i" } },
      "onEnterRules": [
        { "beforeText": "^\\\\s*/\\\\*\\\\*", "afterText": "^\\\\s*\\\\*/$", "action": { "indent": "indentOutdent", "appendText": " * " } },
        { "beforeText": "(", "action": { "indent": "indent" } },
        { "beforeText": "x", "action": { "indent": "sideways" } },
      ],
      "folding": { "offSide": true, "markers": { "start": "^#region", "end": "^#endregion" } },
    }`);
    expect(read).toEqual({
      comments: { lineComment: { comment: "//", noIndent: true }, blockComment: ["/*", "*/"] },
      brackets: [["{", "}"], ["(", ")"]],
      autoClosingPairs: [{ open: "(", close: ")" }, { open: "'", close: "'", notIn: ["string", "comment"] }],
      surroundingPairs: [{ open: "<", close: ">" }, { open: "`", close: "`" }],
      wordPattern: /\w+/g,
      autoCloseBefore: ";:",
      indentationRules: { increaseIndentPattern: /{$/, decreaseIndentPattern: /^}/i },
      onEnterRules: [{ beforeText: /^\s*\/\*\*/, afterText: /^\s*\*\/$/, action: { indentAction: 2, appendText: " * " } }],
      folding: { offSide: true, markers: { start: /^#region/, end: /^#endregion/ } },
    });
    expect(parseLanguageConfiguration("nonsense")).toEqual({});
    expect(parseLanguageConfiguration('{ "comments": { "lineComment": "#" } }')).toEqual({ comments: { lineComment: "#" } });
    expect(regExp({ pattern: "a", flags: "gi" }, "g")).toEqual(/a/gi);
    expect(regExp("(")).toBeUndefined();
  });
});
