// Updates of the app, as each window shows them (SRS UPD-1). The Rust side,
// which asks GitHub, downloads and verifies, is tested in update.rs.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UpdateStatus } from "../../platform/ipc";

const world = vi.hoisted(() => ({
  mode: "default" as unknown,
  status: { kind: "idle", error: null } as UpdateStatus,
  listener: undefined as ((status: UpdateStatus) => void) | undefined,
  commands: new Map<string, (...args: unknown[]) => unknown>(),
}));
const ipc = vi.hoisted(() => ({
  errorMessage: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  updateState: vi.fn(async () => world.status),
  updateCheck: vi.fn(async (_when: string): Promise<UpdateStatus> => world.status),
  updateRestart: vi.fn(async () => undefined),
  onUpdateState: vi.fn(async (listener: (status: UpdateStatus) => void) => {
    world.listener = listener;
    return () => undefined;
  }),
}));
const openUrl = vi.hoisted(() => vi.fn(async (_url: string) => undefined));
vi.mock("../../platform/ipc", () => ipc);
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl }));
vi.mock("../config/settingValue", () => ({ settingValue: () => world.mode }));
vi.mock("../config/schema", () => ({ registerSettings: () => undefined }));
vi.mock("../context", () => ({ createContextKey: () => ({ set: () => undefined }) }));
vi.mock("../commands", () => ({
  registerCommand: ({ id, run }: { id: string; run: (...args: unknown[]) => unknown }) => world.commands.set(id, run),
  executeCommand: async (id: string, ...args: unknown[]) => world.commands.get(id)?.(...args),
}));
vi.mock("../output/output", () => ({ mainLog: { warn: () => undefined } }));
vi.mock("../product", () => ({ product: { name: "Twominal Code", version: "0.6.0" } }));

const HOUR = 60 * 60 * 1000;
const PAGE = "https://github.com/two-net/twominal-code/releases/tag/v0.7.0";
const IDLE: UpdateStatus = { kind: "idle", error: null };
const READY: UpdateStatus = { kind: "ready", version: "0.7.0", page: PAGE };
const AVAILABLE: UpdateStatus = { kind: "available", version: "0.7.0", page: PAGE };
const downloading = (percent: number | null): UpdateStatus => ({ kind: "downloading", version: "0.7.0", page: PAGE, percent });

/** A window that starts while the app's update is at `status`. */
async function start(status: UpdateStatus = IDLE) {
  vi.resetModules();
  world.status = status;
  world.commands.clear();
  const update = await import("./updateContribution");
  const { notificationList, notifications } = await import("../notifications/notifications");
  update.startUpdates();
  await vi.advanceTimersByTimeAsync(0);
  const said = () => notificationList.value.map(({ message, progress }) => (progress === undefined ? message : `${message} ${progress}`));
  const choose = (label: string) => {
    const shown = notificationList.value.find(({ actions }) => actions.some((action) => action.label === label))!;
    notifications.choose(shown, shown.actions.find((action) => action.label === label));
  };
  const menu = () => update.updateMenu().map((item) => (typeof item === "object" && "label" in item ? item.label : item));
  return { update, said, choose, menu };
}
/** What the Rust side tells every window. */
const emit = (...statuses: UpdateStatus[]) => statuses.forEach((status) => world.listener!(status));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  world.mode = "default";
});
afterEach(() => vi.useRealTimers());

it("looks by itself as update.mode says: after the start, and then every hour (UPD-1)", async () => {
  for (const [mode, looks] of [["default", ["daily", "daily", "daily"]], ["start", ["start"]], ["manual", []], ["none", []], ["what", ["daily", "daily", "daily"]]] as const) {
    world.mode = mode;
    const { update } = await start();
    ipc.updateCheck.mockClear();
    const stop = update.afterStartUpdates();
    // Not while the window starts (PERF-1).
    await vi.advanceTimersByTimeAsync(29_999);
    expect(ipc.updateCheck).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1 + 2 * HOUR);
    expect(ipc.updateCheck.mock.calls, mode).toEqual(looks.map((when) => [when]));
    stop();
  }
  // A build that does not update itself does not ask.
  const { update } = await start({ kind: "disabled" });
  ipc.updateCheck.mockClear();
  update.afterStartUpdates();
  await vi.advanceTimersByTimeAsync(3 * HOUR);
  expect(ipc.updateCheck).not.toHaveBeenCalled();
});

