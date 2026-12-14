// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ kept: {} as Record<string, unknown>, fails: false, tell: (_changed: { window: string; key: string; value: unknown }): void => undefined }));
vi.mock("../../platform/ipc", async (original) => ({
  ...(await original<object>()),
  appStateRead: async () => disk.kept,
  appStateWrite: async (key: string, value: unknown) => {
    if (disk.fails) throw new Error("The disk is full.");
    disk.kept = { ...disk.kept, [key]: value ?? null };
  },
  onAppStateChanged: async (listener: typeof disk.tell) => ((disk.tell = listener), () => undefined),
}));
const warned = vi.hoisted(() => [] as string[]);
vi.mock("../output/output", async (original) => ({ ...(await original<object>()), mainLog: { info: () => undefined, warn: (line: string) => warned.push(line), error: () => undefined } }));

const { appState, startAppState } = await import("./appState");
const { recentCommands } = await import("../quickinput/commandsQuickAccess");

beforeEach(() => {
  disk.fails = false;
  appState.set("recentCommands", undefined);
  appState.set("extensionUpdates", undefined);
});

describe("what is kept for every window (ARC-6)", () => {
  it("is there after the start, and written when it changes", async () => {
    disk.kept = { recentCommands: ["a"], ofANewerVersion: 1 };
    await startAppState("w1");
    expect(appState.get("recentCommands")).toEqual(["a"]);
    appState.set("recentCommands", ["b", "a"]);
    expect(disk.kept).toEqual({ recentCommands: ["b", "a"], ofANewerVersion: 1 });
    appState.set("recentCommands", undefined);
    expect([appState.get("recentCommands"), disk.kept.recentCommands]).toEqual([undefined, null]);
  });

  it("follows the other windows, and not what it said itself", async () => {
    disk.kept = {};
    await startAppState("w1");
    disk.tell({ window: "w2", key: "recentCommands", value: ["theirs"] });
    expect(appState.get("recentCommands")).toEqual(["theirs"]);
    appState.set("recentCommands", ["first"]);
    appState.set("recentCommands", ["second", "first"]);
    // The first of the two comes back late.
    disk.tell({ window: "w1", key: "recentCommands", value: ["first"] });
    expect(appState.get("recentCommands")).toEqual(["second", "first"]);
    disk.tell({ window: "w2", key: "recentCommands", value: null });
    expect(appState.get("recentCommands")).toBeUndefined();
  });

  it("holds in this window if it cannot be written", async () => {
    disk.fails = true;
    appState.set("recentCommands", ["a"]);
    await vi.waitFor(() => expect(warned).toEqual(["Cannot keep recentCommands: The disk is full."]));
    expect(appState.get("recentCommands")).toEqual(["a"]);
  });

  it("can be changed by the user: the palette takes what makes sense", () => {
    expect(recentCommands()).toEqual([]);
    appState.set("recentCommands", ["a", 1, null, "b"]);
    expect(recentCommands()).toEqual(["a", "b"]);
    appState.set("recentCommands", "a");
    expect(recentCommands()).toEqual([]);
    appState.set("recentCommands", Array.from({ length: 80 }, (_, i) => `c${i}`));
    expect(recentCommands()).toHaveLength(50);
  });
});
