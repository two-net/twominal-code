import { beforeEach, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({ transcriptAppend: vi.fn() }));
vi.mock("../platform/ipc", () => ipc);

import { AppendLog } from "./appendLog";

let file: string[];
let full: boolean;
beforeEach(() => {
  [file, full] = [[], false];
  ipc.transcriptAppend.mockReset().mockImplementation(async (id: string, lines: string) => {
    await Promise.resolve();
    if (full) throw new Error("full");
    file.push(...lines.split("\n").map((line) => `${id} ${line}`));
  });
});

it("writes lines in order, and none twice or not at all when it fails for a while (SEC-6)", async () => {
  const failed = vi.fn();
  const log = new AppendLog("t", failed);
  void log.append("1");
  await log.append("2\n3");
  expect(file).toEqual(["t 1", "t 2", "t 3"]);
  full = true;
  void log.append("4");
  await log.append("5");
  await log.append();
  expect(failed.mock.calls.map(([error]) => (error as Error).message)).toEqual(["full"]);
  full = false;
  await log.append("6");
  expect(file.slice(3)).toEqual(["t 4", "t 5", "t 6"]);
  await log.append();
  expect(file).toHaveLength(6);
  // The next time is news again.
  full = true;
  await log.append("7");
  expect(failed).toHaveBeenCalledTimes(2);
  log.clear();
  full = false;
  await log.append();
  expect(file).toHaveLength(6);
});
