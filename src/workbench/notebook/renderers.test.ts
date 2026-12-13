// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import type { Output } from "../../extension-host/protocol/notebooks";
import { duration } from "./CellView";
import { tailOf } from "./outputPage";
import { chooseForm, formOf, formsOf, renderers, type Renderer } from "./renderers";

const renderer = (id: string, mimeTypes: string[], more: Partial<Renderer> = {}): Renderer => ({ id, name: id, extension: "a.b", builtin: false, file: `/${id}.js`, extends: undefined, mimeTypes, messages: false, ...more });
let last = 0;
const output = (...mimes: string[]): Output => ({ id: `${++last}`, items: mimes.map((mime) => ({ mime, data: new Uint8Array() })) });
const usual = { order: [], trusted: true };
const names = (one: Output, options: Parameters<typeof formsOf>[1] = usual) => formsOf(one, options).map(({ item, renderer }) => `${item.mime} ${renderer?.id ?? "-"}`);

beforeEach(() => void (renderers.value = [renderer("app", ["text/*", "image/*", "application/json"], { builtin: true }), renderer("plot", ["application/vnd.plot", "text/html"]), renderer("adds", ["text/html"], { extends: "app" })]));

describe("the form that an output is shown in", () => {
  it("is the one that shows most, and what was made for a renderer comes first", () => {
    expect(names(output("text/plain", "image/png", "text/html", "application/vnd.plot"))).toEqual(["application/vnd.plot plot", "text/html plot", "text/html app", "image/png app", "text/plain app"]);
  });
  it("is what the setting says", () => {
    expect(names(output("text/html", "text/plain", "image/png"), { order: ["image/*", "text/plain"], trusted: true }).slice(0, 2)).toEqual(["image/png app", "text/plain app"]);
  });
  it("runs no program in a workspace that is not trusted", () => {
    expect(names(output("text/html", "image/svg+xml", "text/plain"), { order: [], trusted: false })).toEqual(["text/plain app"]);
    expect(names(output("text/html"), { order: [], trusted: false })).toEqual([]);
  });
  it("is drawn by the page if no extension can, or not at all", () => {
    renderers.value = [];
    expect(names(output("application/vnd.other", "text/plain"))).toEqual(["text/plain -"]);
    expect(formOf(output("application/vnd.other"), usual)).toBeUndefined();
  });
  it("is the chosen one, and the next one of its kind has the same renderer", () => {
    const one = output("text/html", "text/plain");
    chooseForm(one, formsOf(one, usual)[2]!);
    expect(formOf(one, usual)!.item.mime).toBe("text/plain");
    expect(formOf(output("text/html", "text/plain"), usual)!.item.mime).toBe("text/html");
    const html = output("text/html");
    chooseForm(html, formsOf(html, usual)[1]!);
    expect(names(output("text/html"))).toEqual(["text/html app", "text/html plot"]);
  });
});

it("knows what came at the end of a text", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  expect(tailOf(bytes("one"), bytes("one two"))).toEqual(bytes(" two"));
  for (const [before, next] of [["one", "one"], ["one", "two three"], ["", "one"], ["one", "on"]]) expect(tailOf(bytes(before!), bytes(next!))).toBeUndefined();
});

it("says how long a cell ran", () => {
  expect([0, 2500, 59_940, 65_000, 3_599_999, 7_380_000].map(duration)).toEqual(["0.0s", "2.5s", "59.9s", "1m 5s", "1h 0m", "2h 3m"]);
});
