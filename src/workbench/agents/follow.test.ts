// @vitest-environment happy-dom
import { signal } from "@preact/signals";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ read: undefined as (() => Promise<void>) | undefined, opened: [] as string[], released: 0 }));
const shown = vi.hoisted(() => ({ signal: undefined as unknown }));
vi.mock("./agentsService", async () => {
  const { signal } = await import("@preact/signals");
  shown.signal = signal(undefined);
  return { shownThread: shown.signal };
});
vi.mock("../../base/os", () => ({ os: () => "macos" }));
vi.mock("../../platform/ipc", () => ({ stat: async (path: string) => ({ kind: path.endsWith("/src") ? "directory" : "file" }) }));
vi.mock("../../editor-core/textFiles", () => ({
  textFiles: {
    open: async () => {
      await world.read?.();
      return { model: { getLineCount: () => 50 } };
    },
    acquire: () => undefined,
    release: () => world.released++,
  },
}));
vi.mock("../editor/history", async () => ({ historyPaused: (await import("@preact/signals")).signal(false) }));
vi.mock("../editor/editors", async () => {
  const { signal } = await import("@preact/signals");
  const activeEntry = signal<{ input: { kind: string; path: string } } | undefined>(undefined);
  return {
    inputPath: (input: { path: string }) => input.path,
    editors: {
      activeEntry,
      get activeInput() {
        return activeEntry.peek()?.input;
      },
      openFile: async (path: string, options: { preserveFocus: boolean; selection?: { startLineNumber: number } }) => {
        expect(options.preserveFocus).toBe(true);
        world.opened.push(`${path}:${options.selection?.startLineNumber ?? "-"}`);
        activeEntry.value = { input: { kind: "text", path } };
      },
    },
  };
});

import type { Signal } from "@preact/signals";
import type { AgentSession } from "../../agent-host/session";
import { editors } from "../editor/editors";
import { historyPaused } from "../editor/history";
import { statusbarItems } from "../statusbar/statusbar";
import { follow, following, startFollowing, unfollow } from "./follow";

const shownThread = shown.signal as Signal<AgentSession | undefined>;
const thread = () => ({ agentName: "Scripted", status: signal("busy"), location: signal(undefined) }) as unknown as AgentSession & { status: Signal<string>; location: Signal<{ path: string; line?: number } | undefined> };
const settled = () => vi.advanceTimersByTimeAsync(1000);

document.body.innerHTML = '<main data-part="editor"><div id="editor"></div></main><div id="elsewhere"></div>';
const send = (id: string, event: Event) => document.getElementById(id)!.dispatchEvent(event);
startFollowing();

describe("following an agent (AP-6)", () => {
  let agent: ReturnType<typeof thread>;
  beforeEach(() => {
    vi.useFakeTimers();
    world.opened.length = 0;
    world.read = undefined;
    (editors.activeEntry as unknown as Signal<unknown>).value = undefined;
    agent = thread();
    shownThread.value = agent;
  });
  afterEach(() => {
    unfollow();
    vi.useRealTimers();
  });

  it("goes where the agent of the shown thread works, once it is asked to", async () => {
    agent.location.value = { path: "/work/a.ts", line: 3 };
    await settled();
    expect(world.opened).toEqual([]);
    follow();
    await settled();
    agent.location.value = { path: "/work/src" };
    await settled();
    // A file that is there already stays where it is.
    agent.location.value = { path: "/work/a.ts" };
    await settled();
    // The file may have become shorter.
    agent.location.value = { path: "/work/b.ts", line: 900 };
    await settled();
    expect(world.opened).toEqual(["/work/a.ts:3", "/work/b.ts:50"]);
    expect(statusbarItems.value.map((item) => item.text)).toEqual(["$(target) Following Scripted"]);
    expect(historyPaused.value).toBe(true);
    agent.status.value = "idle";
    expect([statusbarItems.value.length, historyPaused.value, following.value]).toEqual([0, false, true]);
  });

  it("skips places that the agent has left before they could be seen", async () => {
    follow();
    for (let line = 1; line < 9; line++) agent.location.value = { path: "/work/a.ts", line };
    await settled();
    expect(world.opened).toEqual(["/work/a.ts:1", "/work/a.ts:8"]);
  });

  it("ends when the user goes their own way in an editor, and can be joined again", async () => {
    follow();
    agent.location.value = { path: "/work/a.ts" };
    await settled();
    send("elsewhere", new Event("wheel", { bubbles: true }));
    send("editor", new KeyboardEvent("keydown", { key: "p", metaKey: true, bubbles: true }));
    send("editor", new KeyboardEvent("keydown", { key: "F1", bubbles: true }));
    expect(following.value).toBe(true);
    for (const event of [new Event("wheel", { bubbles: true }), new Event("pointerdown", { bubbles: true }), new KeyboardEvent("keydown", { key: "x", bubbles: true })]) {
      follow();
      send("editor", event);
      expect(following.value).toBe(false);
    }
    agent.location.value = { path: "/work/b.ts" };
    await settled();
    expect(world.opened).toEqual(["/work/a.ts:-"]);
    follow();
    await settled();
    expect(world.opened.at(-1)).toBe("/work/b.ts:-");
    // Another file, by a command or from the Explorer.
    (editors.activeEntry as unknown as Signal<unknown>).value = { input: { kind: "text", path: "/work/mine.ts" } };
    expect(following.value).toBe(false);
  });

  it("does not move an editor in which the user has begun to type", async () => {
    follow();
    world.read = async () => void send("editor", new KeyboardEvent("keydown", { key: "x", bubbles: true }));
    const before = world.released;
    agent.location.value = { path: "/work/a.ts" };
    await settled();
    expect([world.opened, world.released - before]).toEqual([[], 1]);
  });

  it("waits for the next turn, without going to where the last one was", async () => {
    agent.status.value = "idle";
    agent.location.value = { path: "/work/a.ts" };
    follow();
    await settled();
    // Between turns, the user looks around.
    send("editor", new Event("wheel", { bubbles: true }));
    expect([world.opened, following.value]).toEqual([[], true]);
    agent.status.value = "busy";
    agent.location.value = { path: "/work/b.ts" };
    await settled();
    expect(world.opened).toEqual(["/work/b.ts:-"]);
  });
});