it("says what came of a check that the user asked for, once (UPD-1)", async () => {
  const { said } = await start();
  ipc.updateCheck.mockImplementationOnce(async () => (emit({ kind: "checking" }, IDLE), IDLE));
  await world.commands.get("update.checkForUpdate")!();
  expect(said()).toEqual(["There are currently no updates available."]);

  const { said: saidThen } = await start();
  const error = "github.com does not have it (HTTP 404)";
  ipc.updateCheck.mockImplementationOnce(async () => {
    emit({ kind: "checking" }, { kind: "idle", error });
    throw new Error(error);
  });
  await world.commands.get("update.checkForUpdate")!();
  expect(saidThen()).toEqual([`Cannot check for updates: ${error}`]);
});

it("downloads what it found, and restarts into it when the user wants (UPD-1)", async () => {
  const { said, choose, menu, update } = await start();
  // The answer may come before the events, or after them.
  ipc.updateCheck.mockImplementationOnce(async () => downloading(null));
  await world.commands.get("update.checkForUpdate")!();
  emit({ kind: "checking" }, downloading(null), downloading(40));
  expect(said()).toEqual(["Downloading version 0.7.0 of Twominal Code... 40"]);
  expect(menu()).toEqual(["-", "Downloading Update..."]);
  emit(READY);
  expect(said()).toEqual(["Restart Twominal Code to update to version 0.7.0."]);
  expect(menu()).toEqual(["-", "Restart to Update (1)"]);
  expect(update.updateWaits()).toBe(true);
  choose("Release Notes");
  expect(openUrl).toHaveBeenCalledWith(PAGE);
  await world.commands.get("update.checkForUpdate")!();
  choose("Update Now");
  await vi.advanceTimersByTimeAsync(0);
  expect(ipc.updateRestart).toHaveBeenCalledOnce();

  // The download breaks.
  const { said: saidThen } = await start();
  ipc.updateCheck.mockImplementationOnce(async () => (emit({ kind: "checking" }, downloading(null)), downloading(null)));
  await world.commands.get("update.checkForUpdate")!();
  emit(downloading(10), { kind: "idle", error: "the download broke" });
  expect(saidThen()).toEqual(["Cannot download the update: the download broke"]);
});

it("tells each window of a version once, and not of one that was there before it opened (UPD-1)", async () => {
  const { said, menu } = await start(READY);
  expect(said()).toEqual([]);
  expect(menu()).toEqual(["-", "Restart to Update (1)"]);

  // An app that cannot replace itself, such as a package for Linux.
  const { said: saidHere, choose } = await start();
  emit({ kind: "checking" }, AVAILABLE);
  expect(saidHere()).toEqual(["Version 0.7.0 of Twominal Code is available. Install it as you installed this one."]);
  choose("Download Update");
  expect(openUrl).toHaveBeenCalledWith(PAGE);
  // The next day's look finds the same.
  emit({ kind: "checking" }, AVAILABLE);
  expect(saidHere()).toEqual([]);
  // The user asks.
  await world.commands.get("update.checkForUpdate")!();
  expect(saidHere()).toHaveLength(1);
});

it("offers nothing while updates are off, or in a build that does not update itself (UPD-1)", async () => {
  world.mode = "none";
  const { said, menu } = await start();
  expect(menu()).toEqual([]);
  await world.commands.get("update.checkForUpdate")!();
  expect(said()).toEqual(["Updates are turned off."]);

  world.mode = "manual";
  const { menu: menuThen } = await start();
  expect(menuThen()).toEqual(["-", "Check for Updates..."]);

  const { said: saidThen, menu: menuOfBuild } = await start({ kind: "disabled" });
  expect(menuOfBuild()).toEqual([]);
  await world.commands.get("update.checkForUpdate")!();
  expect(saidThen()).toEqual(["This build of Twominal Code does not update itself."]);
  expect(ipc.updateCheck).not.toHaveBeenCalled();
});
