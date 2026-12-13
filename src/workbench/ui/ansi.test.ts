import { describe, expect, it } from "vitest";
import { ansiParts } from "./ansi";

describe("ansiParts", () => {
  it("reads colours and what ends them", () => {
    expect(ansiParts("a \x1b[1;31mred\x1b[0m \x1b[38;5;196mx\x1b[48;2;1;2;3my\x1b[39;49mz")).toEqual([
      { text: "a ", style: {} },
      { text: "red", style: { bold: true, color: 1 } },
      { text: " ", style: {} },
      { text: "x", style: { color: "rgb(255, 0, 0)" } },
      { text: "y", style: { color: "rgb(255, 0, 0)", background: "rgb(1, 2, 3)" } },
      { text: "z", style: { color: undefined, background: undefined } },
    ]);
    expect(ansiParts("\x1b[92mok\x1b[38;5;240mgrey").map(({ style }) => style.color)).toEqual([10, "rgb(88, 88, 88)"]);
  });

  it("leaves out what moves a cursor, and lines that were written over", () => {
    expect(ansiParts("10%\r50%\r100%\r\ndone\x1b[2K\x1b]0;title\x07!").map(({ text }) => text).join("")).toBe("100%\ndone!");
  });
});
