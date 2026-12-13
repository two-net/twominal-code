import { describe, expect, it } from "vitest";
import { expressionAt, lineText, namedIn } from "./expressions";

describe("debug hover", () => {
  it("evaluates up to the hovered part, as VS Code does", () => {
    const line = "  total = order.items[0].price + p->next->value;";
    const at = (text: string, offset = 0) => expressionAt(line, line.indexOf(text) + 1 + offset);
    expect(at("total")?.expression).toBe("total");
    expect(at("order")?.expression).toBe("order");
    expect(at("items", 2)?.expression).toBe("order.items");
    expect(at("price")?.expression).toBe("order.items[0].price");
    expect(at("next")?.expression).toBe("p->next");
    expect(at("value")?.expression).toBe("p->next->value");
    expect(at("=")).toBeUndefined();
    expect(at("order")).toMatchObject({ start: line.indexOf("order") + 1, end: line.indexOf("order") + 6 });
  });
});

describe("values beside the lines", () => {
  it("stand there in one text that is not too long", () => {
    expect(lineText([{ name: "x", text: "1" }, { text: "in a loop" }, { name: "s", text: '"a\n  b"' }])).toBe('x = 1, in a loop, s = "a b"');
    expect(lineText([{ name: "x", text: "1".repeat(500) }])).toHaveLength(151);
  });

  it("are of the variables that the line names, each once, and not of fields", () => {
    const variables = new Map([["x", "1"], ["größe", "2"], ["y", "3"]]);
    expect(namedIn("x = größe + x + a.y + xy", 4, variables).map(({ range, ...rest }) => [rest, range.startLineNumber, range.startColumn, range.endColumn])).toEqual([
      [{ kind: "variable", name: "x", caseSensitive: true }, 4, 1, 2],
      [{ kind: "variable", name: "größe", caseSensitive: true }, 4, 5, 10],
    ]);
  });
});
