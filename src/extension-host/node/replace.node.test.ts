import { expect, it, vi } from "vitest";
import { replace } from "./replace";

const held = (code: string) => Object.assign(new Error(code), { code });

it("waits until Windows gives a file free, and nowhere else", async () => {
  const move = vi.fn<(from: unknown, to: unknown) => Promise<void>>().mockRejectedValueOnce(held("EPERM")).mockRejectedValueOnce(held("EBUSY")).mockResolvedValue(undefined);
  await replace("a.tmp", "a", move, true);
  expect(move).toHaveBeenCalledTimes(3);
  move.mockReset().mockRejectedValue(held("EPERM"));
  await expect(replace("a.tmp", "a", move, false)).rejects.toThrow("EPERM");
  expect(move).toHaveBeenCalledTimes(1);
  move.mockReset().mockRejectedValue(held("ENOENT"));
  await expect(replace("a.tmp", "a", move, true)).rejects.toThrow("ENOENT");
  expect(move).toHaveBeenCalledTimes(1);
});
