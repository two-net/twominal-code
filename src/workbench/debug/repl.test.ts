import { describe, expect, it } from "vitest";
import { ReplModel } from "./repl";

describe("debug console", () => {
  it("joins partial lines and splits whole ones", () => {
    const repl = new ReplModel();
    repl.output(undefined, { category: "stdout", output: "a" });
    repl.output(undefined, { category: "stdout", output: "b\nc\n" });
    repl.output(undefined, { category: "stderr", output: "\x1b[31moops\x1b[0m\n" });
    repl.output(undefined, { category: "stdout", output: "d" });
    expect(repl.items.value.map((i) => [i.category, i.text])).toEqual([
      ["stdout", "ab"],
      ["stdout", "c"],
      ["stderr", "oops"],
      ["stdout", "d"],
    ]);
  });

  it("nests groups and keeps history", () => {
    const repl = new ReplModel();
    repl.output(undefined, { output: "group\n", group: "start" });
    repl.output(undefined, { output: "inside\n" });
    repl.output(undefined, { output: "", group: "end" });
    repl.output(undefined, { output: "after\n" });
    expect(repl.items.value.map((i) => [i.text, i.depth])).toEqual([
      ["group", 0],
      ["inside", 1],
      ["after", 0],
    ]);
    repl.input("x");
    repl.input("x");
    repl.input("y");
    expect(repl.history).toEqual(["x", "y"]);
    repl.clear();
    expect(repl.items.value).toEqual([]);
  });
});
