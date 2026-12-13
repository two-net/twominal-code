import { describe, expect, it } from "vitest";
import type { CellContent } from "../../extension-host/protocol/notebooks";
import { compareCells, isChanged, likeness } from "./notebookDiff";

const cell = (text: string, more: Partial<CellContent> = {}): CellContent => ({ kind: 2, text, language: "python", outputs: [], ...more });
const output = (text: string) => ({ id: Math.random().toString(), items: [{ mime: "text/plain", data: new TextEncoder().encode(text) }] });
/** "1>2" with what is different: s(ource), o(utputs), m(etadata). */
const compared = (before: CellContent[], after: CellContent[]) =>
  compareCells(before, after).map((one) => `${one.before?.index ?? ""}>${one.after?.index ?? ""}${isChanged(one) ? ` ${one.source ? "s" : ""}${one.outputs ? "o" : ""}${one.metadata ? "m" : ""}` : ""}`);

describe("what is different between two notebooks", () => {
  it("is nothing if they are the same, whatever the ids of outputs are", () => {
    const make = () => [cell("a", { outputs: [output("1")], metadata: { x: 1, y: 2 } }), cell("b")];
    expect(compared(make(), [cell("a", { outputs: [output("1")], metadata: { y: 2, x: 1 } }), cell("b")])).toEqual(["0>0", "1>1"]);
    expect(compared([], [])).toEqual([]);
  });
  it("is a cell that came, went or changed", () => {
    expect(compared([cell("one"), cell("two"), cell("three")], [cell("one"), cell("new"), cell("two"), cell("three")])).toEqual(["0>0", ">1 s", "1>2", "2>3"]);
    expect(compared([cell("one"), cell("two"), cell("three")], [cell("one"), cell("three")])).toEqual(["0>0", "1> s", "2>1"]);
    expect(compared([cell("import numpy"), cell("print(value)")], [cell("import numpy"), cell("print(values)"), cell("xyz")])).toEqual(["0>0", "1>1 s", ">2 s"]);
    expect(compared([cell("print(value)")], [cell("xyz"), cell("print(values)")])).toEqual([">0 s", "0>1 s"]);
  });
  it("is in the outputs and metadata, too", () => {
    expect(compared([cell("a", { outputs: [output("1")] })], [cell("a", { outputs: [output("2")], metadata: { tags: [] } })])).toEqual(["0>0 om"]);
    expect(compared([cell("a")], [cell("a", { language: "r" })])).toEqual(["0>0 s"]);
  });
  it("goes by the ids of cells, if those have some", () => {
    const named = (id: string, text: string) => cell(text, { metadata: { id } });
    expect(compared([named("1", "abc"), named("2", "def")], [named("0", "xyz"), named("1", "quite different"), named("2", "def")])).toEqual([">0 s", "0>1 s", "1>2"]);
  });
  it("takes text and code for two things", () => {
    expect(compared([cell("# Title")], [cell("# Title", { kind: 1, language: "markdown" })])).toEqual(["0> s", ">0 s"]);
  });
});

it("says how alike two texts are", () => {
  expect([likeness("abc", "abc"), likeness("abc", "xyz"), likeness("", "a"), likeness("", "")]).toEqual([1, 0, 0, 1]);
  // 10 pairs are in both, of 11 and 12.
  expect(likeness("print(value)", "print(values)")).toBeCloseTo(20 / 23);
});
