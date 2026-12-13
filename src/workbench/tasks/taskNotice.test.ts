import { beforeEach, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ threshold: 60_000 }));
const notifyOutside = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock("../config/settingValue", () => ({ settingValue: () => world.threshold }));
vi.mock("../notifications/systemNotifications", () => ({ notifyOutside }));
vi.mock("../workspace", () => ({ workspaceName: () => "project" }));
const { durationText, taskFinished } = await import("./taskNotice");

beforeEach(() => notifyOutside.mockClear());
const show = () => undefined;

it("tells of tasks that took long, and how they ended", () => {
  taskFinished("build", 59_999, 0, show);
  expect(notifyOutside).not.toHaveBeenCalled();
  taskFinished("build", 60_000, 0, show);
  taskFinished("build", 125_000, 2, show);
  taskFinished("watch", 61_000, undefined, show);
  expect(notifyOutside.mock.calls).toEqual([
    ['Task "build" finished in 1m.', "project", show],
    ['Task "build" finished in 2m 5s.', "It ended with exit code 2.", show],
    ['Task "watch" finished in 1m 1s.', "project", show],
  ]);
});

it("tells of all or none, as the setting says", () => {
  world.threshold = 0;
  taskFinished("build", 10, 0, show);
  expect(notifyOutside).toHaveBeenCalledTimes(1);
  world.threshold = -1;
  taskFinished("build", 999_999, 0, show);
  expect(notifyOutside).toHaveBeenCalledTimes(1);
  world.threshold = 60_000;
});

it("writes durations as VS Code does", () => {
  expect([10, 45_000, 120_000, 3_725_000].map(durationText)).toEqual(["1s", "45s", "2m", "62m 5s"]);
});
