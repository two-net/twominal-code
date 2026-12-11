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
  it("gives weights as VS Code's KeybindingWeight numbers", () => {
    for (const entry of table as { command: string; weight?: unknown }[]) {
      if (entry.weight !== undefined) expect(Number.isInteger(entry.weight) && (entry.weight as number) >= 0 && (entry.weight as number) <= 400, entry.command).toBe(true);
    }
    const clear = (table as { command: string; weight?: number }[]).find((e) => e.command === "workbench.action.terminal.clear");
    expect(clear?.weight).toBe(201);
  });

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
