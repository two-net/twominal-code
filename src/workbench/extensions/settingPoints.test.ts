import { describe, expect, it, vi } from "vitest";

vi.mock("../../platform/ipc", () => ({ errorMessage: String }));
vi.mock("../output/output", () => ({ mainLog: { warn: () => undefined } }));

const { settingsFrom } = await import("./settingPoints");

const extension = { id: "some.tool", name: "Some Tool" };

describe("settings in a manifest", () => {
  it("are read from one block or several, in the author's order", () => {
    const blocks = [
      { title: "Later", order: 2, properties: { "t.c": { type: "string" } } },
      { title: "First", order: 1, properties: { "t.z": { type: "boolean" }, "t.b": { type: "boolean", order: 2 }, "t.a": { type: "boolean", order: 1 }, broken: null } },
    ];
    expect(settingsFrom(extension, blocks).map((s) => [s.key, s.category])).toEqual([
      ["t.a", "Extensions › First"],
      ["t.b", "Extensions › First"],
      ["t.z", "Extensions › First"],
      ["t.c", "Extensions › Later"],
    ]);
    expect(settingsFrom(extension, { properties: { "t.a": {} } })[0]).toMatchObject({ category: "Extensions › Some Tool", extension: "some.tool", default: null, type: [], scope: "window" });
    expect(settingsFrom(extension, "nonsense")).toEqual([]);
  });

  it("have VS Code's defaults, and take several types", () => {
    const properties = { a: { type: "boolean" }, b: { type: ["string", "null"] }, c: { type: "array" }, d: { type: "object" }, e: { type: "integer" }, f: { type: ["string", "null"], default: null }, g: { type: "bogus", default: 1 } };
    expect(settingsFrom(extension, { properties }).map((s) => [s.type, s.default])).toEqual([
      ["boolean", false],
      [["string", "null"], ""],
      ["array", []],
      ["object", {}],
      ["integer", 0],
      [["string", "null"], null],
      [[], 1],
    ]);
  });

  it("keep what the editor and settings.json need", () => {
    const property = { type: "string", enum: ["a", "b"], enumItemLabels: ["Ay", "Bee"], enumDescriptions: ["x"], markdownEnumDescriptions: ["`x`"], description: "plain", markdownDescription: "**rich**", deprecationMessage: "Use t.b", scope: "machine-overridable", editPresentation: "multilineText", pattern: "^a" };
    expect(settingsFrom(extension, { properties: { "t.a": property } })[0]).toMatchObject({
      enumLabels: ["Ay", "Bee"],
      enumDescriptions: ["`x`"],
      description: "**rich**",
      deprecated: "Use t.b",
      scope: "machine-overridable",
      multiline: true,
      json: { pattern: "^a" },
    });
  });
});
