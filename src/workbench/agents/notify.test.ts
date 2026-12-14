import { signal, type Signal } from "@preact/signals";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ setting: "all", focused: true, visible: true, threads: undefined as unknown, shown: undefined as unknown, lane: undefined as { name: string } | undefined, laneInView: false, setFocus: undefined as unknown, clicked: undefined as ((event: unknown) => void) | undefined }));
vi.mock("./agentsService", async () => {
  const { signal } = await import("@preact/signals");
  world.threads = signal([]);
  world.shown = signal(undefined);
  return { AGENTS_VIEW_ID: "agents", agentHost: () => ({ threads: world.threads, harness: { laneOf: () => world.lane, active: signal(undefined) } }), shownThread: world.shown };
});
const spoken = vi.hoisted(() => ({ announce: vi.fn() }));
vi.mock("../accessibility/announce", () => spoken);
vi.mock("./harness/harnessService", () => ({ harnessVisible: { value: true }, laneInView: () => world.laneInView, reveal: vi.fn() }));
vi.mock("../config/settingValue", () => ({ settingValue: () => world.setting }));
vi.mock("../views/views", () => ({ viewContainerVisible: () => world.visible }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ isFocused: async () => world.focused, unminimize: async () => undefined, setFocus: world.setFocus }) }));
vi.mock("@tauri-apps/plugin-notification", () => ({ isPermissionGranted: async () => true, requestPermission: vi.fn(), sendNotification: vi.fn(), onAction: async (listener: (event: unknown) => void) => void (world.clicked = listener) }));
vi.mock("../../editor-core/monaco", () => ({ monaco: {} }));

import { sendNotification } from "@tauri-apps/plugin-notification";
import type { AgentSession, SessionStatus } from "../../agent-host/session";
import type { Sender } from "../../agent-host/transcript";
import { notificationList } from "../notifications/notifications";
import { reveal } from "./harness/harnessService";
import { startNotifying } from "./notify";

interface Fake {
  id: string;
  status: Signal<SessionStatus>;
  last: string;
  from?: Sender;
}
let count = 0;
function thread(status: SessionStatus = "busy"): Fake & AgentSession {
  const fake: Fake & Record<string, unknown> = { id: `t${++count}`, agentName: "Scripted", title: signal("Fix it"), status: signal(status), last: "end_turn", transcript: { items: { at: () => ({ entry: { peek: () => ({ type: "turn", stopReason: fake.last, began: "m1" }) } }) }, senderOf: () => fake.from } };
  return fake as unknown as Fake & AgentSession;
}
const threads = world.threads as Signal<readonly AgentSession[]>;
const shown = world.shown as Signal<AgentSession | undefined>;
const toasts = () => notificationList.value.map((n) => `${n.severity} ${n.message}`);
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
startNotifying();

