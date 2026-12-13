import { describe, expect, it } from "vitest";
import { asksFor, sameInput } from "./extensionTools";

describe("tools of extensions", () => {
  it("compares what tools get", () => {
    expect(sameInput({ a: 1, b: [1, { c: null }] }, { b: [1, { c: null }], a: 1 })).toBe(true);
    expect(sameInput({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameInput({ a: 1 }, { b: 1 })).toBe(false);
    expect(sameInput([1, 2], [2, 1])).toBe(false);
    expect(sameInput({}, [])).toBe(false);
  });

  it("knows what an agent has asked for, in the words of different agents", () => {
    const input = { path: "a.ts" };
    expect(asksFor({ title: "mcp__twominal-extensions__run_tests", input }, "run_tests", input)).toBe(true);
    expect(asksFor({ title: "run_tests (twominal-extensions MCP Server)", input }, "run_tests", input)).toBe(true);
    expect(asksFor({ title: "Use a tool", input: { server: "twominal-extensions", tool: "run_tests", arguments: input } }, "run_tests", input)).toBe(true);
  });

  it("does not take it for another tool, or other input", () => {
    const input = { path: "a.ts" };
    expect(asksFor({ title: "mcp__twominal-extensions__run_tests_all", input }, "run_tests", input)).toBe(false);
    expect(asksFor({ title: "mcp__twominal-extensions__run_tests", input: { path: "b.ts" } }, "run_tests", input)).toBe(false);
    expect(asksFor({ title: "mcp__twominal-extensions__run_tests", input: undefined }, "run_tests", input)).toBe(false);
  });
});
