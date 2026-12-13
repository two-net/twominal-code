import { describe, expect, it, vi } from "vitest";
import { textBytes } from "./textBytes";

/** A model that gives its text in these pieces. */
const model = (...pieces: string[]) => ({ createSnapshot: () => ({ read: () => pieces.shift() ?? null }) });
const text = async (pieces: string[], head?: string) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(await textBytes(model(...pieces), head));

describe("the text of a model as bytes (PERF-6)", () => {
  it("is what the model has, with its line ends and all characters", async () => {
    expect(await text([])).toBe("");
    expect(await text([], "head\n")).toBe("head\n");
    expect(await text(["one\r\n", "two\r", "\nthree\n", "Grüße 世界 😀\ufeff"], "head\n")).toBe("head\none\r\ntwo\r\nthree\nGrüße 世界 😀\ufeff");
  });

  it("keeps a character whose halves are in two pieces", async () => {
    const [first, second] = [..."😀"].flatMap((character) => [character[0], character[1]]);
    expect(await text([`a${first}`, `${second}b`])).toBe("a😀b");
    expect(await text([first, second])).toBe("😀");
    // Half of one has no bytes of its own.
    expect(await text([`a${first}`])).toBe("a\ufffd");
    expect(await text([`a${first}`, "b"])).toBe("a\ufffdb");
  });

  it("lets others have their turn while it reads a long one", async () => {
    let read = 0;
    // As if each piece took a millisecond.
    vi.spyOn(performance, "now").mockImplementation(() => read);
    const long = { createSnapshot: () => ({ read: () => (read++ < 300 ? "x".repeat(1000) : null) }) };
    const bytes = textBytes(long);
    expect(read).toBeLessThan(10);
    expect((await bytes).length).toBe(300_000);
    vi.restoreAllMocks();
  });
});
