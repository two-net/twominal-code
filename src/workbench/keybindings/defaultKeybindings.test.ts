import { describe, expect, it } from "vitest";
import table from "./defaultKeybindings.json";
import { parseKeybinding } from "./parse";
import type { OS } from "../../base/os";

const PLATFORMS: [OS, "mac" | "win" | "linux"][] = [
  ["macos", "mac"],
  ["windows", "win"],
  ["linux", "linux"],
];

describe("default keybindings table", () => {
  it("has a source for every entry", () => {
    for (const entry of table) expect(entry.source, entry.command).toMatch(/^src\/vs\/.+:\d+$/);
  });

  for (const [os, field] of PLATFORMS) {
    it(`parses every key on ${os}`, () => {
      for (const entry of table) {
        const key = typeof entry.key === "string" ? entry.key : (entry.key as Record<string, string | null>)[field];
        if (!key) continue;
        expect(parseKeybinding(key, os), `${entry.command}: ${key}`).toBeDefined();
      }
    });
  }
});
