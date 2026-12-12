import { describe, expect, it } from "vitest";
import { completionStart, parseSnippetFile, snippetsFor } from "./snippetFile";

describe("snippet files", () => {
  it("reads language files and .code-snippets files", () => {
    const js = parseSnippetFile(
      `{
        // A comment
        "Print to console": { "prefix": ["log", "cl"], "body": ["console.log('$1');", "$2"], "description": "Log output" },
        "No body": { "prefix": "x" },
        "Insert only": { "body": "only" },
        "group": { "Inner": { "prefix": "in", "body": "inner" } },
      }`,
      "/u/snippets/javascript.json",
      "user",
    );
    expect(js.errors).toEqual([]);
    expect(js.snippets).toEqual([
      { name: "Print to console", prefixes: ["log", "cl"], body: "console.log('$1');\n$2", description: "Log output", scopes: ["javascript"], source: "user", file: "/u/snippets/javascript.json" },
      { name: "Insert only", prefixes: [], body: "only", description: undefined, scopes: ["javascript"], source: "user", file: "/u/snippets/javascript.json" },
      { name: "Inner", prefixes: ["in"], body: "inner", description: undefined, scopes: ["javascript"], source: "user", file: "/u/snippets/javascript.json" },
    ]);
    const shared = parseSnippetFile(`{"a": {"prefix": "a", "body": "A", "scope": "typescript, javascript"}, "b": {"prefix": "b", "body": "B"}}`, "/w/.vscode/x.code-snippets", "workspace");
    expect(shared.snippets.map((s) => [s.name, s.scopes])).toEqual([
      ["a", ["typescript", "javascript"]],
      ["b", []],
    ]);
    expect(snippetsFor(shared.snippets, "python").map((s) => s.name)).toEqual(["b"]);
    expect(snippetsFor(shared.snippets, "typescript").map((s) => s.name)).toEqual(["a", "b"]);
  });

  it("takes the language of an extension's file from the manifest (EXT-5)", () => {
    const text = `{"a": {"prefix": "a", "body": "A"}, "b": {"prefix": "b", "body": "B", "scope": "python"}}`;
    const { snippets } = parseSnippetFile(text, "/x/snippets/all.json", "extension", { extension: "Ext", language: "rust" });
    expect(snippets.map((s) => [s.name, s.scopes, s.source, s.extension])).toEqual([
      ["a", ["rust"], "extension", "Ext"],
      ["b", ["python"], "extension", "Ext"],
    ]);
    expect(parseSnippetFile(text, "/x/all.json", "extension", { extension: "Ext" }).snippets[0]!.scopes).toEqual([]);
  });

  it("finds where a completion starts", () => {
    expect(completionStart("  con", "console")).toBe(2);
    expect(completionStart("  ", "log")).toBe(2);
    expect(completionStart("x = #reg", "#region")).toBe(4);
    expect(completionStart("foo.lo", "log")).toBe(4);
    expect(completionStart("foo.lo", "foo.log")).toBe(0);
    expect(completionStart("abc", "xyz")).toBeUndefined();
  });
});
