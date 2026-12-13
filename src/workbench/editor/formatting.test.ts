// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { decide } from "./formatting";
import { kindsOnSave } from "./saveActions";

const values = ({ include, exclude }: ReturnType<typeof kindsOnSave>) => [include.map((kind) => kind.value), exclude.map((kind) => kind.value)];

describe("what a save does", () => {
  it.each([
    ["a list, saved by hand", ["source.fixAll"], "explicit", [["source.fixAll"], []]],
    ["a list, saved as the window loses the focus", ["source.fixAll"], "focus", [[], []]],
    ["true is for saves by hand", { "source.organizeImports": true, "source.x": false }, "explicit", [["source.organizeImports"], ["source.x"]]],
    ["explicit is not for others", { "source.organizeImports": "explicit", "source.y": "always" }, "focus", [["source.y"], []]],
    ["never while somebody writes", { "source.y": "always" }, "delay", [[], []]],
    ["fixes come first", { "source.organizeImports": "always", "source.fixAll": "always" }, "explicit", [["source.fixAll", "source.organizeImports"], []]],
    ["a part of another one is done with it", { "source.fixAll.eslint": "always", "source.fixAll": "always" }, "explicit", [["source.fixAll"], []]],
  ] as const)("%s", (_name, setting, reason, expected) => {
    expect(values(kindsOnSave(setting, reason))).toEqual(expected);
  });
});

describe("the formatter for a language", () => {
  const of = (id?: string) => ({ extensionId: id ? { value: id } : undefined, displayName: id ?? "Built-in" }) as never as { displayName: string };
  const [own, a, b] = [of(), of("acme.a"), of("acme.B")];
  it.each([
    ["none", [], undefined, undefined],
    ["the only one", [own], undefined, own],
    ["an extension before Monaco's", [own, a], undefined, a],
    ["two extensions", [own, a, b], undefined, "several"],
    ["the setting's, however it is written", [own, a, b], "ACME.b", b],
    ["one that is not there", [own, a], "acme.c", "missing"],
  ])("%s", (_name, formatters, wanted, expected) => {
    expect(decide(formatters as never, wanted)).toBe(expected);
  });
});