describe("news of a thread (AP-11)", () => {
  beforeEach(() => {
    threads.value = [];
    shown.value = undefined;
    notificationList.value = [];
    Object.assign(world, { setting: "all", focused: true, visible: true, lane: undefined, laneInView: false });
    vi.mocked(sendNotification).mockClear();
  });

  it("tells that one in the background needs an answer, until it has one, and that it is done", async () => {
    const one = thread();
    threads.value = [one, thread("idle")];
    one.status.value = "permission";
    await settled();
    expect(toasts()).toEqual(["warning Scripted needs your permission: “Fix it”"]);
    one.status.value = "busy";
    expect(toasts()).toEqual([]);
    one.status.value = "idle";
    await settled();
    expect(toasts()).toEqual(["info Scripted has finished: “Fix it”"]);
    notificationList.value[0].actions[0].run();
    expect(reveal).toHaveBeenCalledWith(one);
    shown.value = one;
    expect([toasts(), vi.mocked(sendNotification).mock.calls]).toEqual([[], []]);
  });

  it("tells of a problem, but not of a start, a stop or what the user stopped", async () => {
    const [failed, crashed, stopped, started, quit] = [thread(), thread(), thread(), thread("starting"), thread()];
    threads.value = [failed, crashed, stopped, started, quit];
    failed.last = "error";
    stopped.last = "cancelled";
    for (const [one, status] of [[failed, "idle"], [crashed, "error"], [stopped, "idle"], [started, "idle"], [quit, "stopped"]] as const) one.status.value = status;
    await settled();
    // Both say the same, and the list keeps one.
    expect(toasts()).toEqual(["warning Scripted has a problem: “Fix it”"]);
  });

  it("uses the system while the user is in another program, also for the thread in view", async () => {
    const one = thread();
    threads.value = [one];
    shown.value = one;
    one.status.value = "permission";
    await settled();
    expect([toasts(), vi.mocked(sendNotification).mock.calls]).toEqual([[], []]);
    one.status.value = "busy";
    world.focused = false;
    one.status.value = "idle";
    await settled();
    expect([toasts(), vi.mocked(sendNotification).mock.calls]).toEqual([[], [[{ id: expect.any(Number), title: "Scripted has finished", body: "Fix it" }]]]);
  });

  it("comes to the thread at a click on what the system shows, unless it is gone", async () => {
    const steps: string[] = [];
    world.setFocus = async () => void steps.push("focus");
    vi.mocked(reveal).mockImplementation(() => void steps.push("reveal"));
    world.focused = false;
    const one = thread();
    threads.value = [one];
    one.status.value = "permission";
    await settled();
    const { id } = vi.mocked(sendNotification).mock.lastCall![0] as { id: number };
    const click = async (notification: unknown) => (world.clicked!({ actionId: "tap", notification }), await settled());
    // Those of other windows come here, too.
    await click({ id: id + 1 });
    await click(null);
    expect(steps).toEqual([]);
    await click({ id });
    expect(steps).toEqual(["focus", "reveal"]);
    one.status.value = "busy";
    one.status.value = "idle";
    await settled();
    threads.value = [];
    await click({ id: (vi.mocked(sendNotification).mock.lastCall![0] as { id: number }).id });
    expect(steps).toEqual(["focus", "reveal", "focus"]);
  });

  it("announces the end of a turn in view, with what the agent wrote, also if nothing else is to be told", async () => {
    world.setting = "off";
    const one = thread();
    const entries = [{ type: "user" }, { type: "agent", parts: [{ type: "text", text: "I fixed `a.ts`:\n```ts\nconst a = 1;\n```" }] }, { type: "turn", stopReason: "end_turn" }].map((entry) => ({ entry: { peek: () => entry } }));
    Object.assign(one, { transcript: { items: entries, senderOf: () => undefined } });
    threads.value = [one];
    shown.value = one;
    spoken.announce.mockClear();
    one.status.value = "idle";
    await settled();
    expect(spoken.announce.mock.calls).toEqual([["Scripted has finished. I fixed a.ts:\n\nconst a = 1;"]]);
    expect([toasts(), vi.mocked(sendNotification).mock.calls]).toEqual([[], []]);
  });

  it("does not tell that a turn is done when the next one follows by itself", async () => {
    const one = Object.assign(thread(), { goesOn: true });
    threads.value = [one];
    one.status.value = "idle";
    await settled();
    expect(toasts()).toEqual([]);
  });

  it("does not tell that a lane has answered another one, but that the other one is done then", async () => {
    const from = { thread: "t", lane: "Claude-1" };
    const [asked, asker, failed] = [Object.assign(thread(), { from }), Object.assign(thread(), { from: { ...from, kind: "answer" } }), Object.assign(thread(), { from, last: "error" })];
    threads.value = [asked, asker, failed];
    asked.status.value = "idle";
    await settled();
    expect(toasts()).toEqual([]);
    asker.status.value = "idle";
    failed.status.value = "idle";
    await settled();
    expect(toasts().sort()).toEqual(["info Scripted has finished: “Fix it”", "warning Scripted has a problem: “Fix it”"]);
  });

  it("calls a lane by its name, and says nothing of one that is in view", async () => {
    const [one, two] = [thread(), thread()];
    threads.value = [one, two];
    world.lane = { name: "Claude-1" };
    one.status.value = "permission";
    await settled();
    expect(toasts()).toEqual(["warning Claude-1 needs your permission: “Fix it”"]);
    world.laneInView = true;
    two.status.value = "permission";
    await settled();
    expect(toasts().length).toBe(1);
  });

  it("does as the setting says", async () => {
    world.focused = false;
    for (const [setting, inApp] of [["app", 1], ["off", 0]] as const) {
      world.setting = setting;
      notificationList.value = [];
      const one = thread();
      threads.value = [one];
      one.status.value = "idle";
      await settled();
      expect([toasts().length, vi.mocked(sendNotification).mock.calls.length]).toEqual([inApp, 0]);
    }
  });
});
