import { describe, expect, it } from "vitest";
import { affects, changedKeys, getFromTree, parseSettings, resolve } from "./settingsModel";

describe("parseSettings", () => {
  it("accepts comments and trailing commas", () => {
    const { values, errors } = parseSettings(`{
      // a comment
      "editor.fontSize": 14,
    }`);
    expect(errors).toEqual([]);
    expect(getFromTree(values, "editor.fontSize")).toBe(14);
  });

  it("treats dotted and nested keys alike", () => {
    const { values } = parseSettings(`{ "editor": { "tabSize": 2 }, "editor.fontSize": 12 }`);
    expect(getFromTree(values, "editor.tabSize")).toBe(2);
    expect(getFromTree(values, "editor.fontSize")).toBe(12);
  });

  it("keeps dots inside object values (glob keys)", () => {
    const { values } = parseSettings(`{ "files.exclude": { "**/.git": true } }`);
    expect(getFromTree(values, "files.exclude")).toEqual({ "**/.git": true });
  });

  it("collects language sections, including multi-language ones", () => {
    const { overrides } = parseSettings(`{
      "[python]": { "editor.tabSize": 4 },
      "[typescript][javascript]": { "editor.tabSize": 2 }
    }`);
    expect(getFromTree(overrides.get("python")!, "editor.tabSize")).toBe(4);
    expect(getFromTree(overrides.get("typescript")!, "editor.tabSize")).toBe(2);
    expect(getFromTree(overrides.get("javascript")!, "editor.tabSize")).toBe(2);
  });

  it("returns empty values and the errors for broken text", () => {
    const result = parseSettings(`{ "a": `);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.values).toEqual({});
    expect(parseSettings("").values).toEqual({});
  });
});

describe("resolve", () => {
  const defaults = parseSettings(`{
    "editor.tabSize": 4,
    "files.exclude": { "**/.git": true, "**/.DS_Store": true },
    "files.associations": {}
  }`);
  const user = parseSettings(`{
    "editor.tabSize": 2,
    "files.exclude": { "**/node_modules": true, "**/.DS_Store": false },
    "[markdown]": { "editor.tabSize": 3 }
  }`);

  it("lets later layers win for plain values", () => {
    expect(getFromTree(resolve([defaults, user]), "editor.tabSize")).toBe(2);
  });

  it("merges object values key by key", () => {
    expect(getFromTree(resolve([defaults, user]), "files.exclude")).toEqual({
      "**/.git": true,
      "**/.DS_Store": false,
      "**/node_modules": true,
    });
  });

  it("applies language sections over every layer", () => {
    expect(getFromTree(resolve([defaults, user], "markdown"), "editor.tabSize")).toBe(3);
    expect(getFromTree(resolve([defaults, user], "python"), "editor.tabSize")).toBe(2);
  });

  it("does not mutate the layers", () => {
    resolve([defaults, user]);
    expect(getFromTree(defaults.values, "files.exclude")).toEqual({ "**/.git": true, "**/.DS_Store": true });
  });
});

describe("change detection", () => {
  it("lists changed leaf keys and answers affects() for prefixes", () => {
    const before = parseSettings(`{ "editor.tabSize": 4, "files.exclude": { "a": true } }`).values;
    const after = parseSettings(`{ "editor.tabSize": 2, "files.exclude": { "a": true } }`).values;
    const changed = changedKeys(before, after);
    expect(changed).toEqual(["editor.tabSize"]);
    expect(affects(changed, "editor")).toBe(true);
    expect(affects(changed, "editor.tabSize")).toBe(true);
    expect(affects(changed, "files")).toBe(false);
  });

  it("sees changes under keys that contain dots", () => {
    const tree = (text: string) => parseSettings(text).values;
    const exclude = (on: boolean) => tree(`{ "files.exclude": { "**/.git": ${on}, "**/*.o": true } }`);
    expect(changedKeys(exclude(true), exclude(false))).toEqual(["files.exclude.**/.git"]);
    expect(affects(changedKeys(exclude(true), exclude(false)), "files.exclude")).toBe(true);
    expect(changedKeys(tree("{}"), exclude(true))).toEqual(["files.exclude.**/.git", "files.exclude.**/*.o"]);
  });

  it("names a key whose value turns into an object, or is an empty one", () => {
    const tree = (text: string) => parseSettings(text).values;
    expect(changedKeys(tree('{ "a.b": null }'), tree('{ "a.b": { "path": "zsh" } }'))).toEqual(["a.b", "a.b.path"]);
    expect(changedKeys(tree("{}"), tree('{ "a.b": {} }'))).toEqual(["a.b"]);
    // Only the order differs.
    expect(changedKeys(tree('{ "a": { "x": 1, "y": 2 } }'), tree('{ "a": { "y": 2, "x": 1 } }'))).toEqual([]);
  });
});
