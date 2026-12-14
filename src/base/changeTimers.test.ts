import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChangeTimers } from "./changeTimers";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("runs once a change has settled, but not too late", () => {
  const ran: string[] = [];
  const timers = new ChangeTimers<string>(1000, 5000, (key) => ran.push(key));
  timers.changed("a");
  vi.advanceTimersByTime(600);
  timers.changed("a");
  timers.changed("b");
  vi.advanceTimersByTime(999);
  expect(ran).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(ran).toEqual(["a", "b"]);
  // What goes on changing does not wait for ever, and then starts anew.
  for (let i = 0; i < 24; i++) {
    timers.changed("a");
    vi.advanceTimersByTime(500);
  }
  expect(ran).toEqual(["a", "b", "a", "a"]);
});

it("runs what waits now, or not at all", () => {
  const ran: string[] = [];
  const timers = new ChangeTimers<string>(1000, 5000, (key) => ran.push(key));
  timers.changed("a");
  timers.changed("b");
  expect([timers.cancel("a"), timers.cancel("a")]).toEqual([true, false]);
  timers.flush();
  vi.advanceTimersByTime(9000);
  expect(ran).toEqual(["b"]);
});
